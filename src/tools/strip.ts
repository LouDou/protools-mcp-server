import { findSilence } from '../audio/analysis.js';
import { AudioInfo, readAudioInfo } from '../audio/wav.js';
import { PTSLClient } from '../grpc/client.js';
import { CommandId, PermissionGroup } from '../grpc/commands.js';
import {
  ToolResult, errorText, failure, formatSeconds, listTracks, requirePermissions, selectSamples, selectedSamples, sendStep,
  sessionSampleRate, success, toSamples, tracksNamed,
} from './support.js';
import { ClipInstance, TrackMap, readTimeline } from './timeline.js';

export const stripTools = [
  {
    name: 'strip_silence',
    description:
      'Clear the silent parts of the clips on some audio tracks. dry_run is true by default and returns the ranges: show them before running. ' +
      'Silence is found in the source files, so clip gain and plug-ins do not affect it. Runs in Slip mode with automation left alone, both restored afterwards. ' +
      'The timeline is checked after the first cut, regularly after it, and at the end; if anything else moved, the cuts since the last good check are undone and the run stops. ' +
      'Clip groups, clips whose length differs from their source and clips that are silent throughout are skipped and reported. ' +
      'PTSL does not show Elastic Audio: ask the user to render or commit warped tracks first, or sound may be cut. Nor does it show clip locks, and locked clips are cut like any other. Each cut is one step of Pro Tools\' undo. Requires `clipboard`.',
    inputSchema: {
      type: 'object',
      properties: {
        track_names: { type: 'array', items: { type: 'string' }, description: 'Audio tracks to strip' },
        threshold_db: { type: 'number', description: 'Peak level below which audio is silence, in dBFS (default -48)' },
        min_silence: { type: 'number', description: 'Shortest silence to remove, in seconds (default 0.5)' },
        start_pad: { type: 'number', description: 'Seconds kept before a sound (default 0.02)' },
        end_pad: { type: 'number', description: 'Seconds kept after a sound (default 0.1)' },
        start: { type: 'string', description: 'Only cut from here: samples, timecode, min:secs or bars|beats' },
        end: { type: 'string', description: 'Only cut up to here' },
        dry_run: { type: 'boolean', description: 'Return the ranges only (default true)' },
      },
      required: ['track_names'],
    },
  },
];

/** Cuts between timeline checks, well inside the length of Pro Tools' undo queue. */
const CHECK_EVERY = 20;

const ELASTIC_AUDIO = 'Tracks using Elastic Audio must be rendered or committed first: PTSL does not show warping inside a clip, so the silence found in the file may not be silent on the track.';

const NO_EFFECT = 'A track that is showing automation can do this, and may then have lost some: look at Edit > Undo in Pro Tools.';

interface Cut { track: string; start: number; end: number }

/** A stereo clip is listed per channel (`Name.L`, `Name.R`) in the clip list, and may be without the suffix in the timeline. */
const withoutChannel = (name: string) => name.replace(/\.(L|R)$/, '');

