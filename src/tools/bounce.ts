import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { formatDb, measureLevels } from '../audio/analysis.js';
import { readAudioInfo } from '../audio/wav.js';
import { sourceNames } from '../buses.js';
import { PTSLClient } from '../grpc/client.js';
import { CommandId, PermissionGroup } from '../grpc/commands.js';
import {
  SwitchField, TrackState, automaticLabel, deleteSnapshot, restoreSwitches, setSwitch, takeSnapshot, trackState,
} from '../snapshots.js';
import {
  ToolResult, closeWithoutSaving, errorText, failure, formatSeconds, isInside, listTracks, openSession, openSessionAt,
  requirePermissions, requireSession, samePath, selectSamples, selectedSamples, sendStep, sessionSampleRate, sleep, success,
  toSamples, tracksNamed,
} from './support.js';
import { fetchMarkers } from './markers.js';

/**
 * Bouncing a list of mix versions and stems, for one session or several.
 */

const VERSION_SCHEMA = {
  type: 'array',
  description: 'What to bounce, in order',
  items: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'File name without extension. For mode "each", placed before the track name (may be empty)' },
      mode: {
        type: 'string',
        enum: ['mix', 'solo', 'mute', 'each'],
        description: 'mix: as the session is. mute: also mute `tracks` (instrumental, TV mix). solo: only `tracks` (a cappella). each: one file per track, each soloed on its own (stems)',
      },
      tracks: { type: 'array', items: { type: 'string' }, description: 'Track, folder or VCA names, for solo, mute and each' },
      mix_source: { type: 'string', description: 'Bounce source for this version, overriding the shared one' },
    },
    required: ['name', 'mode'],
  },
};

const RANGE_SCHEMA = {
  start: { type: 'string', description: 'Start: samples, timecode, min:secs or bars|beats' },
  end: { type: 'string', description: 'End, in any of the same formats' },
  start_marker: { type: 'string', description: 'Start at the marker with this name' },
  end_marker: { type: 'string', description: 'End at the marker with this name' },
};

export const bounceTools = [
  {
    name: 'bounce_versions',
    description:
      'Bounce several versions of a mix (full mix, instrumental, TV mix, a cappella, stems), for the open session or a queue of sessions. ' +
      'Mutes and solos are set for each file and always put back. dry_run is true by default: it returns the files, range and warnings without changing anything, so show that plan before running it. ' +
      'Existing files are never overwritten. Each WAV/AIFF result is checked for level and length. ' +
      'Runs as a background job: if it outlasts wait_seconds, follow it with get_bounce_status. Other Pro Tools tools are refused until it ends. ' +
      'Inserts and sends cannot be bypassed over PTSL; to leave out master processing, use a bus ahead of the master as mix_source. ' +
      'Requires `export` unless the directory is a temporary one; `track_state` with solo_safe_tracks; `session` with sessions.',
    inputSchema: {
      type: 'object',
      properties: {
        versions: VERSION_SCHEMA,
        ...RANGE_SCHEMA,
        directory: { type: 'string', description: 'Existing folder for the files; with sessions, each gets a subfolder. Default: the session\'s Bounced Files folder' },
        mix_source: { type: 'string', description: 'Output or bus to bounce, as the Bounce Mix dialog names it. Default: whatever Pro Tools last used' },
        solo_safe_tracks: {
          type: 'array', items: { type: 'string' },
          description: 'Tracks to make solo safe during the run, such as buses and reverb returns that solo and each versions must still pass through',
        },
        file_type: { type: 'string', enum: ['WAV', 'AIFF', 'MP3'], description: 'Default WAV' },
        bit_depth: { type: 'string', enum: ['16', '24', '32'], description: '32 is float. Default 24' },
        sample_rate: { type: 'number', description: 'Default: the session\'s' },
        channels: { type: 'string', enum: ['interleaved', 'multiple_mono', 'mono'], description: 'Default interleaved' },
        offline: { type: 'boolean', description: 'Faster than real time (default true)' },
        sessions: {
          type: 'array',
          description: 'Bounce these sessions in turn instead of the open one. Each is closed without saving',
          items: {
            type: 'object',
            properties: {
              session_path: { type: 'string', description: 'Absolute path of the .ptx file' },
              versions: { ...VERSION_SCHEMA, description: 'Versions for this session. Default: the shared list' },
              ...RANGE_SCHEMA,
            },
            required: ['session_path'],
          },
        },
        save_open_session: { type: 'boolean', description: 'With sessions: allow the open session to be saved and closed first. It is reopened at the end' },
        dry_run: { type: 'boolean', description: 'Return the plan only (default true)' },
        wait_seconds: { type: 'number', description: 'How long to wait before returning while the job goes on (default 45)' },
      },
      required: ['versions'],
    },
  },
  {
    name: 'get_bounce_status',
    description: 'Progress and results of the latest bounce_versions job. Waits up to wait_seconds for it to finish.',
    inputSchema: {
      type: 'object',
      properties: { wait_seconds: { type: 'number', description: 'Default 0' } },
    },
  },
  {
    name: 'cancel_bounce',
    description: 'Stop the running bounce_versions job after the file it is on, and put mutes and solos back.',
    inputSchema: { type: 'object', properties: {} },
  },
];

