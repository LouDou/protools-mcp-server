import * as fs from 'fs';
import * as path from 'path';
import { findBuses, sessionKey, sourceNames } from '../buses.js';
import { getConfigDir } from '../config.js';
import { PTSLClient } from '../grpc/client.js';
import { CommandId, PermissionGroup } from '../grpc/commands.js';
import { automaticLabel, missingOutputs, takeSnapshot, trackOutput } from '../snapshots.js';
import { applySettings } from '../trackSettings.js';
import { ToolResult, createTrackIn, errorText, failure, listTracks, requirePermissions, requireSession, sendStep, success } from './support.js';
import { assignOutput, resolveColor } from './tracks.js';

/**
 * Boxed groups: a routing folder that holds a sum aux, a parallel aux and the
 * source tracks. The sources feed the sum, the sum feeds the parallel through a
 * send, and both auxes feed the folder.
 *
 * PTSL cannot move tracks, set inputs, add sends or rename buses. Those steps are
 * given to the user as a checklist, and the ones PTSL shows are checked afterwards.
 */

export const boxedGroupTools = [
  {
    name: 'set_up_boxed_groups',
    description:
      'Re-arrange a tracking session for mixing. Each group (Drums, Vocals, Guitars, ...) becomes a routing folder "[]Drums" holding a sum aux "ΣDrums", a parallel aux "Para_Drums" and the existing tracks: ' +
      'tracks → ΣDrums → []Drums, with ΣDrums sending to Para_Drums → []Drums. ' +
      'Creates the folder and auxes, routes everything over the next free stereo buses, and colours it. PTSL cannot move tracks into folders, set inputs, add sends or rename buses, so the result has a checklist of those steps: ' +
      'pass it on to the user in full, because the group is silent until they are done, then run check_boxed_groups. ' +
      'dry_run is true by default and returns the plan. Requires `track_structure`, and `track_state` for colours.',
    inputSchema: {
      type: 'object',
      properties: {
        groups: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Group name without prefix, such as "Drums"' },
              tracks: { type: 'array', items: { type: 'string' }, description: 'Existing tracks that belong in it' },
              parallel: { type: 'boolean', description: 'Include the parallel aux (default true)' },
              color: { type: 'string', description: 'Curated name (red, blue, ...) or hex, for the folder, the auxes and the tracks' },
            },
            required: ['name', 'tracks'],
          },
        },
        folder_prefix: { type: 'string', description: 'Default "[]"' },
        sum_prefix: { type: 'string', description: 'Default "Σ"' },
        parallel_prefix: { type: 'string', description: 'Default "Para_"' },
        dry_run: { type: 'boolean', description: 'Return the plan only (default true)' },
      },
      required: ['groups'],
    },
  },
  {
    name: 'check_boxed_groups',
    description:
      'After the user has done the manual steps of set_up_boxed_groups: check what PTSL shows (tracks in the folder, outputs, bus names) and list what is left. Changes nothing. Inputs, sends and colours of buses cannot be read.',
    inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'Only this group (default: all set up in this session)' } } },
  },
];

interface TrackRef { id: string; name: string }

/** What one group was set up with, kept by session so it can be checked and its buses are not given out twice. */
interface BoxedGroup {
  name: string;
  folder: TrackRef;
  sum: TrackRef;
  parallel?: TrackRef;
  tracks: TrackRef[];
  /** Bus names at the time, by what each feeds. */
  buses: { folder: string; sum: string; parallel?: string };
  color?: string;
}

const groupFile = () => path.join(getConfigDir(), 'groups.json');
const loadGroups = (): Record<string, BoxedGroup[]> => (fs.existsSync(groupFile()) ? JSON.parse(fs.readFileSync(groupFile(), 'utf8')) : {});

function saveGroup(sessionPath: string, group: BoxedGroup): void {
  const all = loadGroups();
  const key = sessionKey(sessionPath);
  all[key] = [...(all[key] ?? []).filter((g) => g.name !== group.name), group];
  fs.mkdirSync(getConfigDir(), { recursive: true });
  fs.writeFileSync(groupFile(), JSON.stringify(all, null, 2));
}

interface Planned { name: string; folder: string; sum: string; parallel?: string; tracks: any[]; color?: string }

