import { PTSLClient } from '../grpc/client.js';
import { CommandId } from '../grpc/commands.js';

/**
 * Memory Location / Marker MCP tools
 *
 * Memory locations in Pro Tools can be:
 * - Markers (single time points)
 * - Selections (time ranges with in/out points)
 * - Can be on main ruler, specific tracks, or named rulers
 */

const TIME_DESCRIPTION =
  'Samples (e.g. "48000"), timecode ("00:00:01:00") or bars|beats ("1|1|000"). Sample positions are placed with MLReference_Absolute unless reference says otherwise.';

export const markerTools = [
  {
    name: 'get_markers',
    description:
      'Get all memory locations/markers in the session, with their ruler, reference and colour. ' +
      'Positions are reported in the marker\'s own reference: MLReference_BarBeat markers (e.g. from a MIDI import) come back in bar|beat, so compare them in that format, not in samples.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'create_marker',
    description:
      'Create a marker (a point) or, with end_time, a range. Reports the marker Pro Tools actually made. ' +
      'Notes: MarkerLocation_MainRuler is not honoured — the marker lands on the "Markers" ruler and is reported as MarkerLocation_NamedRuler. ' +
      'A named ruler must already exist; PTSL cannot create one. Naming a missing ruler returns an error but STILL creates the marker on "Markers" — this tool detects that, so do not retry on that error (a retry makes a duplicate).',
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Name of the marker',
        },
        start_time: {
          type: 'string',
          description: `Start position. ${TIME_DESCRIPTION}`,
        },
        end_time: {
          type: 'string',
          description: 'End position; makes a range (TProperties_Selection) instead of a point marker. Same formats as start_time.',
        },
        number: {
          type: 'number',
          description: 'Marker number (optional, will auto-assign if not specified)',
        },
        location: {
          type: 'string',
          enum: ['MarkerLocation_MainRuler', 'MarkerLocation_NamedRuler', 'MarkerLocation_Track'],
          description: 'Where to place the marker. Defaults to MarkerLocation_MainRuler (which Pro Tools puts on the "Markers" ruler).',
        },
        track_name: {
          type: 'string',
          description: 'Ruler name for MarkerLocation_NamedRuler (must already exist), or track name for MarkerLocation_Track.',
        },
        reference: {
          type: 'string',
          enum: ['MLReference_Absolute', 'MLReference_BarBeat', 'MLReference_FollowTrackTimebase'],
          description: 'Time reference. Defaults to MLReference_Absolute when the times are sample positions.',
        },
        comments: {
          type: 'string',
          description: 'Optional comments for the marker',
        },
        color_index: {
          type: 'number',
          description: 'Colour, 1-16, from the marker palette (get_color_palette target CPTarget_Markers) — not the 69 track colours.',
        },
      },
      required: ['name', 'start_time'],
    },
  },
  {
    name: 'edit_marker',
    description:
      'Edit an existing marker/memory location. Only the fields given change; the rest are kept. Giving end_time turns a point marker into a range.',
    inputSchema: {
      type: 'object',
      properties: {
        number: {
          type: 'number',
          description: 'Marker number to edit',
        },
        name: {
          type: 'string',
          description: 'New name for the marker',
        },
        start_time: {
          type: 'string',
          description: `New start position. ${TIME_DESCRIPTION}`,
        },
        end_time: {
          type: 'string',
          description: 'New end position; makes the marker a range.',
        },
        reference: {
          type: 'string',
          enum: ['MLReference_Absolute', 'MLReference_BarBeat', 'MLReference_FollowTrackTimebase'],
          description: 'New time reference. Defaults to MLReference_Absolute when new times are sample positions.',
        },
        comments: {
          type: 'string',
          description: 'New comments',
        },
        color_index: {
          type: 'number',
          description: 'New colour, 1-16, from the marker palette (CPTarget_Markers).',
        },
      },
      required: ['number'],
    },
  },
  {
    name: 'select_marker',
    description: 'Jump to a specific marker by its number',
    inputSchema: {
      type: 'object',
      properties: {
        number: {
          type: 'number',
          description: 'Marker number to jump to',
        },
      },
      required: ['number'],
    },
  },
  {
    name: 'delete_marker',
    description: 'Delete one or more markers by their numbers',
    inputSchema: {
      type: 'object',
      properties: {
        numbers: {
          type: 'array',
          items: {
            type: 'number',
          },
          description: 'Array of marker numbers to delete',
        },
      },
      required: ['numbers'],
    },
  },
  {
    name: 'delete_all_markers',
    description: 'Delete all markers/memory locations in the session',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
];

