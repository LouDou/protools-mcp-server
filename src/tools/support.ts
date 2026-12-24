import * as fs from 'fs';
import * as path from 'path';
import { PTSLClient } from '../grpc/client.js';
import { CommandId, PermissionGroup } from '../grpc/commands.js';

/**
 * Helpers shared by the tools that run several PTSL commands as one operation.
 */

export type ToolResult = { content: { type: string; text: string }[]; isError?: boolean };

export const success = (text: string): ToolResult => ({ content: [{ type: 'text', text }] });
export const failure = (text: string): ToolResult => ({ content: [{ type: 'text', text }], isError: true });

export const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Send a request and throw if Pro Tools reports failure, labelled with the step. */
export async function sendStep(client: PTSLClient, step: string, commandId: number, body: any = {}): Promise<any> {
  const response = await client.sendRequest(commandId, body);
  if (response.header?.status === 'Failed') {
    let messages = 'Unknown error';
    try {
      const errorData = JSON.parse(response.response_error_json || '{}');
      messages = errorData.errors?.map((e: any) => e.command_error_message).join(', ') || messages;
    } catch {
      /* keep default */
    }
    throw new Error(`${step} failed: ${messages}`);
  }
  return response;
}

/** Throw, before anything is changed, if a permission group the operation needs is not allowed. */
export function requirePermissions(client: PTSLClient, operation: string, groups: PermissionGroup[]): void {
  const missing = [...new Set(groups)].filter((g) => !client.isPermissionGroupAllowed(g));
  if (missing.length > 0) {
    throw new Error(
      `Permission denied: ${operation} requires the ${missing.map((g) => `'${g}'`).join(' and ')} permission group` +
      `${missing.length > 1 ? 's' : ''}. Add ${missing.join(',')} to ALLOW_WRITES to enable it.`
    );
  }
}

export async function listTracks(client: PTSLClient): Promise<any[]> {
  const response = await sendStep(client, 'GetTrackList', CommandId.GetTrackList);
  return response.response_body?.track_list || [];
}

/** Resolve names to tracks, throwing on a name that is missing or shared. */
export function tracksNamed(tracks: any[], names: string[]): any[] {
  return [...new Set(names)].map((name) => {
    const matches = tracks.filter((t) => t.name === name);
    if (matches.length === 0) throw new Error(`No track named "${name}" exists.`);
    if (matches.length > 1) throw new Error(`${matches.length} tracks are named "${name}"; rename one first.`);
    return matches[0];
  });
}

/** Folder track types, in both the current and the pre-2025.06 spelling. */
export function isFolderTrack(track: any): boolean {
  return /^(TType|TT)_(Basic|Routing)Folder$/.test(String(track?.type ?? ''));
}

export interface OpenSession {
  name: string;
  path: string;
}

/** The open session, or null when none is open (Pro Tools then fails the query). */
export async function openSession(client: PTSLClient): Promise<OpenSession | null> {
  const nameResponse = await client.sendRequest(CommandId.GetSessionName);
  const name = nameResponse.response_body?.session_name;
  if (nameResponse.header?.status === 'Failed' || !name) return null;
  const pathResponse = await sendStep(client, 'GetSessionPath', CommandId.GetSessionPath);
  return { name, path: pathResponse.response_body?.session_path?.path || '' };
}

export async function requireSession(client: PTSLClient): Promise<OpenSession> {
  const session = await openSession(client);
  if (!session) throw new Error('No session is open in Pro Tools.');
  return session;
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Open a session file and wait until Pro Tools says it is the open one. */
export async function openSessionAt(client: PTSLClient, sessionPath: string): Promise<void> {
  // An empty behavior_options suppresses the dialogs that would block an unattended run.
  await sendStep(client, 'OpenSession', CommandId.OpenSession, { session_path: sessionPath, behavior_options: {} });
  if (!(await waitForSession(client, (s) => samePath(s.path, sessionPath)))) throw new Error(`${sessionPath} did not open`);
}

/** Wait up to half a minute for the open session to be the one wanted; null if it never is. */
export async function waitForSession(
  client: PTSLClient, wanted: (session: OpenSession) => boolean, attempts = 60
): Promise<OpenSession | null> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const opening = client.getOpening();
    // Queries can fail while a session is loading.
    const session = await openSession(client).catch(() => null);
    if (session && wanted(session) && client.confirmSession(session.name, opening)) return session;
    await sleep(500);
  }
  return null;
}