async function plan(client: PTSLClient, args: any): Promise<Planned[]> {
  if (!Array.isArray(args.groups) || !args.groups.length) throw new Error('Give at least one group.');
  const all = await listTracks(client);
  const taken = new Set(all.map((t) => t.name.toLowerCase()));
  const used = new Set<string>();
  const groups: Planned[] = [];
  for (const g of args.groups) {
    if (!g.name || !g.tracks?.length) throw new Error('Each group needs a name and tracks.');
    const planned: Planned = {
      name: g.name, folder: `${args.folder_prefix ?? '[]'}${g.name}`, sum: `${args.sum_prefix ?? 'Σ'}${g.name}`,
      ...(g.parallel === false ? {} : { parallel: `${args.parallel_prefix ?? 'Para_'}${g.name}` }), tracks: [], color: g.color,
    };
    for (const name of [planned.folder, planned.sum, planned.parallel]) {
      if (!name) continue;
      if (taken.has(name.toLowerCase())) throw new Error(`"${name}" already exists or is used twice. To see what is left to do on a group that has been set up, use check_boxed_groups.`);
      taken.add(name.toLowerCase());
    }
    if (g.color) await resolveColor(client, g.color);
    for (const name of g.tracks) {
      const matches = all.filter((t) => t.name === name);
      if (matches.length !== 1) throw new Error(`${matches.length || 'No'} track${matches.length === 1 ? '' : 's'} named "${name}".`);
      if (used.has(name)) throw new Error(`"${name}" is listed twice.`);
      if (!/^(TType|TT)_(Audio|Aux|AuxInput|Instrument)$/.test(matches[0].type)) throw new Error(`"${name}" is not an audio, aux or instrument track.`);
      used.add(name);
      planned.tracks.push(matches[0]);
    }
    groups.push(planned);
  }
  return groups;
}

const quoted = (names: string[]) => names.map((n) => `"${n}"`).join(', ');
const parts = (g: { folder: any; sum: any; parallel?: any }) => (g.parallel ? 3 : 2);

/** Choose a bus for every part: one that has its name, or else the next default one that nothing uses. */
async function chooseBuses(client: PTSLClient, groups: Planned[], reserved: string[]): Promise<{ buses: BoxedGroup['buses'][]; problems: string[] }> {
  const search = await findBuses(client, []);
  const inUse = await sourceNames(client, 'EMSType_Bus');
  const usable = search.found.filter((b) => b.format === 'SFormat_Stereo' && !inUse.includes(b.name) && !reserved.includes(b.name)).map((b) => b.name);
  const wanted = groups.flatMap((g) => [g.folder, g.sum, ...(g.parallel ? [g.parallel] : [])]);
  const spare = usable.filter((n) => /^Bus \d+-\d+$/.test(n)).sort((a, b) => parseInt(a.slice(4), 10) - parseInt(b.slice(4), 10));
  const needed = wanted.filter((n) => !usable.includes(n)).length;
  if (spare.length < needed) {
    throw new Error([
      `${needed} free stereo buses are needed, and ${spare.length} were found. Add stereo buses in Setup > I/O > Bus > New Path, then run this again. Nothing was changed.`,
      ...(search.stopped ? [search.stopped] : []), ...search.problems,
    ].join(' '));
  }
  const pick = (name: string) => (usable.includes(name) ? name : spare.shift()!);
  return {
    buses: groups.map((g) => ({ folder: pick(g.folder), sum: pick(g.sum), ...(g.parallel ? { parallel: pick(g.parallel) } : {}) })),
    problems: search.problems,
  };
}

/** The manual steps of a group. `done` leaves out those that were seen to be finished. */
function checklist(g: BoxedGroup, done: { moved?: boolean; named?: string[] } = {}): string[] {
  const { folder, sum, parallel, buses } = g;
  /** What the bus is called at the moment. */
  const bus = (old: string, wanted: string) => (done.named?.includes(wanted) ? `bus "${wanted}"` : old);
  const parallelBus = parallel && bus(buses.parallel!, parallel.name);
  const rename = [[buses.folder, folder.name], [buses.sum, sum.name], ...(parallel ? [[buses.parallel!, parallel.name]] : [])]
    .filter(([from, to]) => from !== to && !done.named?.includes(to));
  const steps = [
    ...(done.moved ? [] : [`Drag ${quoted(g.tracks.map((t) => t.name))} into "${folder.name}", below "${(parallel ?? sum).name}". If Pro Tools offers to route them to the folder, decline: they go to "${sum.name}".`]),
    `Set the inputs: "${folder.name}" → ${bus(buses.folder, folder.name)}; "${sum.name}" → ${bus(buses.sum, sum.name)}${parallel ? `; "${parallel.name}" → ${parallelBus}` : ''}.`,
    ...(parallel ? [`On "${sum.name}", add a send to ${parallelBus} and turn it up (0 dB for a full parallel feed; a new send can start at -∞).`] : []),
    ...(rename.length ? [`Rename the buses in Setup > I/O > Bus, by double-clicking each name: ${rename.map(([from, to]) => `${from} → ${to}`).join('; ')}.`] : []),
    `Colour the buses there too, if wanted: click to the left of each name${g.color ? ` and choose ${g.color}, like the tracks` : ''}.`,
  ];
  return steps.map((s, i) => `${i + 1}. ${s}`);
}

