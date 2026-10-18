import * as fs from 'fs';
import { PTSLClient } from '../grpc/client.js';
import { CommandId } from '../grpc/commands.js';
import { answerProToolsDialogs } from '../grpc/dialogs.js';

/**
 * MIDI import.
 *
 * PTSL has no MIDI import type, but `Import` as `IType_Audio` with a .mid file
 * works: Pro Tools recognises the file, opens "MIDI Import Options" and blocks
 * the call until the dialog is answered. (As `IType_Session` it asserts.) This
 * tool sends the import while a watcher answers that dialog, then reads back
 * what arrived. Measured on Pro Tools 2026.4: a format 1 file arrives as one
 * stereo instrument track per MIDI track, named from the track-name events, with
 * the file's timing kept. The spot location in the request is ignored: the file
 * lands where the dialog's Location option says (the session start by default),
 * so placement is not a parameter.
 */

export const midiTools = [
  {
    name: 'import_midi',
    description:
      'Import a Standard MIDI File (.mid) onto new tracks, answering Pro Tools\' "MIDI Import Options" dialog by pressing Return at it (Windows only). ' +
      'A format 1 file arrives as one instrument track per MIDI track, named from the file\'s track names (an unnamed track becomes "MIDI"), timed from the session start; markers in the file arrive as bar|beat markers. ' +
      'Placement cannot be chosen: Pro Tools ignores the spot location for MIDI and follows the dialog\'s Location option. ' +
      'Return accepts whatever the dialog shows, and Pro Tools remembers what was last chosen there, so the reply reports what actually arrived: ' +
      'the new tracks with their types, the markers added, and where bar 2 now falls (at 120 bpm 4/4 it is 4 beats in, so a different position means a tempo map came in). ' +
      'Any other Pro Tools dialog is left alone and reported. Requires the `session` permission group.',
    inputSchema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Absolute path to the .mid/.midi file' },
        dialog_timeout_seconds: {
          type: 'number',
          description: 'How long to wait for the import to finish, answering the dialog (default 60)',
        },
      },
      required: ['file_path'],
    },
  },
];

export async function handleMidiTool(toolName: string, args: any, client: PTSLClient): Promise<any> {
  switch (toolName) {
    case 'import_midi':
      return await importMidi(client, args);
    default:
      throw new Error(`Unknown MIDI tool: ${toolName}`);
  }
}

function errorResult(text: string) {
  return { content: [{ type: 'text', text }], isError: true };
}

function failureMessage(response: any): string | undefined {
  if (response?.header?.status !== 'Failed') return undefined;
  try {
    const data = JSON.parse(response.response_error_json || '{}');
    return data.errors?.map((e: any) => e.command_error_message).join(', ') || 'Unknown error';
  } catch {
    return String(response.response_error_json || 'Unknown error');
  }
}

async function trackList(client: PTSLClient): Promise<any[]> {
  const response = await client.sendRequest(CommandId.GetTrackList);
  return response.response_body?.track_list || [];
}

async function markerCount(client: PTSLClient): Promise<number> {
  const response = await client.sendRequest(CommandId.GetMemoryLocations, {});
  return (response.response_body?.memory_locations || []).length;
}

