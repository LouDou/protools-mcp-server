import { Bus, createBus, findBuses } from '../buses.js';
import { PTSLClient } from '../grpc/client.js';
import { PermissionGroup } from '../grpc/commands.js';
import { ToolResult, errorText, failure, requirePermissions, success } from './support.js';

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
  {
    name: 'find_buses',
    description:
      'Look up the ids of buses that exist in the session, including the default ones nothing uses, so route_track_output, organize_tracks and import_stems can send tracks to them by name until the session is closed. ' +
      'It works by routing an empty temporary track to each signal path in turn and seeing which bus appears, then deletes the track; it adds steps to the undo history and takes up to about 40 seconds. ' +
      'Finds mono and stereo buses, and marks those that an output, a send or an input uses. A bus that is already in use cannot be looked up: use like_track with a track routed to it. Requires `track_structure`.',
    inputSchema: {
      type: 'object',
      properties: {
        names: { type: 'array', items: { type: 'string' }, description: 'Names to look for, such as "Bus 3-4"; the search stops when all are found (default: every bus)' },
      },
    },
  },
];

export async function handleRoutingTool(toolName: string, args: any, client: PTSLClient): Promise<ToolResult> {
  try {
    if (toolName === 'find_buses') return await findBusesTool(client, args);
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

async function findBusesTool(client: PTSLClient, args: any): Promise<ToolResult> {
  requirePermissions(client, 'looking up buses with a temporary track', [PermissionGroup.TRACK_STRUCTURE]);
  const names: string[] = args.names ?? [];
  if (!Array.isArray(names) || names.some((n) => typeof n !== 'string' || !n)) return failure('names must be a list of bus names.');
  const { found, inUse, unresolved, refused, stopped, problems } = await findBuses(client, names);
  const partOf = (name: string): Bus | undefined => found.find((b) => b.name !== name && b.names?.includes(name));
  const unusable = names.filter((n) => !found.some((b) => b.name === n));
  const absent = unusable.filter((n) => !partOf(n) && !unresolved.includes(n));
  const lines = [
    found.length ? `Buses that can be used by name until the session is closed (${found.length}):` : 'No bus was found.',
    ...found.map((b) => `- ${b.name} (${b.format.replace('SFormat_', '').toLowerCase()}, id ${b.id}${inUse.includes(b.name) ? ', in use' : ''})`),
    ...(unresolved.length ? ['', `Exist, but their ids could not be told: ${unresolved.join(', ')}. For a bus in use, use like_track with a track routed to it.`] : []),
    ...unusable.filter(partOf).map((n) => `"${n}" is one side of "${partOf(n)!.name}", and cannot be routed to by name.`),
    ...(absent.length ? ['', `Not found: ${absent.join(', ')}`] : []),
    ...(refused.length ? ['', `Could not be tried: ${refused.join('; ')}`] : []),
    ...(stopped ? ['', stopped] : []),
    ...problems.map((p) => `Problem: ${p}`),
  ];
  return problems.length || unusable.length ? failure(lines.join('\n')) : success(lines.join('\n'));
}