async function setUp(client: PTSLClient, args: any): Promise<ToolResult> {
  const groups = await plan(client, args);
  if (args.dry_run ?? true) {
    return success([
      '**Plan** (nothing has been changed)', '',
      ...groups.flatMap((g) => [
        `- "${g.folder}" (routing folder${g.color ? `, ${g.color}` : ''})`,
        `  - "${g.sum}" (aux) → "${g.folder}"`,
        ...(g.parallel ? [`  - "${g.parallel}" (aux), fed by a send on "${g.sum}" → "${g.folder}"`] : []),
        ...g.tracks.map((t) => `  - "${t.name}" → "${g.sum}"`),
      ]),
      '', `Uses ${groups.reduce((n, g) => n + parts(g), 0)} stereo buses: any that have these names, otherwise the next free default ones.`,
      'Left to the user, because PTSL cannot do it: moving the tracks into the folder, inputs, sends, and renaming and colouring buses. The groups are silent until the inputs are set.',
      '', 'Run again with dry_run: false to set it up.',
    ].join('\n'));
  }

  requirePermissions(client, 'setting up boxed groups', [PermissionGroup.TRACK_STRUCTURE, ...(groups.some((g) => g.color) ? [PermissionGroup.TRACK_STATE] : [])]);
  const session = await requireSession(client);
  const reserved = (loadGroups()[sessionKey(session.path)] ?? []).flatMap((g) => Object.values(g.buses));
  const { buses, problems } = await chooseBuses(client, groups, reserved);
  const label = automaticLabel('boxed-groups');
  const notes = missingOutputs(await takeSnapshot(client, label, true));
  const createdIds: string[] = [];
  const finished: BoxedGroup[] = [];

  try {
    for (const [i, g] of groups.entries()) {
      const outputs = await Promise.all(g.tracks.map((t) => trackOutput(client, t.id)));
      const folder = await createTrackIn(client, createdIds, g.folder, 'TType_RoutingFolder', 'TFormat_Stereo', '', g.tracks[0].name);
      const sum = await createTrackIn(client, createdIds, g.sum, 'TType_Aux', 'TFormat_Stereo', folder.name);
      const parallel = g.parallel ? await createTrackIn(client, createdIds, g.parallel, 'TType_Aux', 'TFormat_Stereo', folder.name) : undefined;
      for (const [made, asked] of [[folder.name, g.folder], [sum.name, g.sum], [parallel?.name, g.parallel]]) {
        if (made !== asked) problems.push(`"${asked}" was named "${made}", because the name is held elsewhere.`);
      }
      // Kept before anything is routed, so the buses count as taken even if a later step fails.
      const group: BoxedGroup = {
        name: g.name, folder: { id: folder.id, name: folder.name }, sum: { id: sum.id, name: sum.name },
        ...(parallel ? { parallel: { id: parallel.id, name: parallel.name } } : {}),
        tracks: g.tracks.map((t) => ({ id: t.id, name: t.name })), buses: buses[i], color: g.color,
      };
      saveGroup(session.path, group);

      // The folder takes over where the tracks went.
      if (outputs.every((o) => o.length && String(o) === String(outputs[0]))) await assignOutput(client, [folder.name], { signalpath_ids: outputs[0] });
      else notes.push(`The tracks of "${g.name}" had different outputs, so "${folder.name}" has Pro Tools' default output: check it.`);
      await assignOutput(client, [sum.name, ...(parallel ? [parallel.name] : [])], { bus_name: buses[i].folder });
      await assignOutput(client, g.tracks.map((t) => t.name), { bus_name: buses[i].sum });
      if (g.color) {
        for (const name of [folder.name, sum.name, ...(parallel ? [parallel.name] : []), ...g.tracks.map((t) => t.name)]) {
          problems.push(...(await applySettings(client, name, { color: g.color })));
        }
      }
      finished.push(group);
    }
    // Ready to be dragged.
    await sendStep(client, 'SelectTracksByName', CommandId.SelectTracksByName, { track_names: finished[0].tracks.map((t) => t.name), selection_mode: 'SMode_Replace' });
  } catch (error) {
    problems.push(`Stopped: ${errorText(error)}`);
  }

  return {
    ...success([
      `Set up ${finished.length} of ${groups.length} groups. **Their tracks are silent until the steps below are done.**`,
      ...finished.flatMap((g, i) => ['', `**${g.name}**${i === 0 ? ' (its tracks are selected, ready to drag)' : ''}`, ...checklist(g)]),
      '', 'Then run check_boxed_groups.',
      ...notes.map((n) => `Note: ${n}`),
      ...(problems.length ? ['', 'Problems:', ...problems.map((p) => `- ${p}`)] : []),
      '', `To undo: restore_tracks with label "${label}", then delete_tracks with track_ids: ${JSON.stringify(createdIds)}`,
    ].join('\n')),
    ...(problems.length ? { isError: true } : {}),
  };
}

