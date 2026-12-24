import { prepareBuses } from '../buses.js';
import { PTSLClient } from '../grpc/client.js';
import { PermissionGroup } from '../grpc/commands.js';
import { loadRules, matchRule } from '../rules.js';
import { automaticLabel, missingOutputs, renameTracks, takeSnapshot } from '../snapshots.js';
import { TRACK_SETTINGS_SCHEMA, TrackSettings, applySettings, checkSettings, describeSettings } from '../trackSettings.js';
import { ToolResult, errorText, failure, listTracks, requirePermissions, success, tracksNamed } from './support.js';

export const organizeTools = [
  {
    name: 'organize_tracks',
    description:
      'Rename, colour, resize and route several existing tracks in one call. dry_run is true by default and returns the plan. ' +
      'A snapshot is saved first, so restore_tracks can put it back. PTSL cannot move an existing track into a folder. ' +
      'Requires `track_structure` for names and outputs.',
    inputSchema: {
      type: 'object',
      properties: {
        tracks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              track: { type: 'string', description: 'Track name' },
              new_name: { type: 'string', description: 'New name' },
              ...TRACK_SETTINGS_SCHEMA,
            },
            required: ['track'],
          },
        },
        use_rules: { type: 'boolean', description: 'Fill in colour, height and output from ~/.protools-mcp/rules.json by instrument name (default false)' },
        rules_path: { type: 'string', description: 'Rules file to use instead' },
        dry_run: { type: 'boolean', description: 'Return the plan only (default true)' },
      },
      required: ['tracks'],
    },
  },
  {
    name: 'clean_up_names',
    description:
      'Remove duplicate, playlist, copy and file endings from track names (".dup1", ".01", " copy", ".wav") and number tracks left with the same name, in session order. ' +
      'dry_run is true by default and returns old → new. A snapshot is saved first; undo with restore_tracks and fields ["name"]. Requires `track_structure`.',
    inputSchema: {
      type: 'object',
      properties: {
        track_names: { type: 'array', items: { type: 'string' }, description: 'Tracks to clean (default: all)' },
        dry_run: { type: 'boolean', description: 'Return the plan only (default true)' },
      },
    },
  },
];

const ENDINGS = [
  /\.(wav|aiff?|mp3|m4a|aac)$/i,
  /\.dup\d+$/i,
  /\.\d{2}$/,
  /[ _-]+copy([ _-]*\d+)?$/i,
];

export function cleanName(name: string): string {
  let clean = name.trim();
  for (let before = ''; before !== clean;) {
    before = clean;
    for (const ending of ENDINGS) {
      const shorter = clean.replace(ending, '').trim();
      if (shorter) clean = shorter;
    }
  }
  return clean;
}

/** Old and new names for the chosen tracks, in session order, avoiding every name the other tracks hold. */
export function planCleanNames(chosen: string[], others: string[]): { from: string; to: string }[] {
  const taken = new Set(others.map((n) => n.toLowerCase()));
  const groups = new Map<string, string[]>();
  for (const name of chosen) {
    const key = cleanName(name).toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), name]);
  }
  // Names that stay as they are are taken too.
  const renames: { from: string; to: string }[] = [];
  const numbered: string[][] = [];
  for (const [key, members] of groups) {
    if (members.length === 1 && !taken.has(key)) {
      taken.add(key);
      renames.push({ from: members[0], to: cleanName(members[0]) });
    } else {
      numbered.push(members);
    }
  }
  for (const members of numbered) {
    let n = 0;
    for (const from of members) {
      const base = cleanName(from);
      do n++; while (taken.has(`${base} ${n}`.toLowerCase()));
      taken.add(`${base} ${n}`.toLowerCase());
      renames.push({ from, to: `${base} ${n}` });
    }
  }
  return renames.filter((r) => r.from !== r.to);
}