type Mode = 'mix' | 'solo' | 'mute' | 'each';
interface Version { name: string; mode: Mode; tracks?: string[]; mix_source?: string }
interface Range { start?: string; end?: string; start_marker?: string; end_marker?: string }

interface Bounce {
  file: string;
  mode: Exclude<Mode, 'each'>;
  tracks: string[];
  source: { source_type: string; name: string } | null;
}

interface Plan {
  directory: string;
  extension: string;
  start: number;
  end: number;
  sampleRate: number;
  bounces: Bounce[];
  soloSafe: string[];
  warnings: string[];
}

const EXTENSIONS: Record<string, string> = { WAV: '.wav', AIFF: '.aif', MP3: '.mp3' };
const SOURCE_TYPES = ['EMSType_PhysicalOut', 'EMSType_Output', 'EMSType_Bus', 'EMSType_Renderer'];

/** Video and conductor tracks have neither mute nor solo; master faders ignore both. */
const canSolo = (track: any) => !/_(Master|MasterFader|Video|Tempo|Meter|KeySignature|Markers)$/i.test(String(track.type ?? ''));

/** Whether a track is inside one of these tracks' folders, at any depth. */
function insideAny(track: any, folders: any[], tracks: any[]): boolean {
  const ids = new Set(folders.map((f) => f.id));
  const seen = new Set<string>();
  let parent = tracks.find((t) => t.id && t.id === track.parent_folder_id);
  while (parent && !seen.has(parent.id)) {
    if (ids.has(parent.id)) return true;
    seen.add(parent.id);
    parent = tracks.find((t) => t.id === parent.parent_folder_id);
  }
  return false;
}

async function markerSamples(client: PTSLClient, name: string): Promise<number> {
  const matches = (await fetchMarkers(client)).filter((m: any) => m.name === name);
  if (matches.length === 0) throw new Error(`No marker named "${name}" exists.`);
  if (matches.length > 1) throw new Error(`${matches.length} markers are named "${name}".`);
  return toSamples(client, matches[0].start_time);
}

async function resolveRange(client: PTSLClient, range: Range): Promise<{ start: number; end: number }> {
  if (range.start && range.start_marker) throw new Error('Give start or start_marker, not both.');
  if (range.end && range.end_marker) throw new Error('Give end or end_marker, not both.');
  const hasStart = range.start || range.start_marker;
  const hasEnd = range.end || range.end_marker;
  if (!hasStart !== !hasEnd) throw new Error('Give both ends of the range, or neither to use the timeline selection.');
  const resolved = hasStart
    ? {
        start: range.start_marker ? await markerSamples(client, range.start_marker) : await toSamples(client, range.start!),
        end: range.end_marker ? await markerSamples(client, range.end_marker) : await toSamples(client, range.end!),
      }
    : await selectedSamples(client);
  if (!(resolved.end > resolved.start)) {
    throw new Error(hasStart ? 'The range ends before it starts.' : 'Nothing is selected on the timeline: give a range, or select one.');
  }
  return resolved;
}

const EXPORT_FORMATS: Record<string, string> = {
  interleaved: 'EFormat_Interleaved', multiple_mono: 'EFormat_MultipleMono', mono: 'EFormat_Mono',
};
const BIT_DEPTHS: Record<string, string> = { 16: 'BDepth_16', 24: 'BDepth_24', 32: 'BDepth_32Float' };