async function check(client: PTSLClient, args: any): Promise<ToolResult> {
  const session = await requireSession(client);
  const groups = (loadGroups()[sessionKey(session.path)] ?? []).filter((g) => !args.name || g.name === args.name);
  if (!groups.length) return failure(args.name ? `No group "${args.name}" was set up in this session.` : 'No boxed groups were set up in this session.');
  const all = await listTracks(client);
  const inUse = await sourceNames(client, 'EMSType_Bus');
  const lines: string[] = [];
  for (const saved of groups) {
    const missing: string[] = [];
    // By id first: tracks get renamed.
    const now = (ref: TrackRef) => {
      const track = all.find((t) => t.id === ref.id) ?? all.find((t) => t.name === ref.name);
      if (!track) missing.push(ref.name);
      return track ?? null;
    };
    const [folder, sum, parallel] = [now(saved.folder), now(saved.sum), saved.parallel ? now(saved.parallel) : undefined];
    const tracks = saved.tracks.map(now).filter(Boolean);
    lines.push('', `**${saved.name}**`);
    if (missing.length) lines.push(`Not in the session: ${quoted(missing)}.`);
    if (!folder || !sum || parallel === null) {
      lines.push('Without its folder or an aux, the rest was not checked.');
      continue;
    }
    const outside = [sum, ...(parallel ? [parallel] : []), ...tracks].filter((t) => t.parent_folder_id !== folder.id);
    const output = async (t: any) => String(await trackOutput(client, t.id));
    const toFolder = await output(sum);
    const strays: string[] = [];
    if (parallel && (await output(parallel)) !== toFolder) strays.push(parallel.name);
    const sources = await Promise.all(tracks.map(output));
    const usual = [...sources].sort((a, b) => sources.filter((s) => s === b).length - sources.filter((s) => s === a).length)[0];
    tracks.forEach((t, i) => { if (sources[i] !== usual) strays.push(t.name); });

    lines.push(outside.length ? `- Not in "${folder.name}" yet: ${quoted(outside.map((t) => t.name))}` : `- All tracks are in "${folder.name}".`);
    lines.push(!toFolder || usual === toFolder ? `- "${sum.name}" and the tracks do not go to separate buses, so something has been routed differently.`
      : strays.length ? `- Routed differently from the rest: ${quoted(strays)}` : '- The outputs agree with each other.');
    const named = [folder.name, sum.name, ...(parallel ? [parallel.name] : [])].filter((n) => inUse.includes(n));
    // No track goes to the parallel's bus, so only a send or an input can have brought it into use.
    if (parallel && [parallel.name, saved.buses.parallel!].some((n) => inUse.includes(n))) {
      lines.push(`- The bus for "${parallel.name}" is in use by a send or an input. PTSL does not show which, or the send's level.`);
    }
    const ref = (t: any): TrackRef => ({ id: t.id, name: t.name });
    lines.push('Left to do, or to confirm by eye, as PTSL does not show inputs, sends or bus colours:', ...checklist({
      ...saved, folder: ref(folder), sum: ref(sum), ...(parallel ? { parallel: ref(parallel) } : {}), tracks: outside.length ? outside.map(ref) : tracks.map(ref),
    }, { moved: !outside.length, named }));
  }
  return success(lines.slice(1).join('\n'));
}

export async function handleBoxedGroupTool(toolName: string, args: any, client: PTSLClient): Promise<ToolResult> {
  try {
    return toolName === 'check_boxed_groups' ? await check(client, args) : await setUp(client, args);
  } catch (error) {
    return failure(errorText(error));
  }
}