export async function handleMarkerTool(
  toolName: string,
  args: any,
  client: PTSLClient
): Promise<any> {
  switch (toolName) {
    case 'get_markers':
      return await getMarkers(client);
    case 'create_marker':
      return await createMarker(client, args);
    case 'edit_marker':
      return await editMarker(client, args);
    case 'select_marker':
      return await selectMarker(client, args.number);
    case 'delete_marker':
      return await deleteMarker(client, args.numbers);
    case 'delete_all_markers':
      return await deleteAllMarkers(client);
    default:
      throw new Error(`Unknown marker tool: ${toolName}`);
  }
}

/** Error messages from a PTSL failure response. */
function failureMessages(response: any): string {
  try {
    const errorData = JSON.parse(response.response_error_json || '{}');
    return errorData.errors?.map((e: any) => e.command_error_message).join(', ') || 'Unknown error';
  } catch {
    return 'Unknown error';
  }
}

const PAGE_SIZE = 1000;

/**
 * Sample PTSL response:
 * {
 *   "response_body": {
 *     "memory_locations": [
 *       {
 *         "number": 1,
 *         "name": "Verse",
 *         "location": "MarkerLocation_NamedRuler",
 *         "track_name": "Markers",
 *         "reference": "MLReference_Absolute",
 *         "start_time": "4800000",
 *         "end_time": "5760000",
 *         "time_properties": "TProperties_Selection",
 *         "comments": "",
 *         "color_index": 5
 *       }
 *     ],
 *     "pagination_response": { "limit": 1000, "offset": 0, "total": 1 }
 *   }
 * }
 */
export async function fetchMarkers(client: PTSLClient): Promise<any[]> {
  const markers: any[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const response = await client.sendRequest(CommandId.GetMemoryLocations, {
      pagination_request: { limit: PAGE_SIZE, offset },
    });
    if (response.header?.status === 'Failed') {
      throw new Error(failureMessages(response));
    }
    const page = response.response_body?.memory_locations || [];
    markers.push(...page);
    const total = Number(response.response_body?.pagination_response?.total ?? 0);
    if (page.length < PAGE_SIZE || markers.length >= total) {
      return markers;
    }
  }
}

function describeMarker(marker: any): string {
  const isRange = /Selection$/.test(String(marker.time_properties ?? ''));
  const where = /NamedRuler$/.test(String(marker.location ?? ''))
    ? `ruler "${marker.track_name}"`
    : /Track$/.test(String(marker.location ?? ''))
      ? `track "${marker.track_name}"`
      : marker.location || 'unknown location';

  let time = `${marker.start_time ?? '?'}`;
  if (isRange || (marker.end_time && marker.end_time !== marker.start_time)) {
    time += ` to ${marker.end_time ?? '?'}`;
  }

  return `**#${marker.number}: ${marker.name || 'Unnamed'}** (${isRange ? 'Range' : 'Marker'}) on ${where}\n` +
         `  - Time: ${time} (${marker.reference || 'unknown reference'})\n` +
         (marker.comments ? `  - Comments: ${marker.comments}\n` : '') +
         (marker.color_index ? `  - Colour index: ${marker.color_index}\n` : '');
}

async function getMarkers(client: PTSLClient) {
  try {
    const markers = await fetchMarkers(client);

    if (markers.length === 0) {
      return {
        content: [
          {
            type: 'text',
            text: '**Memory Locations / Markers**\n\nNo markers found in session.',
          },
        ],
      };
    }

    return {
      content: [
        {
          type: 'text',
          text: `**Memory Locations / Markers** (${markers.length} total)\n\n${markers.map(describeMarker).join('\n')}`,
        },
      ],
    };
  } catch (error) {
    return {
      content: [
        {
          type: 'text',
          text: `Error getting markers: ${error}`,
        },
      ],
      isError: true,
    };
  }
}

const isSamplePosition = (value: unknown) => typeof value === 'string' && /^\d+$/.test(value.trim());

/**
 * Time fields for a create or edit: a range when end_time is given, and an
 * absolute reference for sample positions unless the caller chose one.
 */
