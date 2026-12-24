import { PTSLClient } from '../grpc/client.js';
import { PermissionGroup } from '../grpc/commands.js';
import { loadRules, matchRule } from '../rules.js';
import { automaticLabel, renameTracks, takeSnapshot } from '../snapshots.js';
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
];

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
  await takeSnapshot(client, label, true);
  const problems: string[] = [];
  // Settings go first, while the names given are still the tracks' names.
  for (const item of items) problems.push(...(await applySettings(client, item.track, item.settings)));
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

export async function handleOrganizeTool(_toolName: string, args: any, client: PTSLClient): Promise<ToolResult> {
  try {
    return await organizeTracks(client, args);
  } catch (error) {
    return failure(errorText(error));
  }
}