async function cleanUpNames(client: PTSLClient, args: any): Promise<ToolResult> {
  const tracks = await listTracks(client);
  const wanted = args.track_names?.length ? new Set(tracksNamed(tracks, args.track_names).map((t) => t.name)) : null;
  const chosen = tracks.filter((t) => !wanted || wanted.has(t.name)).map((t) => t.name);
  const renames = planCleanNames(chosen, tracks.filter((t) => wanted && !wanted.has(t.name)).map((t) => t.name));
  if (renames.length === 0) return success('Every name is already clean.');
  if (args.dry_run ?? true) {
    return success(`**Plan** (nothing has been changed)\n\n${renames.map((r) => `- ${r.from} → ${r.to}`).join('\n')}\n\nRun again with dry_run: false to rename.`);
  }
  requirePermissions(client, 'renaming tracks', [PermissionGroup.TRACK_STRUCTURE]);
  const label = automaticLabel('clean-up-names');
  await takeSnapshot(client, label, false);
  const { changes, problems } = await renameTracks(client, renames);
  return {
    ...success([
      `Renamed ${changes.length} of ${renames.length} tracks:`, ...changes.map((c) => `- ${c}`),
      ...(problems.length ? ['', 'Problems:', ...problems.map((p) => `- ${p}`)] : []),
      '', `To undo: restore_tracks with label "${label}" and fields ["name"].`,
    ].join('\n')),
    ...(problems.length ? { isError: true } : {}),
  };
}

async function organizeTracks(client: PTSLClient, args: any): Promise<ToolResult> {
  if (!args.tracks?.length) return failure('Provide tracks.');
  const all = await listTracks(client);
  const rules = args.use_rules ? loadRules(args.rules_path) : [];
  const chosen = tracksNamed(all, args.tracks.map((t: any) => t.track));
  if (chosen.length !== args.tracks.length) return failure('A track is listed twice.');

  const notes: string[] = [];
  const items = args.tracks.map((own: any, i: number) => {
    const rule = args.use_rules ? matchRule(own.new_name ?? own.track, rules) : null;
    if (rule?.folder && chosen[i].parent_folder_name !== rule.folder) {
      notes.push(`"${own.track}" belongs in "${rule.folder}" by its rule, but PTSL cannot move it there.`);
    }
    const ownOutput = own.output_bus || own.like_track;
    const settings: TrackSettings = {
      color: own.color ?? rule?.color, height: own.height ?? rule?.height,
      output_bus: ownOutput ? own.output_bus : rule?.output_bus, like_track: own.like_track,
    };
    checkSettings(client, own.track, settings);
    return { track: own.track as string, newName: (own.new_name || own.track) as string, settings };
  });
  const finalNames = all.map((t) => items.find((i: any) => i.track === t.name)?.newName ?? t.name);
  const clash = finalNames.find((n, i) => finalNames.indexOf(n) !== i);
  if (clash) return failure(`Two tracks would be named "${clash}".`);

  if (args.dry_run ?? true) {
    return success([
      '**Plan** (nothing has been changed)', '',
      ...items.map((i: any) => `- ${i.track}${i.newName !== i.track ? ` → ${i.newName}` : ''}: ${describeSettings(i.settings) || 'no other change'}`),
      ...notes.map((n) => `Note: ${n}`), '', 'Run again with dry_run: false to apply.',
    ].join('\n'));
  }

  const structural = items.some((i: any) => i.newName !== i.track || i.settings.output_bus || i.settings.like_track);
  if (structural) requirePermissions(client, 'renaming or routing tracks', [PermissionGroup.TRACK_STRUCTURE]);
  const label = automaticLabel('organize');
  notes.push(...missingOutputs(await takeSnapshot(client, label, true)));
  const problems: string[] = [];
  const buses = [...new Set<string>(items.map((i: any) => i.settings.output_bus).filter(Boolean))];
  const lookup = await prepareBuses(client, buses);
  problems.push(...lookup.problems);
  for (const [bus, reason] of lookup.missing) problems.push(`Tracks meant for bus "${bus}" keep their output: ${reason}`);
  // Settings go first, while the names given are still the tracks' names.
  for (const item of items) problems.push(...(await applySettings(client, item.track, lookup.missing.has(item.settings.output_bus) ? { ...item.settings, output_bus: undefined } : item.settings)));
  const renamed = await renameTracks(client, items.map((i: any) => ({ from: i.track, to: i.newName })));
  problems.push(...renamed.problems);
  return {
    ...success([
      `Organized ${items.length} tracks.`, ...renamed.changes.map((c) => `- ${c}`), ...notes.map((n) => `Note: ${n}`),
      ...(problems.length ? ['', 'Problems:', ...problems.map((p) => `- ${p}`)] : []),
      '', `To undo: restore_tracks with label "${label}"; add fields to include "name".`,
    ].join('\n')),
    ...(problems.length ? { isError: true } : {}),
  };
}

export async function handleOrganizeTool(toolName: string, args: any, client: PTSLClient): Promise<ToolResult> {
  try {
    return toolName === 'clean_up_names' ? await cleanUpNames(client, args) : await organizeTracks(client, args);
  } catch (error) {
    return failure(errorText(error));
  }
}