function applyTimes(body: any, args: any): void {
  if (args.start_time !== undefined) body.start_time = args.start_time;
  if (args.end_time !== undefined) {
    body.end_time = args.end_time;
    body.time_properties = 'TProperties_Selection';
  }
  const timesGiven = args.start_time !== undefined || args.end_time !== undefined;
  const times = [body.start_time, body.end_time].filter((t) => t !== undefined && t !== '');
  if (args.reference) {
    body.reference = args.reference;
  } else if (timesGiven && times.every(isSamplePosition)) {
    body.reference = 'MLReference_Absolute';
  }
}

async function createMarker(client: PTSLClient, args: any) {
  try {
    const location = args.location || 'MarkerLocation_MainRuler';
    const requestBody: any = {
      name: args.name,
      time_properties: 'TProperties_Marker',
      location,
    };
    applyTimes(requestBody, args);
    if (args.number !== undefined) requestBody.number = args.number;
    if (args.track_name) requestBody.track_name = args.track_name;
    if (args.comments) requestBody.comments = args.comments;
    if (args.color_index !== undefined) requestBody.color_index = args.color_index;

    // Pro Tools can report failure and still create the marker, so compare before and after.
    const before = new Set((await fetchMarkers(client)).map((m) => m.number));

    let failure = '';
    try {
      const response = await client.sendRequest(CommandId.CreateMemoryLocation, requestBody);
      if (response.header?.status === 'Failed') {
        failure = failureMessages(response);
      }
    } catch (error) {
      failure = String(error instanceof Error ? error.message : error);
      if (/restarted|Permission denied|Write blocked/i.test(failure)) {
        throw error;
      }
    }

    const made = (await fetchMarkers(client)).filter((m) => !before.has(m.number));

    if (failure) {
      const lines = [`Pro Tools reported that creating marker "${args.name}" failed: ${failure}`];
      if (made.length > 0) {
        lines.push(
          `But it DID create ${made.length === 1 ? 'a marker' : `${made.length} markers`} — do not retry, which would make a duplicate:`,
          made.map(describeMarker).join('\n'),
          'Delete it with delete_marker if it is not wanted where it landed.'
        );
      } else {
        lines.push('No marker was created.');
      }
      if (location === 'MarkerLocation_NamedRuler') {
        lines.push(`A named ruler must exist before markers can be placed on it, and PTSL cannot create one. Check that a ruler named "${args.track_name}" exists.`);
      }
      return { content: [{ type: 'text', text: lines.join('\n') }], isError: true };
    }

    const lines = [`**Marker Created**\n`];
    if (made.length === 0) {
      lines.push(`Pro Tools reported success, but no new marker appeared in the marker list.`);
    } else {
      lines.push(made.map(describeMarker).join('\n'));
      const landed = made[0];
      if (location === 'MarkerLocation_MainRuler' && /NamedRuler$/.test(String(landed.location ?? ''))) {
        lines.push(`Note: MarkerLocation_MainRuler is not honoured by Pro Tools; the marker is on the "${landed.track_name}" ruler.`);
      }
    }
    return { content: [{ type: 'text', text: lines.join('\n') }], isError: made.length === 0 };
  } catch (error) {
    return {
      content: [
        {
          type: 'text',
          text: `Error creating marker: ${error}`,
        },
      ],
      isError: true,
    };
  }
}

async function editMarker(client: PTSLClient, args: any) {
  try {
    const existing = (await fetchMarkers(client)).find((m) => m.number === args.number);
    if (!existing) {
      return { content: [{ type: 'text', text: `No marker #${args.number} exists.` }], isError: true };
    }

    // Send the whole marker with the changes applied, so unchanged fields are kept.
    const requestBody: any = { ...existing };
    if (args.name !== undefined) requestBody.name = args.name;
    if (args.comments !== undefined) requestBody.comments = args.comments;
    if (args.color_index !== undefined) requestBody.color_index = args.color_index;
    applyTimes(requestBody, args);

    const response = await client.sendRequest(CommandId.EditMemoryLocation, requestBody);

    if (response.header?.status === 'Failed') {
      return {
        content: [
          {
            type: 'text',
            text: `Failed to edit marker #${args.number}: ${failureMessages(response)}`,
          },
        ],
        isError: true,
      };
    }

    const updated = (await fetchMarkers(client)).find((m) => m.number === args.number);
    return {
      content: [
        {
          type: 'text',
          text: `**Marker #${args.number} Updated**\n\n${updated ? describeMarker(updated) : '(could not read it back)'}`,
        },
      ],
    };
  } catch (error) {
    return {
      content: [
        {
          type: 'text',
          text: `Error editing marker: ${error}`,
        },
      ],
      isError: true,
    };
  }
}

