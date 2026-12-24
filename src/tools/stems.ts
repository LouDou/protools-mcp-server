import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { measureLevels } from '../audio/analysis.js';
import { AudioInfo, readAudioInfo, writeFirstChannel } from '../audio/wav.js';
import { createBus, findRememberedBus, prepareBuses, sourceNames } from '../buses.js';
import { PTSLClient } from '../grpc/client.js';
import { CommandId, PermissionGroup } from '../grpc/commands.js';
import { InstrumentRule, loadRules, matchRule } from '../rules.js';
import { TRACK_SETTINGS_SCHEMA, TrackSettings, applySettings, checkSettings, describeSettings } from '../trackSettings.js';
import { AUDIO_FILE, expandAudioPaths } from './audiofiles.js';
import {
  ToolResult, closeWithoutSaving, errorText, failure, isFolderTrack, isInside, listTracks, openSession, openSessionAt, realPath, requirePermissions, requireSession, samePath,
  sendStep, sessionSampleRate, success, toSamples, waitForSession,
} from './support.js';
import { readTimeline } from './timeline.js';

/**
 * Creating sessions and filling them from audio files or other sessions.
 */

const TRACK_FORMATS: Record<number, string> = { 1: 'TFormat_Mono', 2: 'TFormat_Stereo' };

export const stemTools = [
  {
    name: 'create_session',
    description:
      'Create a session, from a Pro Tools template if one is named, and open it. If a session is open it has to be saved and closed first, which needs save_open_session. Requires `session`.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Session name' },
        location: { type: 'string', description: 'Existing folder in which the session folder is created' },
        template_group: { type: 'string', description: 'Template category, as in the Dashboard' },
        template_name: { type: 'string', description: 'Template name' },
        sample_rate: { type: 'number', description: 'Default 48000' },
        bit_depth: { type: 'string', enum: ['16', '24', '32'], description: '32 is float. Default 24' },
        save_open_session: { type: 'boolean', description: 'Allow the open session to be saved and closed (default false)' },
      },
      required: ['name', 'location'],
    },
  },
  {
    name: 'import_stems',
    description:
      'Import audio files as new tracks that arrive named, in their folder, coloured and routed. dry_run is true by default and returns the plan: show it before running. ' +
      'Stereo files whose channels are identical come in as mono copies; files at another sample rate are converted; originals are never touched. ' +
      'Folder, colour, height and output come from `tracks`, then from ~/.protools-mcp/rules.json by instrument name. ' +
      'The result is checked against the timeline, and the new track ids are returned so delete_tracks can undo it. ' +
      'MIDI files are not accepted (see import_midi). Requires `session`, `editing` and `track_structure`.',
    inputSchema: {
      type: 'object',
      properties: {
        files: { type: 'array', items: { type: 'string' }, description: 'Absolute paths of files or folders, in track order' },
        tracks: {
          type: 'array',
          description: 'Settings for particular files; these win over rules',
          items: {
            type: 'object',
            properties: {
              file: { type: 'string', description: 'File name or full path' },
              name: { type: 'string', description: 'Track name (default: the file name without extension)' },
              folder: { type: 'string', description: 'Folder track to put it in; "" for none' },
              ...TRACK_SETTINGS_SCHEMA,
              keep_stereo: { type: 'boolean', description: 'Do not turn fake stereo into mono' },
              channels: { type: 'number', description: '1 or 2; needed for MP3, M4A and other files that cannot be read here' },
              skip: { type: 'boolean', description: 'Leave this file out' },
            },
            required: ['file'],
          },
        },
        position: { type: 'string', description: 'Where every file starts: samples, timecode, min:secs or bars|beats (default: session start)' },
        create_folders: { type: 'string', enum: ['basic', 'routing', 'no'], description: 'Kind of folder to make when one is missing (default basic)' },
        create_buses: { type: 'boolean', description: 'Create output buses the session does not have, in stereo (default true)' },
        use_rules: { type: 'boolean', description: 'Apply the rules file (default true)' },
        rules_path: { type: 'string', description: 'Rules file to use instead of ~/.protools-mcp/rules.json' },
        dry_run: { type: 'boolean', description: 'Return the plan only (default true)' },
      },
      required: ['files'],
    },
  },
  {
    name: 'import_session_tracks',
    description:
      'Import all the tracks of another session or template file into the open one. PTSL cannot choose among them. Tempo, meter and markers do not come with them. ' +
      'Reports the tracks that arrived. Requires `session`.',
    inputSchema: {
      type: 'object',
      properties: {
        session_path: { type: 'string', description: 'Absolute path of the .ptx or .ptxt file' },
        media: { type: 'string', enum: ['copy', 'link', 'consolidate', 'convert'], description: 'What to do with its audio (default copy)' },
        playlists: { type: 'string', enum: ['replace', 'overlay', 'none'], description: 'Main playlists: replace what is on matched tracks, overlay it, or import none (default replace)' },
        match_tracks: { type: 'boolean', description: 'Import onto tracks with the same name; otherwise always make new tracks (default false)' },
        clips: { type: 'boolean', description: 'Import clips and media (default true)' },
        clip_gain: { type: 'boolean', description: 'Import clip gain (default true)' },
        volume_automation: { type: 'boolean', description: 'Import volume automation (default true)' },
        track_data_preset_path: { type: 'string', description: 'Preset saved from the Import Session Data dialog, choosing which track data to import' },
      },
      required: ['session_path'],
    },
  },
];

