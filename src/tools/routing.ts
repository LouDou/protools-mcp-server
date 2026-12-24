import { createBus } from '../buses.js';
import { PTSLClient } from '../grpc/client.js';
import { ToolResult, errorText, failure, success } from './support.js';

export const routingTools = [
  {
    name: 'create_bus',
    description:
      'Create a bus and remember its id, so route_track_output and import_stems can send tracks to it by name. ' +
      'Refuses a name that is already in use. Pro Tools 2025.10 and 2026.4 do not support this; the error then says what to do instead. Requires `track_structure`.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Name of the bus' },
        format: { type: 'string', description: 'Channel format: SFormat_Mono, SFormat_Stereo, SFormat_5_1, ... (default SFormat_Stereo)' },
      },
      required: ['name'],
    },
  },
];

export async function handleRoutingTool(_toolName: string, args: any, client: PTSLClient): Promise<ToolResult> {
  try {
    if (!args.name) return failure('Provide a name for the bus.');
    const format = args.format || 'SFormat_Stereo';
    if (client.getSchema().enumNumber('StemFormat', format) === undefined) {
      return failure(`"${format}" is not a format. Use one of ${client.getSchema().canonicalEnumNames('StemFormat').join(', ')}.`);
    }
    const bus = await createBus(client, args.name, format);
    return success(`Created bus "${bus.name}" (${bus.format}, id ${bus.id}). Route tracks to it with route_track_output and bus_name.`);
  } catch (error) {
    return failure(errorText(error));
  }
}