/**
 * Sample PTSL response (success):
 * {
 *   "header": {
 *     "status": "Completed"
 *   }
 * }
 */
async function selectMarker(client: PTSLClient, number: number) {
  try {
    const response = await client.sendRequest(CommandId.SelectMemoryLocation, {
      number: number,
    });

    if (response.header?.status === 'Failed') {
      const errorJson = response.response_error_json || '{}';
      const errorData = JSON.parse(errorJson);
      const errorMessages = errorData.errors?.map((e: any) => e.command_error_message).join(', ') || 'Unknown error';

      return {
        content: [
          {
            type: 'text',
            text: `Failed to select marker #${number}: ${errorMessages}`,
          },
        ],
        isError: true,
      };
    }

    return {
      content: [
        {
          type: 'text',
          text: `**Jumped to Marker #${number}**\n\nTimeline position has been moved to this marker.`,
        },
      ],
    };
  } catch (error) {
    return {
      content: [
        {
          type: 'text',
          text: `Error selecting marker: ${error}`,
        },
      ],
      isError: true,
    };
  }
}

/**
 * Sample PTSL response:
 * {
 *   "header": {
 *     "status": "Completed"
 *   },
 *   "response_body": {
 *     "success_count": 2,
 *     "failure_count": 0,
 *     "failure_list": []
 *   }
 * }
 */
async function deleteMarker(client: PTSLClient, numbers: number[]) {
  try {
    const response = await client.sendRequest(CommandId.ClearMemoryLocation, {
      location_list: numbers,
    });

    if (response.header?.status === 'Failed') {
      const errorJson = response.response_error_json || '{}';
      const errorData = JSON.parse(errorJson);
      const errorMessages = errorData.errors?.map((e: any) => e.command_error_message).join(', ') || 'Unknown error';

      return {
        content: [
          {
            type: 'text',
            text: `Failed to delete markers: ${errorMessages}`,
          },
        ],
        isError: true,
      };
    }

    const successCount = response.response_body?.success_count || 0;
    const failureCount = response.response_body?.failure_count || 0;
    const failureList = response.response_body?.failure_list || [];

    let message = `**Markers Deleted**\n\nSuccessfully deleted: ${successCount}`;
    if (failureCount > 0) {
      message += `\nFailed to delete: ${failureCount} (markers: ${failureList.join(', ')})`;
    }

    return {
      content: [
        {
          type: 'text',
          text: message,
        },
      ],
      isError: failureCount > 0,
    };
  } catch (error) {
    return {
      content: [
        {
          type: 'text',
          text: `Error deleting markers: ${error}`,
        },
      ],
      isError: true,
    };
  }
}

/**
 * Sample PTSL response:
 * {
 *   "header": {
 *     "status": "Completed"
 *   },
 *   "response_body": {
 *     "success_count": 4,
 *     "failure_count": 0
 *   }
 * }
 */
async function deleteAllMarkers(client: PTSLClient) {
  try {
    const response = await client.sendRequest(CommandId.ClearAllMemoryLocations, {});

    if (response.header?.status === 'Failed') {
      const errorJson = response.response_error_json || '{}';
      const errorData = JSON.parse(errorJson);
      const errorMessages = errorData.errors?.map((e: any) => e.command_error_message).join(', ') || 'Unknown error';

      return {
        content: [
          {
            type: 'text',
            text: `Failed to delete all markers: ${errorMessages}`,
          },
        ],
        isError: true,
      };
    }

    const successCount = response.response_body?.success_count || 0;
    const failureCount = response.response_body?.failure_count || 0;

    return {
      content: [
        {
          type: 'text',
          text: `**All Markers Deleted**\n\nDeleted: ${successCount} markers` +
                (failureCount > 0 ? `\nFailed: ${failureCount}` : ''),
        },
      ],
    };
  } catch (error) {
    return {
      content: [
        {
          type: 'text',
          text: `Error deleting all markers: ${error}`,
        },
      ],
      isError: true,
    };
  }
}