const BIT_DEPTHS: Record<string, string> = { 16: 'BDepth_16', 24: 'BDepth_24', 32: 'BDepth_32Float' };

async function createSession(client: PTSLClient, args: any): Promise<ToolResult> {
  requirePermissions(client, 'creating a session', [PermissionGroup.SESSION]);
  if (!args.name || /[\\/:*?"<>|]/.test(args.name)) return failure('Provide a session name that can be used as a file name.');
  if (!path.isAbsolute(args.location ?? '') || !fs.existsSync(args.location)) return failure(`No folder at ${args.location}.`);
  if (!!args.template_group !== !!args.template_name) return failure('Give template_group and template_name together.');
  if (fs.existsSync(path.join(args.location, args.name))) return failure(`"${args.name}" already exists in ${args.location}.`);
  const rate = args.sample_rate ?? 48000;
  if (client.getSchema().enumNumber('SampleRate', `SRate_${rate}`) === undefined) return failure(`${rate} is not a session sample rate.`);

  const open = await openSession(client);
  if (open) {
    if (!args.save_open_session) return failure(`"${open.name}" is open. Pass save_open_session: true to have it saved and closed first.`);
    await sendStep(client, 'SaveSession', CommandId.SaveSession);
    await closeWithoutSaving(client);
  }
  try {
    await sendStep(client, 'CreateSession', CommandId.CreateSession, {
      session_name: args.name,
      session_location: args.location.replace(/[\\/]*$/, path.sep),
      file_type: 'FType_WAVE',
      sample_rate: `SRate_${rate}`,
      bit_depth: BIT_DEPTHS[args.bit_depth ?? '24'],
      input_output_settings: 'IOSettings_Last',
      is_interleaved: true,
      is_cloud_project: false,
      create_from_template: !!args.template_name,
      ...(args.template_name ? { template_group: args.template_group, template_name: args.template_name } : {}),
    });
  } catch (error) {
    if (!open || (await openSession(client))) throw error;
    await openSessionAt(client, open.path);
    throw new Error(`${errorText(error)}. "${open.name}" was saved and closed for this, and is open again.`);
  }
  const session = await waitForSession(client, (s) => s.name.toLowerCase() === args.name.toLowerCase());
  if (!session) {
    return failure(
      `Pro Tools reported success, but "${args.name}" is not the open session.` +
      `${open ? ` "${open.name}" was saved and closed for this: ${open.path}` : ''}`
    );
  }
  return success(
    `Created and opened "${session.name}" at ${session.path}.${open ? ` "${open.name}" was saved and closed.` : ''}\n` +
    `It has ${(await listTracks(client)).length} tracks.`
  );
}

interface Stem extends TrackSettings {
  file: string;
  name: string;
  folder: string;
  trackFormat: string;
  toMono: AudioInfo | null;
  convert: boolean;
  frames: number | null;
  notes: string[];
}

interface ImportPlan {
  stems: Stem[];
  newFolders: string[];
  newBuses: string[];
  position: number;
  sampleRate: number;
}

async function planImport(client: PTSLClient, args: any): Promise<ImportPlan> {
  await requireSession(client);
  const sampleRate = await sessionSampleRate(client);
  const existing = await listTracks(client);
  const userRules: InstrumentRule[] = args.use_rules === false ? [] : loadRules(args.rules_path);
  const files = expandAudioPaths(args.files ?? []);
  const overrides: any[] = args.tracks ?? [];
  const overrideFor = (file: string) => overrides.find((o) => samePath(o.file, file) || o.file.toLowerCase() === path.basename(file).toLowerCase());
  for (const o of overrides) {
    if (!files.some((f) => overrideFor(f) === o)) throw new Error(`\`tracks\` names "${o.file}", which is not among the files or is listed twice.`);
  }

  const stems: Stem[] = [];
  const names = new Set(existing.map((t) => t.name.toLowerCase()));
  for (const file of files) {
    const own = overrideFor(file) ?? {};
    if (own.skip) continue;
    if (/\.midi?$/i.test(file)) throw new Error(`${path.basename(file)} is a MIDI file. Use import_midi.`);
    if (!AUDIO_FILE.test(file)) throw new Error(`${path.basename(file)} is not an audio file.`);
    const notes: string[] = [];
    const base = path.basename(file, path.extname(file));
    const rule = args.use_rules === false ? null : matchRule(base, userRules);
    if (rule) notes.push(`recognised as ${rule.name}`);

    let info: AudioInfo | null = null;
    try {
      info = await readAudioInfo(file);
    } catch (error) {
      if (!own.channels) {
        throw new Error(`${path.basename(file)} could not be read (${errorText(error)}). Give its channels (1 or 2) in \`tracks\` to import it anyway.`);
      }
    }
    let channels: number = info?.channels ?? own.channels;
    let toMono: AudioInfo | null = null;
    if (info) {
      const levels = await measureLevels(info);
      if (levels.silent) notes.push('SILENT throughout');
      if (levels.stereo === 'dual_mono' && !own.keep_stereo) {
        toMono = info;
        channels = 1;
        notes.push('fake stereo, imported as mono; may play quieter, by the session\'s pan depth');
      } else if (levels.stereo === 'left_only' || levels.stereo === 'right_only') {
        notes.push(`only the ${levels.stereo === 'left_only' ? 'left' : 'right'} channel has sound; kept stereo, since PTSL cannot set a pan`);
      }
    }
    if (!TRACK_FORMATS[channels]) throw new Error(`${path.basename(file)} has ${channels} channels; only mono and stereo files are supported.`);
    const convert = !info || info.sampleRate !== sampleRate;
    if (info && convert) notes.push(`converted from ${info.sampleRate} Hz`);

    let name: string = own.name ?? base;
    if (names.has(name.toLowerCase())) {
      if (own.name) throw new Error(`A track named "${name}" already exists or is used twice.`);
      let n = 1;
      while (names.has(`${name} ${n}`.toLowerCase())) n++;
      notes.push(`"${name}" is taken`);
      name = `${name} ${n}`;
    }
    names.add(name.toLowerCase());

    // An output given for this file replaces the rule's, in whichever form it was given.
    const ownOutput = own.output_bus || own.like_track;
    const stem: Stem = {
      file, name, folder: own.folder ?? rule?.folder ?? '', trackFormat: TRACK_FORMATS[channels], toMono, convert, notes,
      frames: info && !convert ? info.frames : null,
      color: own.color ?? rule?.color, height: own.height ?? rule?.height,
      output_bus: ownOutput ? own.output_bus : rule?.output_bus, like_track: own.like_track,
    };
    checkSettings(client, name, stem);
    stems.push(stem);
  }
  if (stems.length === 0) throw new Error('There are no audio files to import.');

  const newFolders: string[] = [];
  for (const folder of new Set(stems.map((s) => s.folder).filter(Boolean))) {
    const matches = existing.filter((t) => t.name === folder);
    if (matches.length > 1) throw new Error(`${matches.length} tracks are named "${folder}", so it cannot be used as a folder.`);
    if (matches.length === 1 && !isFolderTrack(matches[0])) throw new Error(`"${folder}" is a track, not a folder.`);
    if (matches.length === 0) {
      if (stems.some((s) => s.name.toLowerCase() === folder.toLowerCase())) throw new Error(`"${folder}" would be both a folder and a track.`);
      if (args.create_folders === 'no') throw new Error(`There is no folder named "${folder}".`);
      newFolders.push(folder);
    }
  }
  const newBuses: string[] = [];
  const buses = new Set(stems.map((s) => s.output_bus).filter((b): b is string => !!b));
  if (buses.size) {
    const known = await sourceNames(client, 'EMSType_Bus');
    for (const bus of buses) {
      if (await findRememberedBus(client, bus)) continue;
      if (known.includes(bus)) {
        throw new Error(`Bus "${bus}" is in use, but its id is not known. Use like_track with a track already routed to it.`);
      }
      newBuses.push(bus);
    }
  }
  for (const like of new Set(stems.map((s) => s.like_track).filter(Boolean))) {
    if (existing.filter((t) => t.name === like).length !== 1) throw new Error(`like_track "${like}" does not name one existing track.`);
  }
  return { stems, newFolders, newBuses, sampleRate, position: args.position ? await toSamples(client, args.position) : 0 };
}

/** Create one track, inside a folder if given, and confirm where it landed. Its id goes into createdIds even if that fails. */
async function createTrackIn(
  client: PTSLClient, createdIds: string[], name: string, type: string, format: string, folder: string
): Promise<{ id: string; name: string; parent: string }> {
  const response = await sendStep(client, `Creating track "${name}"`, CommandId.CreateNewTracks, {
    number_of_tracks: 1, track_name: name, track_type: type, track_format: format, track_timebase: 'TTimebase_Samples',
    ...(folder ? { insertion_point_position: 'TIPoint_Last', insertion_point_track_name: folder } : {}),
  });
  const id: string = response.response_body?.created_track_ids?.[0];
  const created = (await listTracks(client)).find((t) => (id ? t.id === id : t.name === (response.response_body?.created_track_names?.[0] ?? name)));
  if (!created) throw new Error(`track "${name}" is not in the session after creating it`);
  createdIds.push(created.id);
  if (folder && created.parent_folder_name !== folder) throw new Error(`track "${created.name}" was created, but not inside "${folder}"`);
  return { id: created.id, name: created.name, parent: created.parent_folder_name || '' };
}

async function importStems(client: PTSLClient, args: any): Promise<ToolResult> {
  const plan = await planImport(client, args);
  const folderKind = args.create_folders === 'routing' ? 'routing' : 'basic';
  if (args.dry_run ?? true) {
    return success([
      '**Plan** (nothing has been changed)', '',
      ...(plan.newFolders.length ? [`New ${folderKind} folders: ${plan.newFolders.join(', ')}`] : []),
      ...(plan.newBuses.length ? [`Buses to look up${args.create_buses === false ? '' : ', and create if the session does not have them'}: ${plan.newBuses.join(', ')}`] : []),
      `Position: sample ${plan.position}`,
      `Tracks (${plan.stems.length}):`,
      ...plan.stems.map((s) => {
        const settings = describeSettings(s);
        return `- ${path.basename(s.file)} → "${s.name}" (${s.trackFormat.replace('TFormat_', '').toLowerCase()})` +
          `${s.folder ? ` in "${s.folder}"` : ''}${settings ? `, ${settings}` : ''}${s.notes.length ? ` — ${s.notes.join('; ')}` : ''}`;
      }),
      '', 'Run again with dry_run: false to import.',
    ].join('\n'));
  }

  requirePermissions(client, 'importing stems', [PermissionGroup.SESSION, PermissionGroup.EDITING, PermissionGroup.TRACK_STRUCTURE]);
  const problems: string[] = [];
  const made: { stem: Stem; id: string; name: string }[] = [];
  const createdIds: string[] = [];
  const scratch = realPath(fs.mkdtempSync(path.join(os.tmpdir(), 'ptmcp-import-')));
  let keepScratch = false;
  let leftover = '';
  try {
    const missingBuses = new Set<string>();
    const lookup = await prepareBuses(client, [...new Set(plan.stems.flatMap((s) => s.output_bus ?? []))]);
    problems.push(...lookup.problems);
    for (const [bus, reason] of lookup.missing) {
      try {
        if (args.create_buses === false || !plan.newBuses.includes(bus)) throw new Error(reason);
        await createBus(client, bus, 'SFormat_Stereo');
      } catch (error) {
        missingBuses.add(bus);
        problems.push(`Tracks meant for bus "${bus}" keep their default output: ${errorText(error)}`);
      }
    }
    for (const folder of plan.newFolders) {
      const track = await createTrackIn(
        client, createdIds, folder, folderKind === 'routing' ? 'TType_RoutingFolder' : 'TType_BasicFolder',
        folderKind === 'routing' ? 'TFormat_Stereo' : 'TFormat_None', ''
      );
      if (track.name !== folder) throw new Error(`the folder "${folder}" was named "${track.name}", because the name is held elsewhere`);
    }

    // Import first: a file Pro Tools refuses then leaves no empty track behind.
    const clipIds = new Map<Stem, string[]>();
    for (const convert of [false, true]) {
      const group = plan.stems.filter((s) => s.convert === convert);
      if (group.length === 0) continue;
      const sources = new Map<string, Stem>();
      for (const [i, stem] of group.entries()) {
        let source = stem.file;
        if (stem.toMono) {
          // Its own folder keeps the original file name without clashes.
          const folder = path.join(scratch, `${convert ? 'c' : 'k'}${i}`);
          fs.mkdirSync(folder);
          source = path.join(folder, `${path.basename(stem.file, path.extname(stem.file))}.wav`);
          await writeFirstChannel(stem.toMono, source);
        }
        sources.set(source, stem);
      }
      const hadScratch: boolean = keepScratch;
      // Kept unless the response shows that the session does not use it.
      keepScratch = keepScratch || group.some((s) => s.toMono);
      const response = await sendStep(client, 'ImportAudioToClipList', CommandId.ImportAudioToClipList, {
        file_list: [...sources.keys()],
        audio_operations: convert ? 'AOperations_ConvertAudio' : 'AOperations_CopyAudio',
      });
      const entries: any[] = response.response_body?.file_list ?? [];
      const linked = entries.flatMap((e) => e.destination_file_list ?? []).some((f: any) => f.file_path && isInside(f.file_path, scratch));
      keepScratch = hadScratch || linked;
      const failures: any[] = response.response_body?.failure_list ?? [];
      for (const [source, stem] of sources) {
        const entry = entries.find((e) => samePath(e.original_input_path ?? '', source));
        // A multichannel file has a clip per channel, all of which make up the one stereo clip.
        const ids = (entry?.destination_file_list ?? []).flatMap((f: any) => f.clip_id_list ?? []);
        if (ids.length) clipIds.set(stem, ids);
        else {
          const reason = failures.find((f) => samePath(f.file_path ?? '', source))?.failure_message;
          problems.push(`${path.basename(stem.file)} was not imported${reason ? `: ${reason}` : ''}.`);
        }
      }
    }

    for (const stem of plan.stems) {
      const ids = clipIds.get(stem);
      if (!ids) continue;
      try {
        const track = await createTrackIn(client, createdIds, stem.name, 'TType_Audio', stem.trackFormat, stem.folder);
        if (track.name !== stem.name) problems.push(`"${stem.name}" was named "${track.name}", because the name is held elsewhere.`);
        await sendStep(client, `Placing ${path.basename(stem.file)}`, CommandId.SpotClipsByID, {
          src_clips: ids,
          dst_track_id: track.id,
          dst_location_data: {
            location_type: 'SLType_Start',
            location: { location: String(plan.position), time_type: 'TLType_Samples' },
          },
        });
        made.push({ stem, ...track });
        if (!stem.folder && track.parent) problems.push(`"${track.name}" was put inside "${track.parent}" by Pro Tools, not at the top level.`);
        const reachable = stem.output_bus && missingBuses.has(stem.output_bus) ? { ...stem, output_bus: undefined } : stem;
        problems.push(...(await applySettings(client, track.name, reachable)));
      } catch (error) {
        problems.push(`${path.basename(stem.file)}: ${errorText(error)}`);
      }
    }

    // A Completed status does not prove a clip was placed; the timeline does.
    const timeline = await readTimeline(client);
    for (const { stem, name } of made) {
      const clips = timeline.find((t) => t.name === name)?.clips ?? [];
      if (clips.length !== 1) {
        problems.push(`"${name}" has ${clips.length} clips on the timeline, not 1.`);
      } else if (Number(clips[0].startTime) !== plan.position) {
        problems.push(`"${name}" starts at sample ${clips[0].startTime}, not ${plan.position}.`);
      } else if (stem.frames !== null && Math.abs(Number(clips[0].endTime) - plan.position - stem.frames) > 1) {
        problems.push(`"${name}" is ${Number(clips[0].endTime) - plan.position} samples long, but its file has ${stem.frames}.`);
      }
    }
  } catch (error) {
    problems.push(`Stopped: ${errorText(error)}`);
  } finally {
    if (keepScratch) {
      problems.push(`The session may use mono copies in ${scratch}, which has been kept: consolidate or copy those files into the session before removing it.`);
    }
    try {
      if (!keepScratch) fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      leftover = scratch;
    }
  }

  const lines = [
    `Imported ${made.length} of ${plan.stems.length} files.`,
    ...made.map((m) => `- "${m.name}"${m.stem.folder ? ` in "${m.stem.folder}"` : ''}`),
    ...(problems.length ? ['', 'Problems:', ...problems.map((p) => `- ${p}`)] : ['', 'Every clip was checked on the timeline.']),
    ...(leftover ? ['', `Temporary files could not be removed from ${leftover}.`] : []),
    ...(createdIds.length ? ['', `To undo, delete_tracks with track_ids: ${JSON.stringify(createdIds)}`] : []),
  ];
  return { ...success(lines.join('\n')), ...(problems.length ? { isError: true } : {}) };
}

async function importSessionTracks(client: PTSLClient, args: any): Promise<ToolResult> {
  requirePermissions(client, 'importing session tracks', [PermissionGroup.SESSION]);
  const source: string = args.session_path ?? '';
  if (!path.isAbsolute(source) || !/\.ptxt?$/i.test(source) || !fs.existsSync(source)) return failure(`No .ptx or .ptxt file at ${source}.`);
  const session = await requireSession(client);
  if (samePath(session.path, source)) return failure('That session is the one that is open.');

  const media: Record<string, string> = {
    copy: 'AMOptions_CopyFromSourceAudio', link: 'AMOptions_LinkToSourceAudio',
    consolidate: 'AMOptions_ConsolidateFromSourceAudio', convert: 'AMOptions_ForceToTargetSessionFormat',
  };
  const playlists: Record<string, string> = {
    replace: 'MPOptions_ImportReplaceExistingPlaylists', overlay: 'MPOptions_ImportOverlayNewOnExistingPlaylists', none: 'MPOptions_DoNotImport',
  };
  const before = new Set((await listTracks(client)).map((t) => t.id));
  // Every field is sent, empty or not: Pro Tools fails with the bare name of a missing one, or "unknown error".
  await sendStep(client, 'Import', CommandId.Import, {
    session_path: source,
    import_type: 'IType_Session',
    session_data: {
      audio_options: media[args.media ?? 'copy'],
      audio_handle_size: 0,
      video_options: 'VMOptions_LinkToSourceVideo',
      match_options: args.match_tracks ? 'MTOptions_MatchTracks' : 'MTOptions_ImportAsNewTrack',
      playlist_options: playlists[args.playlists ?? 'replace'],
      track_data_to_import: {
        track_data_preset_path: args.track_data_preset_path ?? '',
        clip_gain: args.clip_gain ?? true,
        clips_and_media: args.clips ?? true,
        volume_automation: args.volume_automation ?? true,
      },
      timecode_mapping_units: 'TCMOptions_MaintainAbsoluteTimeCodeValues',
      timecode_mapping_start_time: '00:00:00:00',
      adjust_session_start_time_to_match_source: false,
    },
  });
  const added = (await listTracks(client)).filter((t) => !before.has(t.id));
  if (added.length === 0 && !args.match_tracks) return failure('Pro Tools reported success, but no new tracks arrived.');
  return success([
    `Imported from ${path.basename(source)}: ${added.length} new tracks.`,
    ...added.map((t) => `- "${t.name}" (${t.type})${t.parent_folder_name ? ` in "${t.parent_folder_name}"` : ''}`),
    ...(args.match_tracks ? ['Tracks with matching names were imported onto the existing ones, and are not listed.'] : []),
  ].join('\n'));
}

export async function handleStemTool(toolName: string, args: any, client: PTSLClient): Promise<ToolResult> {
  try {
    if (toolName === 'create_session') return await createSession(client, args);
    if (toolName === 'import_stems') return await importStems(client, args);
    return await importSessionTracks(client, args);
  } catch (error) {
    return failure(errorText(error));
  }
}