/** Reject a destination or format that would otherwise only fail once the bounce is under way. */
function checkFormat(client: PTSLClient, args: any, sessionRate?: number): void {
  const fileType = args.file_type || 'WAV';
  const oneOf = (name: string, value: string, allowed: Record<string, string>) => {
    if (!(value in allowed)) throw new Error(`${name} must be one of ${Object.keys(allowed).join(', ')}.`);
  };
  oneOf('file_type', fileType, EXTENSIONS);
  oneOf('channels', args.channels || 'interleaved', EXPORT_FORMATS);
  oneOf('bit_depth', String(args.bit_depth || '24'), BIT_DEPTHS);
  const rate = args.sample_rate || sessionRate;
  if (rate && client.getSchema().enumNumber('SampleRate', `SRate_${rate}`) === undefined) throw new Error(`${rate} is not a sample rate Pro Tools offers.`);
  if (rate && fileType === 'MP3' && ![44100, 48000].includes(rate)) throw new Error('An MP3 can only be 44100 or 48000 Hz: give sample_rate.');
  if (args.directory && (!path.isAbsolute(args.directory) || !fs.existsSync(args.directory) || !fs.statSync(args.directory).isDirectory())) {
    throw new Error(`${args.directory} is not an existing folder.`);
  }
}

/** Whether a file is this bounce, or one channel of it: multiple mono adds ".L", ".R" and so on. */
function belongsTo(file: string, bounce: string, extension: string): boolean {
  const name = file.toLowerCase();
  const base = bounce.toLowerCase();
  if (!name.startsWith(base) || !name.endsWith(extension)) return false;
  return /^(\.(l|r|c|s|ls|rs|lfe|lc|rc|cs|lss|rss|lsr|rsr|lw|rw|ltf|rtf|ltm|rtm|ltr|rtr))?$/.test(name.slice(base.length, name.length - extension.length));
}

