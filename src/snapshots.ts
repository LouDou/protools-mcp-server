import * as fs from 'fs';
import * as path from 'path';
import { getConfigDir } from './config.js';
import { PTSLClient } from './grpc/client.js';
import { CommandId, PermissionGroup } from './grpc/commands.js';
import { errorText, listTracks, requireSession, samePath, sendStep } from './tools/support.js';

/**
 * Saved track state: what Pro Tools' own undo does not cover.
 */

export const SNAPSHOT_FIELDS = ['mute', 'solo', 'solo_safe', 'height', 'color', 'output', 'name'] as const;
export type SnapshotField = (typeof SNAPSHOT_FIELDS)[number];

export interface TrackState {
  id: string;
  name: string;
  mute: boolean;
  solo: boolean;
  solo_safe: boolean;
  height: string;
  color: string;
  /** Main output signal path ids; absent when Pro Tools would not give them. */
  output?: string[];
  /** Why the output of a track that has one could not be read. */
  output_error?: string;
}

export interface Snapshot {
  label: string;
  created: string;
  session_name: string;
  session_path: string;
  /** The opening of the session in which the output ids hold; see PTSLClient.getOpening. */
  opening?: string;
  tracks: TrackState[];
}

const snapshotDir = () => path.join(getConfigDir(), 'snapshots');

function snapshotFile(label: string): string {
  if (!/^[\w][\w .-]{0,80}$/.test(label)) {
    throw new Error(`"${label}" is not a usable label: use letters, digits, spaces, "-", "_" and ".".`);
  }
  return path.join(snapshotDir(), `${label}.json`);
}

export function trackState(track: any): TrackState {
  const attributes = track.track_attributes ?? {};
  return {
    id: track.id ?? '',
    name: track.name,
    mute: !!attributes.is_muted,
    solo: !!attributes.is_soloed,
    solo_safe: !!attributes.is_soloed_safe,
    height: track.height ?? '',
    color: track.color ?? '',
  };
}

/** One request per track: the response is a flat list, not grouped by track. */
export async function trackOutput(client: PTSLClient, trackId: string): Promise<string[]> {
  const response = await sendStep(client, 'GetTrackMainOutputAssignments', CommandId.GetTrackMainOutputAssignments, {
    track_ids: [trackId],
  });
  return response.response_body?.signalpath_ids ?? [];
}

export async function takeSnapshot(client: PTSLClient, label: string, withOutputs: boolean): Promise<Snapshot> {
  const file = snapshotFile(label);
  const opening = client.getOpening();
  const session = await requireSession(client);
  const tracks: TrackState[] = [];
  for (const track of await listTracks(client)) {
    const state = trackState(track);
    if (withOutputs && state.id) {
      try {
        state.output = await trackOutput(client, state.id);
      } catch (error) {
        // Other track types (MIDI, VCA, video) have no main output, and are refused.
        if (/_(Audio|Aux|Instrument|RoutingFolder)$/.test(String(track.type))) state.output_error = errorText(error);
      }
    }
    tracks.push(state);
  }
  if (client.getOpening() !== opening) {
    throw new Error('The session or its connection was closed while the snapshot was being taken, so none was saved. Check that the right session is open and try again.');
  }
  const snapshot: Snapshot = {
    label, created: new Date().toISOString(), session_name: session.name, session_path: session.path, opening, tracks,
  };
  fs.mkdirSync(snapshotDir(), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(snapshot, null, 2));
  return snapshot;
}