/** The part of a source file a clip plays, or a reason it cannot be told. */
async function clipSource(
  clip: ClipInstance, stereo: boolean, clipList: any[], files: Map<string, string>, infos: Map<string, AudioInfo>, sampleRate: number
): Promise<{ sources: AudioInfo[]; offset: number } | string> {
  if (clip.isGroup) return 'it is a clip group';
  const length = Number(clip.endTime) - Number(clip.startTime);
  let entries = clipList.filter((c) => c.clip_full_name === clip.name);
  if (stereo) {
    // Both channels count: the timeline may name only the left one.
    const root = withoutChannel(clip.name);
    const sides = ['L', 'R'].map((side) => clipList.filter((c) => c.clip_full_name === `${root}.${side}`));
    if (sides.some((s) => s.length)) {
      if (sides.some((s) => s.length === 0)) return 'only one of its channels is in the clip list';
      entries = sides.flat();
    }
  }
  if (entries.length === 0) return 'it is not in the clip list';
  const offsets = new Set(entries.map((c) => Number(c.src_start_point?.position)));
  if (offsets.size !== 1 || entries.length > (stereo ? 2 : 1)) return 'several clips share its name';
  const sources: AudioInfo[] = [];
  for (const entry of entries) {
    if (![entry.src_start_point, entry.src_end_point].every((p) => p?.time_type === 'BTType_Samples')) return 'its position in the file is not given in samples';
    if (Number(entry.src_end_point.position) - Number(entry.src_start_point.position) !== length) {
      return 'its length differs from its source (faded, warped or varisped)';
    }
    const file = files.get(entry.file_id);
    if (!file) return 'its file is missing';
    let info = infos.get(file);
    if (!info) {
      try {
        info = await readAudioInfo(file);
      } catch (error) {
        return `its file could not be read (${errorText(error)})`;
      }
      infos.set(file, info);
    }
    if (info.sampleRate !== sampleRate) return `its file is at ${info.sampleRate} Hz`;
    if (!sources.includes(info)) sources.push(info);
  }
  if (stereo && sources.reduce((sum, s) => sum + s.channels, 0) < 2) return 'only one of its channels could be found';
  return { sources, offset: [...offsets][0] };
}

/** Ranges silent in both lists. */
function intersect(a: [number, number][], b: [number, number][]): [number, number][] {
  return a.flatMap(([s, e]) => b
    .map(([s2, e2]): [number, number] => [Math.max(s, s2), Math.min(e, e2)])
    .filter(([from, to]) => to > from));
}

/** The timeline once these cuts are made, as sorted sound ranges per track. */
function expected(timeline: TrackMap[], cuts: Cut[]): string {
  return JSON.stringify(timeline.map((track) => {
    let ranges = track.clips.map((c): [number, number] => [Number(c.startTime), Number(c.endTime)]);
    for (const cut of cuts.filter((c) => c.track === track.name)) {
      ranges = ranges.flatMap(([s, e]): [number, number][] =>
        cut.end <= s || cut.start >= e ? [[s, e]] : [[s, cut.start], [cut.end, e]].filter(([from, to]) => to > from) as [number, number][]);
    }
    return [track.name, ranges.sort((x, y) => x[0] - y[0])];
  }));
}