async function makePlan(client: PTSLClient, args: any, versions: Version[], range: Range): Promise<Plan> {
  const session = await requireSession(client);
  if (!versions?.length) throw new Error('Provide at least one version to bounce.');
  const tracks = await listTracks(client);
  const warnings: string[] = [];

  const sampleRate = await sessionSampleRate(client);
  checkFormat(client, args, sampleRate);
  const extension = EXTENSIONS[args.file_type || 'WAV'];
  // Sessions in a queue share version names, so each gets a folder of its own.
  const directory = !args.directory
    ? path.join(path.dirname(session.path), 'Bounced Files')
    : args.sessions?.length ? path.join(args.directory, session.name) : args.directory;

  const sources = new Map<string, string>();
  const resolveSource = async (name?: string) => {
    if (!name) return null;
    if (sources.size === 0) {
      for (const type of SOURCE_TYPES) {
        try {
          for (const source of await sourceNames(client, type)) if (!sources.has(source)) sources.set(source, type);
        } catch {
          // A kind this system does not have, such as a renderer.
        }
      }
    }
    const type = sources.get(name);
    if (!type) throw new Error(`"${name}" is not a bounce source. Available: ${[...sources.keys()].join(', ') || 'none'}.`);
    return { source_type: type, name };
  };

  const bounces: Bounce[] = [];
  for (const version of versions) {
    const source = await resolveSource(version.mix_source || args.mix_source);
    if (version.mode === 'mix') {
      bounces.push({ file: version.name, mode: 'mix', tracks: [], source });
      continue;
    }
    if (!['solo', 'mute', 'each'].includes(version.mode)) throw new Error(`"${version.mode}" is not a mode: use mix, solo, mute or each.`);
    if (!version.tracks?.length) throw new Error(`Version "${version.name}" needs tracks for mode ${version.mode}.`);
    const chosen = tracksNamed(tracks, version.tracks);
    const unusable = chosen.filter((t) => !canSolo(t));
    if (unusable.length) throw new Error(`${unusable.map((t) => `"${t.name}"`).join(', ')} cannot be soloed or muted.`);
    if (version.mode === 'each') {
      for (const track of chosen) bounces.push({ file: `${version.name ?? ''}${track.name}`, mode: 'solo', tracks: [track.name], source });
    } else {
      bounces.push({ file: version.name, mode: version.mode, tracks: chosen.map((t) => t.name), source });
    }
    if (version.mode !== 'mute') {
      const muted = chosen.filter((t) => t.track_attributes?.is_muted).map((t) => t.name);
      if (muted.length) warnings.push(`Muted in the session, so silent when soloed: ${muted.join(', ')}.`);
    }
  }

  const seen = new Set<string>();
  const existing = fs.existsSync(directory) ? fs.readdirSync(directory) : [];
  for (const { file } of bounces) {
    if (!file || /[\\/:*?"<>|\x00-\x1f]/.test(file) || /[. ]$/.test(file)) throw new Error(`"${file}" cannot be used as a file name.`);
    const key = file.toLowerCase();
    if (seen.has(key)) throw new Error(`Two versions would be written to "${file}".`);
    seen.add(key);
    if (existing.some((f) => belongsTo(f, file, extension))) {
      throw new Error(`"${file}${extension}" already exists in ${directory}. Nothing is overwritten: choose another name or folder.`);
    }
  }

  const soloSafe = tracksNamed(tracks, args.solo_safe_tracks ?? []).map((t) => t.name);
  if (bounces.some((b) => b.mode !== 'solo')) {
    const soloed = tracks.filter((t) => t.track_attributes?.is_soloed).map((t) => t.name);
    if (soloed.length) warnings.push(`Already soloed in the session, so mix and mute versions hold only these: ${soloed.join(', ')}.`);
  }
  if (bounces.some((b) => b.mode === 'solo')) {
    const exposed = tracks.filter((t) =>
      /_Aux$/i.test(String(t.type)) && !t.track_attributes?.is_soloed_safe && !soloSafe.includes(t.name)
      && !bounces.some((b) => b.mode === 'solo' && b.tracks.includes(t.name)));
    if (exposed.length) {
      warnings.push(
        `Aux tracks that are not solo safe are silenced while another track is soloed: ${exposed.map((t) => t.name).join(', ')}. ` +
        'If the soloed tracks pass through them or send to them, list them in solo_safe_tracks.'
      );
    }
  }
  const { start, end } = await resolveRange(client, range);
  return {
    directory, extension, start, end, bounces, soloSafe, warnings, sampleRate,
  };
}

function describePlan(plan: Plan): string {
  const seconds = (samples: number) => formatSeconds(samples / plan.sampleRate);
  return [
    `Folder: ${plan.directory}`,
    `Range: samples ${plan.start}–${plan.end} (${seconds(plan.end - plan.start)} long)`,
    ...(plan.soloSafe.length ? [`Solo safe during the run: ${plan.soloSafe.join(', ')}`] : []),
    `Files (${plan.bounces.length}):`,
    ...plan.bounces.map((b) =>
      `- ${b.file}${plan.extension} — ${b.mode === 'mix' ? 'mix as it is' : `${b.mode} ${b.tracks.join(', ')}`}` +
      ` — source: ${b.source?.name ?? 'as last used in Pro Tools'}`),
    ...plan.warnings.map((w) => `Warning: ${w}`),
  ].join('\n');
}

function exportBody(plan: Plan, bounce: Bounce, args: any): any {
  const fileType = args.file_type || 'WAV';
  const rate = args.sample_rate || plan.sampleRate;
  return {
    file_name: bounce.file,
    file_type: `EMFType_${fileType}`,
    ...(bounce.source ? { mix_source_list: [bounce.source] } : {}),
    audio_info: {
      export_format: EXPORT_FORMATS[args.channels || 'interleaved'],
      bit_depth: fileType === 'MP3' ? 'BDepth_16' : BIT_DEPTHS[args.bit_depth || '24'],
      sample_rate: `SRate_${rate}`,
    },
    location_info: {
      import_after_bounce: 'TBool_False',
      file_destination: 'EMFDestination_Directory',
      // Pro Tools needs the trailing separator on a directory.
      directory: plan.directory.replace(/[\\/]*$/, path.sep),
    },
    // Without these the whole session is exported, whatever is selected.
    start_time: { location: String(plan.start), time_type: 'TLType_Samples' },
    end_time: { location: String(plan.end), time_type: 'TLType_Samples' },
    offline_bounce: args.offline === false ? 'TBool_False' : 'TBool_True',
    // Given explicitly, the encoding options suppress their dialog.
    ...(fileType === 'MP3'
      ? { audio_encoding_options: { encoding_options_mp3: { bit_rate: 'MP3EOCBRate_320kbps', quality: 'MP3EOQuality_Highest' } } }
      : {}),
  };
}

/** Set mute or solo to exactly these tracks, leaving the members of a chosen folder as the folder sets them. */
async function applySwitch(client: PTSLClient, field: SwitchField, wanted: Set<string>, log: string[]): Promise<void> {
  const isOn = (t: any) => trackState(t)[field];
  let tracks = await listTracks(client);
  const folders = () => tracks.filter((t) => wanted.has(t.id));
  const extra = () => tracks.filter((t) => canSolo(t) && isOn(t) && !wanted.has(t.id) && !insideAny(t, folders(), tracks));
  await setSwitch(client, field, extra(), false);
  tracks = await listTracks(client);
  await setSwitch(client, field, tracks.filter((t) => wanted.has(t.id) && !isOn(t)), true);
  tracks = await listTracks(client);

  const missing = tracks.filter((t) => wanted.has(t.id) && !isOn(t)).map((t) => t.name);
  if (missing.length) throw new Error(`could not ${field} ${missing.join(', ')}`);
  const unexpected = extra().map((t) => t.name);
  if (unexpected.length) log.push(`  also ${field === 'mute' ? 'muted' : 'soloed'} by a group or VCA: ${unexpected.join(', ')}`);
}

/** Find what a bounce wrote, and check it. Returns report lines and whether it looks right. */
async function inspectBounce(plan: Plan, bounce: Bounce): Promise<{ text: string; ok: boolean }> {
  let files: string[] = [];
  let lastSize = -1;
  for (let attempt = 0; attempt < 20; attempt++) {
    files = fs.existsSync(plan.directory)
      ? fs.readdirSync(plan.directory).filter((f) => belongsTo(f, bounce.file, plan.extension))
      : [];
    const size = files.reduce((sum, f) => sum + fs.statSync(path.join(plan.directory, f)).size, 0);
    if (files.length && size > 0 && size === lastSize) break;
    lastSize = size;
    await sleep(250);
  }
  if (files.length === 0) {
    return { ok: false, text: `Pro Tools reported success, but no ${bounce.file}${plan.extension} is in ${plan.directory}` };
  }
  if (plan.extension === '.mp3') return { ok: true, text: `${files.join(', ')} (MP3: content not checked)` };

  const notes: string[] = [];
  let ok = true;
  for (const file of files) {
    try {
      const info = await readAudioInfo(path.join(plan.directory, file));
      const levels = await measureLevels(info);
      const length = info.frames / info.sampleRate;
      const expected = (plan.end - plan.start) / plan.sampleRate;
      const problems: string[] = [];
      if (levels.silent) problems.push('SILENT');
      else if (levels.peak < 10 ** (-90 / 20)) problems.push('nothing above -90 dB, so it may hold only dither or noise');
      if (levels.peak >= 1) problems.push('reaches full scale, so it may be clipped');
      if (Math.abs(length - expected) > 0.05) {
        ok = false;
        problems.push(`WRONG LENGTH: ${formatSeconds(length)}, not ${formatSeconds(expected)}`);
      }
      if (levels.silent) ok = false;
      notes.push(`${file} — peak ${formatDb(levels.peak)}, ${formatSeconds(length)}${problems.length ? ` — ${problems.join('; ')}` : ''}`);
    } catch (error) {
      ok = false;
      notes.push(`${file} — could not be checked: ${errorText(error)}`);
    }
  }
  return { ok, text: notes.join('\n  ') };
}

interface Job {
  log: string[];
  done: number;
  total: number;
  problems: number;
  running: boolean;
  cancelled: boolean;
  current: string;
  finished: Promise<void>;
}

let job: Job | null = null;

/** Whether a bounce is running, during which nothing else may touch the session. */
export const isBouncing = (): boolean => !!job?.running;

/** Run one session's bounces and put its track state back, whatever happens. */
async function runPlan(client: PTSLClient, plan: Plan, args: any, state: Job): Promise<void> {
  fs.mkdirSync(plan.directory, { recursive: true });
  const label = automaticLabel('bounce');
  const snapshot = await takeSnapshot(client, label, false);
  const saved: TrackState[] = snapshot.tracks;
  const selection = await selectedSamples(client);
  const mutedBefore = saved.filter((t) => t.mute).map((t) => t.id);
  const soloedBefore = saved.filter((t) => t.solo).map((t) => t.id);
  const idsOf = (names: string[]) => names.map((name) => saved.find((t) => t.name === name)!.id);

  const fields: SwitchField[] = plan.soloSafe.length ? ['mute', 'solo', 'solo_safe'] : ['mute', 'solo'];
  try {
    const safeNow = new Set(saved.filter((t) => t.solo_safe).map((t) => t.name));
    await setSwitch(client, 'solo_safe', plan.soloSafe.filter((n) => !safeNow.has(n)).map((name) => ({ name })), true);
    for (const bounce of plan.bounces) {
      if (state.cancelled) break;
      state.current = `${bounce.file}${plan.extension}`;
      const notes: string[] = [];
      try {
        const ids = idsOf(bounce.tracks);
        await applySwitch(client, 'mute', new Set(bounce.mode === 'mute' ? [...mutedBefore, ...ids] : mutedBefore), notes);
        await applySwitch(client, 'solo', new Set(bounce.mode === 'solo' ? ids : soloedBefore), notes);
        await selectSamples(client, plan.start, plan.end);
        await sendStep(client, 'Bounce', CommandId.ExportMix, exportBody(plan, bounce, args));
        const result = await inspectBounce(plan, bounce);
        if (!result.ok) state.problems++;
        state.log.push(`${result.ok ? '-' : '- PROBLEM:'} ${result.text}`, ...notes);
      } catch (error) {
        state.problems++;
        state.log.push(`- FAILED: ${state.current}: ${errorText(error)}`, ...notes);
      }
      state.done++;
    }
  } finally {
    try {
      const stuck = await restoreSwitches(client, saved, fields);
      if (stuck.length) throw new Error(`these would not go back: ${stuck.join(', ')}`);
      await selectSamples(client, selection.start, selection.end);
      state.log.push('Mutes, solos and the selection are back as they were.');
      deleteSnapshot(label);
    } catch (error) {
      state.problems++;
      state.log.push(`RESTORE FAILED: ${errorText(error)}. The state before the bounce is saved: restore_tracks with label "${label}" and fields ${JSON.stringify(fields)}.`);
    }
  }
}

async function runQueue(client: PTSLClient, args: any, state: Job): Promise<void> {
  const original = await openSession(client);
  if (original) {
    await sendStep(client, 'SaveSession', CommandId.SaveSession);
    await closeWithoutSaving(client);
  }
  try {
    for (const entry of args.sessions) {
      if (state.cancelled) break;
      state.log.push('', `**${path.basename(entry.session_path)}**`);
      state.current = entry.session_path;
      try {
        await openSessionAt(client, entry.session_path);
        const versions = entry.versions ?? args.versions;
        const plan = await makePlan(client, args, versions, rangeOf(entry) ?? rangeOf(args) ?? {});
        state.total += plan.bounces.length;
        state.log.push(...plan.warnings.map((w) => `Warning: ${w}`));
        await runPlan(client, plan, args, state);
      } catch (error) {
        state.problems++;
        state.log.push(`- FAILED: ${errorText(error)}`);
      }
      // Close only the session this entry opened.
      const open = await openSession(client);
      if (open && samePath(open.path, entry.session_path)) await closeWithoutSaving(client);
      else if (open) throw new Error(`${open.path} is open unexpectedly, so the queue stopped`);
    }
  } finally {
    if (original) {
      const open = await openSession(client).catch(() => null);
      if (!open) {
        await openSessionAt(client, original.path);
        state.log.push('', `Reopened ${original.name}.`);
      }
    }
  }
}

function rangeOf(source: Range): Range | null {
  const { start, end, start_marker, end_marker } = source;
  return start || end || start_marker || end_marker ? { start, end, start_marker, end_marker } : null;
}

function startJob(total: number, work: (state: Job) => Promise<void>): Job {
  const state: Job = {
    log: [], done: 0, total, problems: 0, running: true, cancelled: false, current: '', finished: Promise.resolve(),
  };
  state.finished = work(state)
    .catch((error) => {
      state.problems++;
      state.log.push(`STOPPED: ${errorText(error)}`);
    })
    .finally(() => {
      state.running = false;
    });
  job = state;
  return state;
}

async function report(state: Job, waitSeconds: number): Promise<ToolResult> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    state.finished,
    new Promise((resolve) => { timer = setTimeout(resolve, Math.max(0, waitSeconds) * 1000); }),
  ]);
  clearTimeout(timer);
  const heading = state.running
    ? `**Bouncing** — ${state.done} of ${state.total} done, on ${state.current || 'preparation'}${state.cancelled ? ', stopping after it' : ''}. Call get_bounce_status to follow it.`
    : `**Bounce ${state.cancelled ? 'cancelled' : 'finished'}** — ${state.done} of ${state.total} files attempted, ${state.problems} problem${state.problems === 1 ? '' : 's'}.`;
  return {
    ...success([heading, '', ...state.log].join('\n')),
    ...(!state.running && state.problems ? { isError: true } : {}),
  };
}