/** Where bar 2 falls, in samples, or undefined if Pro Tools will not say. */
async function barTwo(client: PTSLClient): Promise<number | undefined> {
  try {
    const response = await client.sendRequest(CommandId.GetTimeAsType, {
      location: { location: '2|1|000', time_type: 'TLType_BarsBeats' },
      time_type: 'TLType_Samples',
    });
    const value = Number(response.response_body?.converted_location?.location);
    return Number.isFinite(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

async function sampleRate(client: PTSLClient): Promise<number | undefined> {
  try {
    const response = await client.sendRequest(CommandId.GetSessionSampleRate);
    const match = String(response.response_body?.sample_rate ?? '').match(/(\d+)/);
    return match ? Number(match[1]) : undefined;
  } catch {
    return undefined;
  }
}

async function importMidi(client: PTSLClient, args: any) {
  const filePath: string = args.file_path;
  const seconds = Number(args.dialog_timeout_seconds) > 0 ? Number(args.dialog_timeout_seconds) : 60;

  if (typeof filePath !== 'string' || !/\.midi?$/i.test(filePath)) {
    return errorResult('`file_path` must be a .mid or .midi file.');
  }
  if (!fs.existsSync(filePath)) {
    return errorResult(`No file at ${filePath}. (Pro Tools checks existence before format, so a missing file says nothing about the import.)`);
  }
  if (process.platform !== 'win32') {
    return errorResult(
      'import_midi answers Pro Tools\' MIDI Import Options dialog through Windows window messages, so it only runs on Windows. ' +
      'Elsewhere the Import call would block until someone answers the dialog by hand.'
    );
  }

  const before = await trackList(client);
  const beforeIds = new Set(before.map((t) => t.id));
  const markersBefore = await markerCount(client);

  const watcher = await answerProToolsDialogs('*MIDI Import*', seconds + 5);

  let outcome: { ok: true; response: any } | { ok: false; error: unknown } | undefined;
  const importing = client
    .sendRequest(CommandId.Import, {
      import_type: 'IType_Audio',
      audio_data: {
        file_list: [filePath],
        audio_operations: 'AOperations_CopyAudio',
        audio_destination: 'MDestination_NewTrack',
        location: 'MLocation_Spot',
        location_data: {
          location_type: 'SLType_Start',
          location: { location: '0', time_type: 'TLType_Samples' },
        },
      },
    })
    .then(
      (response) => { outcome = { ok: true, response }; },
      (error) => { outcome = { ok: false, error }; }
    );

  await Promise.race([importing, new Promise((resolve) => setTimeout(resolve, seconds * 1000))]);
  const dialogs = await watcher.stop();

  const dialogLines = [
    ...dialogs.answered.map((t) => `- Answered "${t}" (Return)`),
    ...dialogs.stuck.map((t) => `- "${t}" did not close after Return`),
    ...dialogs.leftOpen.map((t) => `- Left open: "${t}" (not a MIDI import dialog)`),
    ...(dialogs.error ? [`- Dialog watcher error: ${dialogs.error}`] : []),
  ];

  if (!outcome) {
    return errorResult(
      `The import did not finish within ${seconds} s. Pro Tools is probably still showing a dialog, and the Import call stays pending until it is answered: look at Pro Tools.\n` +
      (dialogLines.length ? `\n${dialogLines.join('\n')}` : '\nNo Pro Tools dialog was seen.')
    );
  }
  if (!outcome.ok) {
    return errorResult(`Pro Tools refused the MIDI import: ${outcome.error}` + (dialogLines.length ? `\n\n${dialogLines.join('\n')}` : ''));
  }
  const failed = failureMessage(outcome.response);
  if (failed) {
    return errorResult(`Pro Tools refused the MIDI import: ${failed}` + (dialogLines.length ? `\n\n${dialogLines.join('\n')}` : ''));
  }

  const after = await trackList(client);
  const added = after.filter((t) => !beforeIds.has(t.id));
  const markersAdded = (await markerCount(client)) - markersBefore;
  const bar = await barTwo(client);
  const rate = await sampleRate(client);
  const defaultBar = rate ? rate * 2 : undefined; // 4 beats at 120 bpm

  let tempo = '';
  if (bar !== undefined) {
    tempo = `Bar 2 falls at ${bar} samples`;
    if (defaultBar !== undefined) {
      tempo += Math.abs(bar - defaultBar) <= defaultBar * 0.01
        ? ' — where 120 bpm 4/4 puts it, so the tempo map is unchanged (or the file is itself 120 bpm 4/4).'
        : ` — not where 120 bpm 4/4 puts it (${defaultBar}), so a tempo or meter map came in.`;
    }
  }

  const lines = [
    `**MIDI Imported**: ${filePath}`,
    '',
    `New tracks (${added.length}):`,
    ...added.map((t) => `- ${t.name} (${t.type}, ${t.format}) — id ${t.id}`),
    ...(added.length === 0 ? ['- none: the dialog may be set to import to the clip list. Check Pro Tools.'] : []),
    '',
    `Markers added: ${markersAdded}${markersAdded > 0 ? ' (bar|beat markers from the file)' : ''}`,
    ...(tempo ? [tempo] : []),
    '',
    'Dialogs:',
    ...(dialogLines.length ? dialogLines : ['- none seen']),
    '',
    'Return accepts the MIDI Import Options as last set in Pro Tools; verify placement before relying on it.',
  ];

  return {
    content: [{ type: 'text', text: lines.join('\n') }],
    ...(added.length === 0 ? { isError: true } : {}),
  };
}