async function stripSilence(client: PTSLClient, args: any): Promise<ToolResult> {
  const options = {
    thresholdDb: args.threshold_db ?? -48, minSilence: args.min_silence ?? 0.5,
    startPad: args.start_pad ?? 0.02, endPad: args.end_pad ?? 0.1,
  };
  if (options.thresholdDb >= 0) return failure('threshold_db must be below 0.');
  if (options.minSilence <= 0 || options.startPad < 0 || options.endPad < 0) return failure('min_silence must be above 0, and the pads not below it.');
  const allTracks = await listTracks(client);
  const chosen = tracksNamed(allTracks, args.track_names ?? []);
  const names = chosen.map((t) => t.name);
  if (names.length === 0) return failure('Provide track_names.');
  const from = args.start ? await toSamples(client, args.start) : 0;
  const to = args.end ? await toSamples(client, args.end) : Infinity;
  if (to <= from) return failure('The range ends before it starts.');

  const sampleRate = await sessionSampleRate(client);
  const timeline = await readTimeline(client);
  const clipResponse = await sendStep(client, 'GetClipList', CommandId.GetClipList);
  const clipList: any[] = clipResponse.response_body?.clip_list ?? [];
  const fileResponse = await sendStep(client, 'GetFileLocation', CommandId.GetFileLocation, { file_filters: ['FLTFilter_AudioFiles'] });
  const files = new Map<string, string>((fileResponse.response_body?.file_locations ?? []).map((f: any) => [f.file_id, f.path]));

  const infos = new Map<string, AudioInfo>();
  const cuts: Cut[] = [];
  const skipped: string[] = [];
  for (const name of names) {
    const track = timeline.find((t) => t.name === name);
    const format = String(chosen.find((t) => t.name === name)!.format ?? '').replace(/^TF(ormat)?_/, '');
    if (!['Mono', 'Stereo'].includes(format)) {
      skipped.push(`${name}: only mono and stereo tracks are supported`);
      continue;
    }
    if (!track || track.clips.length === 0) {
      skipped.push(`${name}: no audio clips`);
      continue;
    }
    for (const clip of track.clips) {
      const start = Number(clip.startTime);
      const length = Number(clip.endTime) - start;
      if (start >= to || start + length <= from) continue;
      const source = await clipSource(clip, format === 'Stereo', clipList, files, infos, sampleRate);
      if (typeof source === 'string') {
        skipped.push(`${name}: "${clip.name}" at ${start}: ${source}`);
        continue;
      }
      let silence: [number, number][] | null = null;
      for (const info of source.sources) {
        const found = await findSilence(info, source.offset, source.offset + length, options);
        silence = silence ? intersect(silence, found) : found;
      }
      if (silence!.length === 1 && silence![0][0] === source.offset && silence![0][1] === source.offset + length) {
        skipped.push(`${name}: "${clip.name}" at ${start}: silent throughout, so left whole`);
        continue;
      }
      for (const [s, e] of silence!) {
        const cut = { track: name, start: Math.max(from, start + s - source.offset), end: Math.min(to, start + e - source.offset) };
        if (cut.end > cut.start) cuts.push(cut);
      }
    }
  }

  const total = cuts.reduce((sum, c) => sum + c.end - c.start, 0);
  const describe = (c: Cut) => `- ${c.track}: ${formatSeconds(c.start / sampleRate)}–${formatSeconds(c.end / sampleRate)} (samples ${c.start}–${c.end})`;
  const skippedLines = skipped.length ? ['', 'Skipped:', ...skipped.map((s) => `- ${s}`)] : [];
  if (cuts.length === 0) return success(['No silence to remove.', ...skippedLines].join('\n'));
  if (args.dry_run ?? true) {
    return success([
      '**Plan** (nothing has been changed)', '',
      `Below ${options.thresholdDb} dB for ${options.minSilence} s or more: ${cuts.length} ranges, ${formatSeconds(total / sampleRate)} in all.`,
      ...cuts.map(describe), ...skippedLines, '', `Check first: ${ELASTIC_AUDIO}`, 'Locked clips are cut like any other: PTSL does not show locks, and they do not stop Clear.', '', 'Run again with dry_run: false to clear them.',
    ].join('\n'));
  }

  requirePermissions(client, 'clearing silence', [PermissionGroup.CLIPBOARD]);
  const selection = await selectedSamples(client);
  const modeResponse = await sendStep(client, 'GetEditMode', CommandId.GetEditMode);
  const mode = modeResponse.response_body?.current_setting;
  const optionsResponse = await sendStep(client, 'GetEditModeOptions', CommandId.GetEditModeOptions);
  const editOptions = optionsResponse.response_body?.edit_mode_options;
  if (!mode || !editOptions) return failure('Could not read the edit mode, so nothing was changed.');

  const problems: string[] = [];
  let sent = 0;
  let completed = 0;
  /** Cuts seen on the timeline. */
  let checked = 0;
  /** The timeline holds something other than the checked cuts, or could not be read. */
  let uncertain = false;
  const holds = async (count: number) => expected(await readTimeline(client), []) === expected(timeline, cuts.slice(0, count));
  try {
    // In Shuffle, clearing a range would pull everything after it earlier.
    await sendStep(client, 'SetEditMode', CommandId.SetEditMode, { edit_mode: 'EMode_Slip' });
    await sendStep(client, 'SetEditModeOptions', CommandId.SetEditModeOptions, {
      edit_mode_options: { ...editOptions, link_track_and_edit_selection: true, link_timeline_and_edit_selection: true, automation_follows_edit: false },
    });
    const applied = (await sendStep(client, 'GetEditMode', CommandId.GetEditMode)).response_body?.current_setting;
    if (!/_Slip$/.test(String(applied))) throw new Error(`the edit mode is ${applied}, not Slip`);

    let selectedTrack = '';
    for (const cut of cuts) {
      if (cut.track !== selectedTrack) {
        await sendStep(client, 'SelectTracksByName', CommandId.SelectTracksByName, { track_names: [cut.track], selection_mode: 'SMode_Replace' });
        selectedTrack = cut.track;
      }
      await selectSamples(client, cut.start, cut.end);
      // Counted first: a request that fails may have been carried out.
      sent++;
      await sendStep(client, 'Clear', CommandId.Clear);
      completed++;
      if (sent !== 1 && sent % CHECK_EVERY !== 0 && sent !== cuts.length) continue;
      if (!(await holds(sent))) throw new Error('the timeline was not as expected (an edit group can do this)');
      checked = sent;
    }
  } catch (error) {
    let outcome = '';
    try {
      if (sent > checked) {
        if (await holds(sent)) checked = sent;
        else if (sent - 1 > checked && (await holds(sent - 1))) {
          checked = sent - 1;
          if (completed === sent) {
            // It may have left an undo step for automation it removed.
            uncertain = true;
            outcome = ` The last one cleared no audio. ${NO_EFFECT}`;
          }
        } else {
          // A Clear that did nothing left no undo step, so undoing it would take back the user's own last edit.
          let steps = sent - checked;
          let back = await holds(checked);
          outcome = back
            ? ' No audio was cleared since the last good check, so nothing was undone. ' + NO_EFFECT
            : ' The cuts since the last good check were undone.';
          while (!back && steps-- > 0) {
            await sendStep(client, 'Undo', CommandId.Undo, { levels: 1 });
            back = await holds(checked);
          }
          if (!back) {
            uncertain = true;
            outcome = ' Undoing did NOT bring the timeline back: check Pro Tools.';
          }
        }
      }
    } catch (failed) {
      uncertain = true;
      outcome = ` The timeline could not be checked after that (${errorText(failed)}), so up to ${sent - checked} more cuts may have been made: check Pro Tools.`;
    }
    problems.push(`Stopped after ${checked} of ${cuts.length} cuts: ${errorText(error)}.${outcome}`);
  }
  for (const [what, restore] of [
    ['the edit options', () => sendStep(client, 'SetEditModeOptions', CommandId.SetEditModeOptions, { edit_mode_options: editOptions })],
    ['the edit mode', () => sendStep(client, 'SetEditMode', CommandId.SetEditMode, { edit_mode: mode })],
    ['the track selection', async () => {
      const selected = allTracks.filter((t) => !/None$/.test(String(t.track_attributes?.is_selected ?? 'None'))).map((t) => t.name);
      await sendStep(client, 'SelectTracksByName', CommandId.SelectTracksByName, selected.length
        ? { track_names: selected, selection_mode: 'SMode_Replace' }
        : { track_names: names, selection_mode: 'SMode_Subtract' });
    }],
    ['the selection', () => selectSamples(client, selection.start, selection.end)],
  ] as [string, () => Promise<unknown>][]) {
    try {
      await restore();
    } catch (error) {
      problems.push(`Could not restore ${what}: ${errorText(error)}`);
    }
  }
  return {
    ...success([
      `Cleared ${checked} of ${cuts.length} silent ranges${problems.length ? '' : `, ${formatSeconds(total / sampleRate)} in all. The timeline was checked`}.`,
      ...(problems.length ? problems.map((p) => `Problem: ${p}`) : []), ...skippedLines,
      ...(uncertain ? ['', 'Look at Edit > Undo in Pro Tools before undoing anything: the number of steps is not known.']
        : checked ? ['', `To undo, undo ${checked} time${checked === 1 ? '' : 's'}.`] : []),
    ].join('\n')),
    ...(problems.length ? { isError: true } : {}),
  };
}

export async function handleStripTool(_toolName: string, args: any, client: PTSLClient): Promise<ToolResult> {
  try {
    return await stripSilence(client, args);
  } catch (error) {
    return failure(errorText(error));
  }
}