async function bounceVersions(client: PTSLClient, args: any): Promise<ToolResult> {
  if (isBouncing()) return failure('A bounce is already running. Follow it with get_bounce_status or stop it with cancel_bounce.');
  const dryRun = args.dry_run ?? true;
  const wait = args.wait_seconds ?? 45;
  const groups = args.solo_safe_tracks?.length ? [PermissionGroup.TRACK_STATE] : [];
  // The client allows exports to the temporary folder without the export group.
  if (!args.directory || !isInside(args.directory, os.tmpdir())) groups.push(PermissionGroup.EXPORT);

  if (args.sessions?.length) {
    checkFormat(client, args);
    const names = args.sessions.map((s: any) => path.basename(s.session_path ?? '').toLowerCase());
    if (args.directory && new Set(names).size !== names.length) {
      return failure('Two of the sessions have the same name, so their files would share a folder. Leave out directory to use each session\'s own Bounced Files folder.');
    }
    for (const entry of args.sessions) {
      if (!path.isAbsolute(entry.session_path ?? '') || !fs.existsSync(entry.session_path)) {
        return failure(`No session file at ${entry.session_path}.`);
      }
    }
    if (dryRun) {
      const lines = args.sessions.map((entry: any) => {
        const versions: Version[] = entry.versions ?? args.versions;
        const range = rangeOf(entry) ?? rangeOf(args);
        return `- ${entry.session_path}: ${versions.map((v) => `${v.name || '(track name)'} (${v.mode}${v.tracks ? ` ${v.tracks.join(', ')}` : ''})`).join('; ')} — range: ` +
          (range ? `${range.start ?? `marker "${range.start_marker}"`} to ${range.end ?? `marker "${range.end_marker}"`}` : 'the selection saved in the session');
      });
      return success(
        `**Plan** (nothing has been changed)\n\n${lines.join('\n')}\n\n` +
        `Folder: ${args.directory ? `${args.directory}, with a subfolder for each session` : 'each session\'s own Bounced Files folder'}\n` +
        'Track names, markers and file names are checked when each session opens; one that fails is reported and the queue goes on. ' +
        'The open session is saved and closed first, which needs save_open_session: true. Run again with dry_run: false.'
      );
    }
    requirePermissions(client, 'bouncing a queue of sessions', [...groups, PermissionGroup.SESSION]);
    if ((await openSession(client)) && !args.save_open_session) {
      return failure('A session is open. It has to be saved and closed before the queue runs: pass save_open_session: true to allow that.');
    }
    return report(startJob(0, (state) => runQueue(client, args, state)), wait);
  }

  const plan = await makePlan(client, args, args.versions, rangeOf(args) ?? {});
  if (dryRun) {
    return success(`**Plan** (nothing has been changed)\n\n${describePlan(plan)}\n\nRun again with dry_run: false to bounce.`);
  }
  requirePermissions(client, 'bouncing', groups);
  return report(startJob(plan.bounces.length, (state) => {
    state.log.push(...plan.warnings.map((w) => `Warning: ${w}`));
    return runPlan(client, plan, args, state);
  }), wait);
}

export async function handleBounceTool(toolName: string, args: any, client: PTSLClient): Promise<ToolResult> {
  try {
    if (toolName === 'bounce_versions') return await bounceVersions(client, args);
    if (!job) return failure('No bounce has been started.');
    if (toolName === 'cancel_bounce') {
      if (!job.running) return failure('No bounce is running.');
      job.cancelled = true;
      return await report(job, 0);
    }
    return await report(job, args.wait_seconds ?? 0);
  } catch (error) {
    return failure(errorText(error));
  }
}
