import { PTSLClient } from '../grpc/client.js';

/**
 * Raw PTSL command access for advanced use cases
 */

export const rawTools = [
  {
    name: 'ptsl_command',
    description:
      'Execute a raw PTSL command with custom parameters. Use this for advanced operations not covered by high-level tools. ' +
      'Every command in the loaded PTSL.proto is reachable, by its current name ("CId_GetTrackList"), its legacy alias, or its bare name ("GetTrackList"). ' +
      'Parameters are checked against the proto before sending: enum values from the wrong enum are rejected with the expected values listed, and common slips are corrected (reported in the response). ' +
      'IMPORTANT: Pro Tools silently ignores JSON fields it does not know and still returns "Completed", so a successful status is never evidence that an optional field was understood — verify by its effect (e.g. re-read with GetTrackList). ' +
      'This tool warns about fields that are not in the proto. ' +
      'Batch jobs: after CreateBatchJob, every command this server sends carries the job id automatically until the job is completed, cancelled or times out. ' +
      'See the ptsl://reference resource for commands, parameters and pitfalls.',
    inputSchema: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: 'The PTSL command name (e.g., "GetSessionName", "CId_ImportAudioToClipList", "SpotClipsByID")',
        },
        params: {
          type: 'object',
          description: 'Command parameters as a JSON object. Structure depends on the command. Optional for commands that take no parameters.',
        },
        batch_job_progress: {
          type: 'number',
          description: 'While a batch job created through this server is running: the progress (0-100) to report with this and later requests.',
        },
      },
      required: ['command'],
    },
  },
];

export async function handleRawTool(
  toolName: string,
  args: any,
  client: PTSLClient
): Promise<any> {
  switch (toolName) {
    case 'ptsl_command':
      if (typeof args.batch_job_progress === 'number') {
        client.setBatchJobProgress(args.batch_job_progress);
      }
      return await ptslCommand(client, args.command, args.params);
    default:
      throw new Error(`Unknown raw tool: ${toolName}`);
  }
}

function formatNotes(notes: string[], warnings: string[]): string {
  let text = '';
  if (notes.length > 0) {
    text += `\n\nCorrections applied:\n${notes.map((n) => `- ${n}`).join('\n')}`;
  }
  if (warnings.length > 0) {
    text += `\n\nWarnings:\n${warnings.map((w) => `- ${w}`).join('\n')}`;
  }
  return text;
}

async function ptslCommand(client: PTSLClient, commandName: string, params?: any) {
  try {
    const registry = client.getCommandRegistry();
    const commandId = registry.resolve(String(commandName ?? ''));

    if (commandId === undefined) {
      const suggestions = registry.suggest(String(commandName ?? ''));
      return {
        content: [
          {
            type: 'text',
            text: `Unknown PTSL command: "${commandName}". It is not defined in the loaded PTSL.proto.` +
              (suggestions.length > 0 ? ` Did you mean: ${suggestions.join(', ')}?` : '') +
              ' See the ptsl://reference resource for the full command list.',
          },
        ],
        isError: true,
      };
    }

    const canonicalName = registry.canonicalName(commandId) ?? commandName;
    const { body, notes, warnings, errors } = client.getSchema().validateRequest(canonicalName, params || {});

    if (errors.length > 0) {
      return {
        content: [
          {
            type: 'text',
            text: `PTSL command "${canonicalName}" was not sent:\n${errors.map((e) => `- ${e}`).join('\n')}` +
              formatNotes(notes, warnings),
          },
        ],
        isError: true,
      };
    }

    const response = await client.sendRequest(commandId, body);

    if (response.header?.status === 'Failed') {
      const errorJson = response.response_error_json || '{}';
      const errorData = JSON.parse(errorJson);
      const errorMessages = errorData.errors?.map((e: any) => e.command_error_message).join(', ') || 'Unknown error';

      // Add actionable hints for failures whose messages mislead.
      let hint = '';
      if (/unknown track type|track type/i.test(errorMessages)) {
        hint = `\n\nHint: \`track_type\` must be an exact PTSL enum name. Valid values include TType_Audio, TType_Aux, TType_Master, TType_Midi, TType_Instrument, TType_Vca, TType_Video, TType_BasicFolder, TType_RoutingFolder (folder types are one word, no underscore; "Vca" not "VCA"). See the ptsl://reference resource.`;
      } else if (/track timebase is required/i.test(errorMessages)) {
        hint = `\n\nHint: CreateNewTracks requires all four enum fields (track_type, track_format, track_timebase, number_of_tracks). A missing OR mis-spelled enum value triggers this misleading message.`;
      } else if (/cannot find the file/i.test(errorMessages)) {
        hint = `\n\nHint: Pro Tools checks that a file exists before it checks the file's format, so this error says nothing about whether the format would be accepted.`;
      }

      return {
        content: [
          {
            type: 'text',
            text: `PTSL command "${canonicalName}" failed: ${errorMessages}${hint}${formatNotes(notes, warnings)}`,
          },
        ],
        isError: true,
      };
    }

    // Return the raw response as formatted JSON
    const responseBody = response.response_body || {};
    const formattedResponse = JSON.stringify(responseBody, null, 2);

    if (canonicalName === 'CreateBatchJob' && client.getBatchJob()) {
      notes.push(
        `Batch job ${client.getBatchJob()!.id} is running. Every command this server sends now carries its id ` +
        '(without it Pro Tools would postpone them until the job ends), until CompleteBatchJob or CancelBatchJob, ' +
        'or until the job times out. While it runs, the Pro Tools progress modal blocks keyboard input to Pro Tools, so nothing ' +
        'that works through the GUI can happen inside it. Prefer letting the timeout end a stuck job over CancelBatchJob.'
      );
    }

    return {
      content: [
        {
          type: 'text',
          text: `**PTSL Command: ${canonicalName}**\n\nStatus: ${response.header?.status}\n\nResponse:\n\`\`\`json\n${formattedResponse}\n\`\`\`` +
            formatNotes(notes, warnings),
        },
      ],
    };
  } catch (error) {
    return {
      content: [
        {
          type: 'text',
          text: `Error executing PTSL command "${commandName}": ${error}`,
        },
      ],
      isError: true,
    };
  }
}