export async function closeWithoutSaving(client: PTSLClient): Promise<void> {
  await sendStep(client, 'CloseSession', CommandId.CloseSession, { save_on_close: false });
}

/** The path with links and Windows short names resolved, where it exists. */
export function realPath(file: string): string {
  try {
    return fs.realpathSync.native(file);
  } catch {
    return file;
  }
}

/** Whether a path is a folder or something inside it. */
export function isInside(child: string, parent: string): boolean {
  const relative = path.relative(realPath(parent), realPath(child));
  return !relative.startsWith('..') && !path.isAbsolute(relative);
}

/** Compare paths the way Windows and macOS do: either separator, any case. */
export function samePath(a: string, b: string): boolean {
  const key = (p: string) => p.replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase();
  return key(a) === key(b);
}

export async function sessionSampleRate(client: PTSLClient): Promise<number> {
  const response = await sendStep(client, 'GetSessionSampleRate', CommandId.GetSessionSampleRate);
  const rate = Number(String(response.response_body?.sample_rate ?? '').match(/(\d{4,})/)?.[1]);
  if (!rate) throw new Error('Pro Tools did not report the session sample rate.');
  return rate;
}

function timeTypeOf(value: string): string {
  if (/^\d+$/.test(value)) return 'TLType_Samples';
  if (value.includes('|')) return 'TLType_BarsBeats';
  if (/^\d+:\d+:\d+[:;.]\d+/.test(value)) return 'TLType_TimeCode';
  if (/^\d+:\d+(\.\d+)?$/.test(value)) return 'TLType_MinSecs';
  throw new Error(`"${value}" is not a time: use samples (48000), timecode (00:00:10:00), minutes (1:30.000) or bars|beats (5|1|000).`);
}

/** Convert a position in samples, timecode, min:secs or bars|beats to samples. */
export async function toSamples(client: PTSLClient, value: string | number): Promise<number> {
  const text = String(value).trim();
  const timeType = timeTypeOf(text);
  if (timeType === 'TLType_Samples') return Number(text);
  const response = await sendStep(client, `Converting "${text}" to samples`, CommandId.GetTimeAsType, {
    location: { location: text, time_type: timeType },
    time_type: 'TLType_Samples',
  });
  const samples = Number(response.response_body?.converted_location?.location);
  if (!Number.isFinite(samples)) throw new Error(`Pro Tools could not convert "${text}" to samples.`);
  return samples;
}

export async function selectSamples(client: PTSLClient, start: number, end: number): Promise<void> {
  await sendStep(client, 'SetTimelineSelection', CommandId.SetTimelineSelection, {
    in_time: String(start),
    out_time: String(end),
    location_type: 'TLType_Samples',
  });
}

export async function selectedSamples(client: PTSLClient): Promise<{ start: number; end: number }> {
  const response = await sendStep(client, 'GetTimelineSelection', CommandId.GetTimelineSelection, {
    location_type: 'TLType_Samples',
  });
  return { start: Number(response.response_body?.in_time), end: Number(response.response_body?.out_time) };
}

export function formatSeconds(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${(seconds - minutes * 60).toFixed(3).padStart(6, '0')}`;
}

/** Create one track, inside a folder or before another track if given, and confirm where it landed. Its id goes into createdIds even if that fails. */
export async function createTrackIn(
  client: PTSLClient, createdIds: string[], name: string, type: string, format: string, folder: string, before = ''
): Promise<{ id: string; name: string; parent: string }> {
  const response = await sendStep(client, `Creating track "${name}"`, CommandId.CreateNewTracks, {
    number_of_tracks: 1, track_name: name, track_type: type, track_format: format, track_timebase: 'TTimebase_Samples',
    ...(folder ? { insertion_point_position: 'TIPoint_Last', insertion_point_track_name: folder } : {}),
    ...(before ? { insertion_point_position: 'TIPoint_Before', insertion_point_track_name: before } : {}),
  });
  const id: string = response.response_body?.created_track_ids?.[0];
  const created = (await listTracks(client)).find((t) => (id ? t.id === id : t.name === (response.response_body?.created_track_names?.[0] ?? name)));
  if (!created) throw new Error(`track "${name}" is not in the session after creating it`);
  createdIds.push(created.id);
  if (folder && created.parent_folder_name !== folder) throw new Error(`track "${created.name}" was created, but not inside "${folder}"`);
  return { id: created.id, name: created.name, parent: created.parent_folder_name || '' };
}
