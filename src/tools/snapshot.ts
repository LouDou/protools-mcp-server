import { PTSLClient } from '../grpc/client.js';
import { SNAPSHOT_FIELDS, SnapshotField, listSnapshots, loadSnapshot, missingOutputs, restoreSnapshot, takeSnapshot } from '../snapshots.js';
import { ToolResult, errorText, failure, success } from './support.js';
import { paletteIndex } from './tracks.js';

export const snapshotTools = [
  {
    name: 'snapshot_tracks',
    description:
      'Save the state of every track (name, mute, solo, solo safe, height, colour, main output) so restore_tracks can put it back. ' +
      'Pro Tools itself does not undo mutes, solos, outputs or track heights. Changes nothing in the session.',
    inputSchema: {
      type: 'object',
      properties: {
        label: { type: 'string', description: 'Name for the snapshot; an existing one with this name is replaced' },
        include_outputs: { type: 'boolean', description: 'Also save main outputs, at one request per track (default true)' },
      },
      required: ['label'],
    },
  },
  {
    name: 'restore_tracks',
    description:
      'Put tracks back to a saved snapshot, changing only what differs. Without a label, lists the snapshots. ' +
      'Restores everything but names unless `fields` says otherwise. Outputs can only be restored while the session has stayed open since the snapshot. solo_safe requires `track_state`; output and name require `track_structure`.',
    inputSchema: {
      type: 'object',
      properties: {
        label: { type: 'string', description: 'Snapshot to restore; omit to list them' },
        fields: { type: 'array', items: { type: 'string', enum: [...SNAPSHOT_FIELDS] }, description: 'What to restore (default: all but name)' },
        dry_run: { type: 'boolean', description: 'Only report what would change (default false)' },
      },
    },
  },
];

export async function handleSnapshotTool(toolName: string, args: any, client: PTSLClient): Promise<ToolResult> {
  try {
    if (toolName === 'snapshot_tracks') {
      const snapshot = await takeSnapshot(client, String(args.label ?? ''), args.include_outputs ?? true);
      return success(`Saved the state of ${snapshot.tracks.length} tracks in "${snapshot.session_name}" as "${snapshot.label}".${missingOutputs(snapshot).map((n) => `\n${n}`).join('')}`);
    }
    if (!args.label) {
      const snapshots = listSnapshots();
      return success(snapshots.length
        ? `**Snapshots**\n\n${snapshots.map((s) => `- ${s.label} — ${s.session_name}, ${s.tracks.length} tracks, ${s.created}`).join('\n')}`
        : 'There are no snapshots.');
    }
    const fields: SnapshotField[] = args.fields?.length ? args.fields : SNAPSHOT_FIELDS.filter((f) => f !== 'name');
    const unknown = fields.filter((f) => !SNAPSHOT_FIELDS.includes(f));
    if (unknown.length) return failure(`Unknown fields: ${unknown.join(', ')}. Use ${SNAPSHOT_FIELDS.join(', ')}.`);
    const { changes, problems } = await restoreSnapshot(
      client, loadSnapshot(args.label), fields, (hex) => paletteIndex(client, hex), !!args.dry_run
    );
    const lines = [
      changes.length ? `${args.dry_run ? 'Would restore' : 'Restored'}:` : 'Nothing differs from the snapshot.',
      ...changes.map((c) => `- ${c}`),
      ...(problems.length ? ['', 'Problems:', ...problems.map((p) => `- ${p}`)] : []),
    ];
    return { ...success(lines.join('\n')), ...(problems.length && !args.dry_run ? { isError: true } : {}) };
  } catch (error) {
    return failure(errorText(error));
  }
}