export function loadSnapshot(label: string): Snapshot {
  const file = snapshotFile(label);
  if (!fs.existsSync(file)) throw new Error(`No snapshot is labelled "${label}".`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function deleteSnapshot(label: string): void {
  fs.rmSync(snapshotFile(label), { force: true });
}

export function listSnapshots(): Snapshot[] {
  if (!fs.existsSync(snapshotDir())) return [];
  return fs.readdirSync(snapshotDir())
    .filter((f) => f.endsWith('.json'))
    .flatMap((f) => {
      try {
        return [JSON.parse(fs.readFileSync(path.join(snapshotDir(), f), 'utf8')) as Snapshot];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.created.localeCompare(a.created));
}

let lastLabelTime = 0;

/** A label for a snapshot a tool takes itself, before it changes anything. Never the same twice. */
export function automaticLabel(operation: string): string {
  lastLabelTime = Math.max(Date.now(), lastLabelTime + 1);
  return `before-${operation}-${new Date(lastLabelTime).toISOString().slice(0, 23).replace(/[:T.]/g, '-')}`;
}

/** What to tell the user about outputs a snapshot does not hold. */
export function missingOutputs(snapshot: Snapshot): string[] {
  return snapshot.tracks.filter((t) => t.output_error)
    .map((t) => `The output of "${t.name}" could not be read, so restore_tracks cannot put it back (${t.output_error}).`);
}

const STATE_COMMANDS = {
  mute: CommandId.SetTrackMuteState,
  solo: CommandId.SetTrackSoloState,
  solo_safe: CommandId.SetTrackSoloSafeState,
} as const;
export type SwitchField = keyof typeof STATE_COMMANDS;

/** Set a mute, solo or solo-safe switch on several tracks. */
export async function setSwitch(client: PTSLClient, field: SwitchField, tracks: { name: string }[], enabled: boolean): Promise<void> {
  if (tracks.length === 0) return;
  await sendStep(client, `Setting ${field.replace('_', ' ')}`, STATE_COMMANDS[field], {
    track_names: tracks.map((t) => t.name),
    enabled,
  });
}

/**
 * Put switches back to a saved state. Folders, VCAs and groups pass a change on
 * to other tracks, so the state is read back and corrected until it matches.
 * Returns the names of tracks that would not go back.
 */
export async function restoreSwitches(client: PTSLClient, saved: TrackState[], fields: SwitchField[]): Promise<string[]> {
  const byId = new Map(saved.map((s) => [s.id || s.name, s]));
  for (let attempt = 0; ; attempt++) {
    const wrong = new Set<string>();
    const tracks = (await listTracks(client)).map(trackState);
    for (const field of fields) {
      for (const enabled of [false, true]) {
        const changed = tracks.filter((t) => {
          const before = byId.get(t.id || t.name);
          return before && before[field] === enabled && t[field] !== enabled;
        });
        changed.forEach((t) => wrong.add(`${t.name} (${field.replace('_', ' ')})`));
        if (attempt < 3) await setSwitch(client, field, changed, enabled);
      }
    }
    if (wrong.size === 0 || attempt >= 3) return [...wrong];
  }
}

export interface RestoreReport {
  changes: string[];
  problems: string[];
}

export async function restoreSnapshot(
  client: PTSLClient, snapshot: Snapshot, fields: SnapshotField[], colorIndexOf: (hex: string) => Promise<number | null>, dryRun: boolean
): Promise<RestoreReport> {
  const session = await requireSession(client);
  if (!samePath(session.path, snapshot.session_path)) {
    throw new Error(`Snapshot "${snapshot.label}" belongs to ${snapshot.session_path}, but ${session.path} is open.`);
  }
  if (!dryRun) {
    const missing: PermissionGroup[] = [];
    if (fields.includes('solo_safe')) missing.push(PermissionGroup.TRACK_STATE);
    if (fields.includes('output') || fields.includes('name')) missing.push(PermissionGroup.TRACK_STRUCTURE);
    const denied = missing.filter((g) => !client.isPermissionGroupAllowed(g));
    if (denied.length) throw new Error(`Permission denied: restoring ${fields.join(', ')} requires ${denied.join(', ')} in ALLOW_WRITES.`);
  }

  const current = (await listTracks(client)).map(trackState);
  const pairs: { now: TrackState; saved: TrackState }[] = [];
  const problems: string[] = [];
  const sameId = (saved: TrackState) => (saved.id ? current.find((t) => t.id === saved.id) : undefined);
  const matched = new Set(snapshot.tracks.map(sameId));
  for (const saved of snapshot.tracks) {
    // By name only where no saved track has that track's id: names move between tracks.
    const now = sameId(saved) ?? current.find((t) => t.name === saved.name && !matched.has(t));
    if (now) pairs.push({ now, saved });
    else problems.push(`"${saved.name}" is not in the session any more.`);
  }

  const changes: string[] = [];
  const attempt = async (description: string, action: () => Promise<unknown>) => {
    try {
      if (!dryRun) await action();
      changes.push(description);
    } catch (error) {
      problems.push(`${description}: ${errorText(error)}`);
    }
  };

  if (fields.includes('output') && snapshot.tracks.some((t) => t.output) && snapshot.opening !== client.getOpening()) {
    fields = fields.filter((f) => f !== 'output');
    problems.push(
      'Main outputs were left alone: Pro Tools gives them new ids each time a session is opened, and the session or its connection may have been closed since the snapshot. ' +
      'To put one back, use route_track_output with like_track.'
    );
  }

  for (const { now, saved } of pairs) {
    if (fields.includes('height') && saved.height && now.height !== saved.height) {
      await attempt(`${now.name}: height ${now.height} → ${saved.height}`, () =>
        sendStep(client, 'SetTrackHeight', CommandId.SetTrackHeight, { track_names: [now.name], height: saved.height }));
    }
    if (fields.includes('color') && saved.color && now.color !== saved.color) {
      await attempt(`${now.name}: colour ${now.color} → ${saved.color}`, async () => {
        const index = await colorIndexOf(saved.color);
        if (index === null) throw new Error('that colour is not in the palette');
        await sendStep(client, 'SetTrackColor', CommandId.SetTrackColor, { track_names: [now.name], color_index: index });
      });
    }
    if (fields.includes('output') && saved.output_error) problems.push(`${now.name}: its output is not in the snapshot (${saved.output_error})`);
    if (fields.includes('output') && saved.output && now.id) {
      let output: string[] | null = null;
      try {
        output = await trackOutput(client, now.id);
      } catch (error) {
        problems.push(`${now.name}: output could not be read (${errorText(error)})`);
      }
      if (output && JSON.stringify([...output].sort()) !== JSON.stringify([...saved.output].sort())) {
        await attempt(`${now.name}: main output`, () => (saved.output!.length
          ? sendStep(client, 'SetTrackMainOutputAssignments', CommandId.SetTrackMainOutputAssignments, { track_names: [now.name], signalpath_ids: saved.output })
          : sendStep(client, 'ClearTrackMainOutputAssignments', CommandId.ClearTrackMainOutputAssignments, { track_names: [now.name] })));
      }
    }
  }

  const switches = (['solo_safe', 'mute', 'solo'] as SwitchField[]).filter((f) => fields.includes(f));
  for (const { now, saved } of pairs) {
    for (const field of switches) {
      if (now[field] !== saved[field]) changes.push(`${now.name}: ${field.replace('_', ' ')} ${saved[field] ? 'on' : 'off'}`);
    }
  }
  if (!dryRun && switches.length) {
    const wanted = pairs.map(({ now, saved }) => ({ ...saved, id: now.id, name: now.name }));
    const stuck = await restoreSwitches(client, wanted, switches);
    if (stuck.length) problems.push(`Would not go back: ${stuck.join(', ')}`);
  }

  // Last, because everything above addresses tracks by their present names.
  if (fields.includes('name')) {
    const renames = pairs.filter(({ now, saved }) => now.name !== saved.name).map(({ now, saved }) => ({ from: now.name, to: saved.name }));
    if (dryRun) {
      changes.push(...renames.map((r) => `${r.from} → ${r.to}`));
    } else {
      const report = await renameTracks(client, renames);
      changes.push(...report.changes);
      problems.push(...report.problems);
    }
  }
  return { changes, problems };
}

/**
 * Rename several tracks. A track whose new name another one still holds waits
 * for it; a ring of tracks swapping names is broken with a temporary name.
 */
export async function renameTracks(client: PTSLClient, renames: { from: string; to: string }[]): Promise<RestoreReport> {
  const rename = async (from: string, to: string) => {
    await sendStep(client, `Renaming "${from}"`, CommandId.RenameTargetTrack, { current_name: from, new_name: to });
  };
  const before = await listTracks(client);
  const ids = new Map(renames.map((r) => [r, before.find((t) => t.name === r.from)?.id]));
  const held = new Set<string>(before.map((t) => t.name));
  const changes: string[] = [];
  const problems: string[] = [];
  let pending = renames.filter((r) => r.from !== r.to).map((r) => ({ ...r, original: r }));

  /** Give a track its own name back if it is waiting under a temporary one. */
  const undoTemporary = async (r: (typeof pending)[number]) => {
    if (r.from === r.original.from) return;
    try {
      await rename(r.from, r.original.from);
      held.delete(r.from);
      held.add(r.original.from);
    } catch {
      problems.push(`"${r.original.from}" is left named "${r.from}": neither its old name nor "${r.to}" could be used.`);
    }
  };

  /** Whether a track waits, through others, for its own present name. */
  const inRing = (start: (typeof pending)[number]) => {
    let at: (typeof pending)[number] | undefined = start;
    for (let i = 0; i < pending.length; i++) {
      at = pending.find((r) => r.from === at!.to);
      if (!at) return false;
      if (at === start) return true;
    }
    return false;
  };

  while (pending.length) {
    const next = pending.find((r) => !held.has(r.to));
    if (!next) {
      // Only a ring gains from a temporary name; a chain that ends at a name held elsewhere never moves.
      const blocked = pending.find(inRing);
      if (!blocked) {
        problems.push(...pending.map((r) => `"${r.original.from}" was not renamed: "${r.to}" is taken.`));
        for (const r of pending) await undoTemporary(r);
        break;
      }
      const temporary = `${blocked.from} (renaming)`;
      try {
        await rename(blocked.from, temporary);
        held.delete(blocked.from);
        held.add(temporary);
        blocked.from = temporary;
      } catch (error) {
        problems.push(errorText(error));
        pending = pending.filter((r) => r !== blocked);
      }
      continue;
    }
    try {
      await rename(next.from, next.to);
      held.delete(next.from);
      held.add(next.to);
    } catch (error) {
      problems.push(errorText(error));
      await undoTemporary(next);
    }
    pending = pending.filter((r) => r !== next);
  }

  const after = await listTracks(client);
  for (const r of renames) {
    if (r.from === r.to) continue;
    const id = ids.get(r);
    const applied = id ? after.find((t) => t.id === id)?.name : after.find((t) => t.name === r.to)?.name;
    if (applied === r.to) changes.push(`${r.from} → ${r.to}`);
    else if (applied && applied !== r.from && applied !== `${r.from} (renaming)`) {
      problems.push(`"${r.from}" is named "${applied}", not "${r.to}": the name may be held by another playlist.`);
    } else if (!problems.some((p) => p.includes(`"${r.from}"`))) {
      problems.push(`"${r.from}" was not renamed.`);
    }
  }
  return { changes, problems };
}
