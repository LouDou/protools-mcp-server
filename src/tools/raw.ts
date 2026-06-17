import { PTSLClient } from '../grpc/client.js';
import { CommandId } from '../grpc/commands.js';

/**
 * Raw PTSL command access for advanced use cases
 */

export const rawTools = [
  {
    name: 'ptsl_command',
    description: 'Execute a raw PTSL command with custom parameters. Use this for advanced operations not covered by high-level tools. See the ptsl_reference resource for available commands and their parameters.',
    inputSchema: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: 'The PTSL command name (e.g., "GetSessionName", "SetPlaybackMode", "GetTrackPlaylists")',
        },
        params: {
          type: 'object',
          description: 'Command parameters as a JSON object. Structure depends on the command. Optional for commands that take no parameters.',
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
      return await ptslCommand(client, args.command, args.params);
    default:
      throw new Error(`Unknown raw tool: ${toolName}`);
  }
}

/**
 * Common enum-name aliases that callers (and LLMs) get wrong. PTSL enum names
 * are exact protobuf identifiers — a wrong name is silently coerced to value 0,
 * which Pro Tools rejects with a misleading "Unknown track type: 0". We rewrite
 * the well-known mistakes to their canonical names before sending. Only known
 * aliases are remapped, so valid values are never altered.
 */
const TRACK_TYPE_ALIASES: Record<string, string> = {
  TType_Basic_Folder: 'TType_BasicFolder',
  TType_BasicFolder_: 'TType_BasicFolder',
  TType_Routing_Folder: 'TType_RoutingFolder',
  TType_RoutingFolder_: 'TType_RoutingFolder',
  TType_VCA: 'TType_Vca',
  TType_Routing: 'TType_RoutingFolder',
};

function normalizeParams(params: any): any {
  if (!params || typeof params !== 'object') return params;
  if (typeof params.track_type === 'string' && TRACK_TYPE_ALIASES[params.track_type]) {
    params = { ...params, track_type: TRACK_TYPE_ALIASES[params.track_type] };
  }
  return params;
}

async function ptslCommand(client: PTSLClient, commandName: string, params?: any) {
  try {
    // Map command name to CommandId enum
    const commandId = (CommandId as any)[commandName];

    if (commandId === undefined) {
      return {
        content: [
          {
            type: 'text',
            text: `Unknown PTSL command: "${commandName}". Please check the ptsl_reference resource for available commands.`,
          },
        ],
        isError: true,
      };
    }

    const response = await client.sendRequest(commandId, normalizeParams(params) || {});

    if (response.header?.status === 'Failed') {
      const errorJson = response.response_error_json || '{}';
      const errorData = JSON.parse(errorJson);
      const errorMessages = errorData.errors?.map((e: any) => e.command_error_message).join(', ') || 'Unknown error';

      // Add actionable hints for the most common enum-name mistakes.
      let hint = '';
      if (/unknown track type|track type/i.test(errorMessages)) {
        hint = `\n\nHint: \`track_type\` must be an exact PTSL enum name. Valid values include TType_Audio, TType_Aux, TType_Master, TType_Midi, TType_Instrument, TType_Vca, TType_Video, TType_BasicFolder, TType_RoutingFolder (folder types are one word, no underscore; "Vca" not "VCA"). See the ptsl://reference resource.`;
      } else if (/track timebase is required/i.test(errorMessages)) {
        hint = `\n\nHint: CreateNewTracks requires all four enum fields (track_type, track_format, track_timebase, number_of_tracks). A missing OR mis-spelled enum value triggers this misleading message.`;
      }

      return {
        content: [
          {
            type: 'text',
            text: `PTSL command "${commandName}" failed: ${errorMessages}${hint}`,
          },
        ],
        isError: true,
      };
    }

    // Return the raw response as formatted JSON
    const responseBody = response.response_body || {};
    const formattedResponse = JSON.stringify(responseBody, null, 2);

    return {
      content: [
        {
          type: 'text',
          text: `**PTSL Command: ${commandName}**\n\nStatus: ${response.header?.status}\n\nResponse:\n\`\`\`json\n${formattedResponse}\n\`\`\``,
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
