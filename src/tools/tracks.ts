import { PTSLClient } from '../grpc/client.js';
import { CommandId } from '../grpc/commands.js';
import { forgetBus, prepareBuses, rememberedBus, sourceNames } from '../buses.js';
import { trackOutput } from '../snapshots.js';
import { errorText, isFolderTrack, sendStep } from './support.js';

/**
 * Track management MCP tools
 */

export const trackTools = [
  {
    name: 'get_track_list',
    description: 'Get a list of all tracks in the current Pro Tools session with their properties',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'select_tracks',
    description:
      'Select tracks by name in Pro Tools. Replaces the current selection unless selection_mode says otherwise. ' +
      'Note that edits (cut, fades, grouping) act on the EDIT selection, which follows the track selection only while "Link Track and Edit Selection" is on; the edit tools take track_names to handle this.',
    inputSchema: {
      type: 'object',
      properties: {
        track_names: {
          type: 'array',
          items: { type: 'string' },
          description: 'Array of track names to select',
        },
        selection_mode: {
          type: 'string',
          enum: ['SMode_Replace', 'SMode_Add', 'SMode_Subtract'],
          description: 'Replace the selection (default), add to it, or subtract from it.',
        },
      },
      required: ['track_names'],
    },
  },
  {
    name: 'set_track_mute',
    description: 'Mute or unmute tracks in Pro Tools',
    inputSchema: {
      type: 'object',
      properties: {
        track_names: {
          type: 'array',
          items: { type: 'string' },
          description: 'Array of track names to mute/unmute',
        },
        muted: {
          type: 'boolean',
          description: 'Whether to mute (true) or unmute (false) the tracks',
        },
      },
      required: ['track_names', 'muted'],
    },
  },
  {
    name: 'set_track_solo',
    description: 'Solo or unsolo tracks in Pro Tools',
    inputSchema: {
      type: 'object',
      properties: {
        track_names: {
          type: 'array',
          items: { type: 'string' },
          description: 'Array of track names to solo/unsolo',
        },
        solo: {
          type: 'boolean',
          description: 'Whether to solo (true) or unsolo (false) the tracks',
        },
      },
      required: ['track_names', 'solo'],
    },
  },
  {
    name: 'create_track',
    description:
      'Create one new track in Pro Tools. All enum fields are validated against the schema so the call cannot fail with the misleading "Unknown track type: 0". ' +
      'To put the track INSIDE a folder (empty or not, including a folder nested in another folder), set parent_folder to the folder\'s name; nesting is verified after creation. ' +
      'Do NOT use insertion_point_position TIPoint_After/TIPoint_Before against a folder to nest: that creates a sibling beside the folder while still reporting success. ' +
      'Folders are addressed by name, so a folder whose name is shared with another track cannot be targeted. Create tracks one at a time for clean sequential names.',
    inputSchema: {
      type: 'object',
      properties: {
        track_name: { type: 'string', description: 'Name for the new track' },
        track_type: {
          type: 'string',
          description: 'Track type. Folder types are one word (no underscore); VCA is "Vca".',
          enum: [
            'TType_Audio', 'TType_Aux', 'TType_Master', 'TType_Midi', 'TType_Instrument',
            'TType_Vca', 'TType_Video', 'TType_BasicFolder', 'TType_RoutingFolder',
          ],
        },
        track_format: {
          type: 'string',
          description: 'Channel format. Use TFormat_Stereo for routing folders / FX returns / master.',
          enum: [
            'TFormat_Mono', 'TFormat_Stereo', 'TFormat_LCR', 'TFormat_LCRS', 'TFormat_Quad',
            'TFormat_5_0', 'TFormat_5_1', 'TFormat_7_0', 'TFormat_7_1', 'TFormat_7_0_2', 'TFormat_7_1_2',
          ],
        },
        track_timebase: {
          type: 'string',
          description: 'Optional. Defaults to TTimebase_Ticks for Midi/Instrument, TTimebase_Samples otherwise.',
          enum: ['TTimebase_Samples', 'TTimebase_Ticks', 'TTimebase_None'],
        },
        parent_folder: {
          type: 'string',
          description:
            'Name of a folder track to create the new track inside, appended as its last member (TIPoint_Last against the folder). Cannot be combined with insertion_point_track_name.',
        },
        insertion_point_position: {
          type: 'string',
          description:
            'Where to insert relative to insertion_point_track_name. Defaults to TIPoint_After. ' +
            'TIPoint_Before/TIPoint_After place the track beside the anchor (a sibling, even when the anchor is a folder). ' +
            'TIPoint_First/TIPoint_Last against a folder place it inside that folder, at the top or bottom.',
          enum: ['TIPoint_Before', 'TIPoint_After', 'TIPoint_First', 'TIPoint_Last'],
        },
        insertion_point_track_name: {
          type: 'string',
          description: 'Anchor track name. Beside the anchor for Before/After; inside it (anchor must be a folder) for First/Last.',
        },
      },
      required: ['track_name', 'track_type', 'track_format'],
    },
  },
  {
    name: 'rename_track',
    description:
      'Rename a track. This also renames the track\'s target playlist: a track is named after its target playlist, so they are one operation. ' +
      'Track names are not stable (creating a playlist on "Vox" renames the track to "Vox.01"); track ids from get_track_list survive renames. ' +
      'The reply reports the name Pro Tools actually applied.',
    inputSchema: {
      type: 'object',
      properties: {
        current_name: { type: 'string', description: 'Current track name' },
        track_id: { type: 'string', description: 'Track id (alternative to current_name; stable across renames)' },
        new_name: { type: 'string', description: 'New name for the track and its target playlist' },
      },
      required: ['new_name'],
    },
  },
  {
    name: 'delete_tracks',
    description:
      'Delete tracks by name (or by id). By default Pro Tools KEEPS the deleted tracks\' alternate playlists, and those orphan playlists keep their names: ' +
      'delete "Lead Vocal" (with alternates), create "Lead Vocal" again, and Pro Tools names it "Lead Vocal 1" without saying so. ' +
      'Set keep_alternate_playlists: false when the name will be reused.',
    inputSchema: {
      type: 'object',
      properties: {
        track_names: { type: 'array', items: { type: 'string' }, description: 'Track names to delete' },
        track_ids: { type: 'array', items: { type: 'string' }, description: 'Track ids to delete (alternative to names)' },
        keep_alternate_playlists: {
          type: 'boolean',
          description: 'Keep the tracks\' alternate playlists (default: true, Pro Tools\' own default). Kept playlists block their names from reuse.',
        },
        keep_folder_members: {
          type: 'boolean',
          description: 'When deleting a folder, keep its member tracks (default: true, the non-destructive choice).',
        },
        coalesce_automation: {
          type: 'boolean',
          description: 'Coalesce automation when deleting (default: false).',
        },
      },
    },
  },
  {
    name: 'set_track_color',
    description:
      'Set the color of one or more tracks. Provide EITHER color_index (1-based palette index, passed through verbatim) OR color (a named color or "#AARRGGBB"/"#RRGGBB" hex). Named colors resolve to a fixed, curated palette index for consistency across sessions. color_index wins if both are given.',
    inputSchema: {
      type: 'object',
      properties: {
        track_names: { type: 'array', items: { type: 'string' }, description: 'Tracks to color' },
        color_index: {
          type: 'number',
          description: 'Exact 1-based palette index (color_list[i] -> color_index i+1). Use this to reproduce specific colors verbatim.',
        },
        color: {
          type: 'string',
          description: 'Convenience: a named color (red, orange, amber, yellow, green, cyan, lightblue, blue, purple, magenta, pink) or a hex string. Names map to the established curated indices.',
        },
      },
      required: ['track_names'],
    },
  },
  {
    name: 'get_color_palette',
    description:
      'Get a color palette as parsed entries: { color_index (1-based, ready for set_track_color), palette_index (0-based), hex (#AARRGGBB), rgb, hue }. Note the palette is a hue wheel starting in violet — do NOT assume index 0 is red.',
    inputSchema: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          description:
            'Palette target. Defaults to CPTarget_Tracks. Clips placed on the timeline (SpotClipsByID clip_instance_attributes.color_index, also 1-based) use CPTarget_ClipInstances; CPTarget_Clips is a different target.',
          enum: ['CPTarget_Tracks', 'CPTarget_ClipInstances', 'CPTarget_Clips', 'CPTarget_Groups', 'CPTarget_Markers'],
        },
      },
    },
  },
  {
    name: 'set_track_height',
    description: 'Set the display height of one or more tracks.',
    inputSchema: {
      type: 'object',
      properties: {
        track_names: { type: 'array', items: { type: 'string' }, description: 'Tracks to resize' },
        height: {
          type: 'string',
          enum: [
            'THeight_Micro', 'THeight_Mini', 'THeight_Small', 'THeight_Medium',
            'THeight_Large', 'THeight_Jumbo', 'THeight_ExtremelyLarge',
          ],
        },
      },
      required: ['track_names', 'height'],
    },
  },
  {
    name: 'route_track_output',
    description:
      'Get, assign, or clear a track\'s main output assignment. action="assign" takes one of bus_name (an existing mono or stereo bus), like_track (copy another track\'s output) or signalpath_ids. ' +
      'A bus whose id is not known is looked up first with a temporary track, as find_buses does, which can take 40 seconds. For a bus that was already in use then, use like_track with a track routed to it.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['get', 'assign', 'clear'], description: 'Operation to perform' },
        track_names: { type: 'array', items: { type: 'string' }, description: 'Target tracks' },
        signalpath_ids: { type: 'array', items: { type: 'string' }, description: 'assign: output signal path ids' },
        bus_name: { type: 'string', description: 'assign: name of a bus, as it is in Pro Tools at the moment' },
        like_track: { type: 'string', description: 'assign: use the same output as this track' },
      },
      required: ['action', 'track_names'],
    },
  },
];

export async function handleTrackTool(
  toolName: string,
  args: any,
  client: PTSLClient
): Promise<any> {
  switch (toolName) {
    case 'get_track_list':
      return await getTrackList(client);
    case 'select_tracks':
      return await selectTracks(client, args.track_names, args.selection_mode);
    case 'set_track_mute':
      return await setTrackMute(client, args.track_names, args.muted);
    case 'set_track_solo':
      return await setTrackSolo(client, args.track_names, args.solo);
    case 'create_track':
      return await createTrack(client, args);
    case 'rename_track':
      return await renameTrack(client, args);
    case 'delete_tracks':
      return await deleteTracks(client, args);
    case 'set_track_color':
      return await setTrackColor(client, args.track_names, args.color_index, args.color);
    case 'get_color_palette':
      return await getColorPalette(client, args.target);
    case 'set_track_height':
      return await setTrackHeight(client, args.track_names, args.height);
    case 'route_track_output':
      return await routeTrackOutput(client, args);
    default:
      throw new Error(`Unknown track tool: ${toolName}`);
  }
}

/**
 * Sample PTSL response:
 * {
 *   "response_body": {
 *     "track_list": [
 *       {
 *         "name": "BCST 120_PT Editing_Voice",
 *         "type": "TT_Audio",
 *         "format": "TF_Stereo",
 *         "index": 1,
 *         "track_attributes": {
 *           "is_muted": false,
 *           "is_soloed": false,
 *           "is_selected": "None",
 *           "contains_clips": true
 *         }
 *       }
 *     ]
 *   }
 * }
 */
async function getTrackList(client: PTSLClient) {
  try {
    const response = await client.sendRequest(CommandId.GetTrackList);
    const tracks = response.response_body?.track_list || [];

    const trackSummary = tracks.map((track: any) => {
      return `• **${track.name}** (${track.type}, ${track.format})\n` +
             `  - Index: ${track.index}\n` +
             (track.id ? `  - Id: ${track.id}\n` : '') +
             (track.parent_folder_name ? `  - Parent folder: ${track.parent_folder_name}\n` : '') +
             `  - Muted: ${track.track_attributes?.is_muted ? 'Yes' : 'No'}\n` +
             `  - Soloed: ${track.track_attributes?.is_soloed ? 'Yes' : 'No'}\n` +
             `  - Selected: ${/None$/.test(String(track.track_attributes?.is_selected ?? 'None')) ? 'No' : 'Yes'}\n` +
             `  - Has Clips: ${track.track_attributes?.contains_clips ? 'Yes' : 'No'}`;
    }).join('\n\n');

    return {
      content: [
        {
          type: 'text',
          text: `**Track List** (${tracks.length} tracks)\n\nTrack ids survive renames; names do not.\n\n${trackSummary}`,
        },
      ],
    };
  } catch (error) {
    return {
      content: [
        {
          type: 'text',
          text: `Error getting track list: ${error}`,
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
async function selectTracks(client: PTSLClient, trackNames: string[], selectionMode?: string) {
  try {
    // State the mode explicitly rather than relying on Pro Tools' default.
    const requestBody = {
      track_names: trackNames,
      selection_mode: selectionMode || 'SMode_Replace',
    };

    const response = await client.sendRequest(CommandId.SelectTracksByName, requestBody);

    // Check if Pro Tools command failed
    if (response.header?.status === 'Failed') {
      const errorJson = response.response_error_json || '{}';
      const errorData = JSON.parse(errorJson);
      const errorMessages = errorData.errors?.map((e: any) => e.command_error_message).join(', ') || 'Unknown error';

      return {
        content: [
          {
            type: 'text',
            text: `Failed to select tracks: ${errorMessages}`,
          },
        ],
        isError: true,
      };
    }

    return {
      content: [
        {
          type: 'text',
          text: `Selected ${trackNames.length} track(s): ${trackNames.join(', ')}`,
        },
      ],
    };
  } catch (error) {
    return {
      content: [
        {
          type: 'text',
          text: `Error selecting tracks: ${error}`,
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
async function setTrackMute(client: PTSLClient, trackNames: string[], muted: boolean) {
  try {
    const requestBody = {
      track_names: trackNames,  // Fixed: was track_name_list
      enabled: muted,
    };

    console.error(`[DEBUG] setTrackMute called with: ${JSON.stringify(requestBody)}`);
    const response = await client.sendRequest(CommandId.SetTrackMuteState, requestBody);
    console.error(`[DEBUG] setTrackMute response: ${JSON.stringify(response)}`);

    // Check if Pro Tools command failed
    if (response.header?.status === 'Failed') {
      const errorJson = response.response_error_json || '{}';
      const errorData = JSON.parse(errorJson);
      const errorMessages = errorData.errors?.map((e: any) => e.command_error_message).join(', ') || 'Unknown error';

      return {
        content: [
          {
            type: 'text',
            text: `Failed to ${muted ? 'mute' : 'unmute'} tracks: ${errorMessages}`,
          },
        ],
        isError: true,
      };
    }

    return {
      content: [
        {
          type: 'text',
          text: `${muted ? 'Muted' : 'Unmuted'} ${trackNames.length} track(s): ${trackNames.join(', ')}`,
        },
      ],
    };
  } catch (error) {
    return {
      content: [
        {
          type: 'text',
          text: `Error setting track mute state: ${error}`,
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
async function setTrackSolo(client: PTSLClient, trackNames: string[], solo: boolean) {
  try {
    const requestBody = {
      track_names: trackNames,  // Fixed: was track_name_list
      enabled: solo,
    };

    const response = await client.sendRequest(CommandId.SetTrackSoloState, requestBody);

    // Check if Pro Tools command failed
    if (response.header?.status === 'Failed') {
      const errorJson = response.response_error_json || '{}';
      const errorData = JSON.parse(errorJson);
      const errorMessages = errorData.errors?.map((e: any) => e.command_error_message).join(', ') || 'Unknown error';

      return {
        content: [
          {
            type: 'text',
            text: `Failed to ${solo ? 'solo' : 'unsolo'} tracks: ${errorMessages}`,
          },
        ],
        isError: true,
      };
    }

    return {
      content: [
        {
          type: 'text',
          text: `${solo ? 'Soloed' : 'Unsoloed'} ${trackNames.length} track(s): ${trackNames.join(', ')}`,
        },
      ],
    };
  } catch (error) {
    return {
      content: [
        {
          type: 'text',
          text: `Error setting track solo state: ${error}`,
        },
      ],
      isError: true,
    };
  }
}

/** Shared helper: format a PTSL failure response into an error result. */
function ptslError(label: string, response: any) {
  const errorJson = response.response_error_json || '{}';
  let errorMessages = 'Unknown error';
  try {
    const errorData = JSON.parse(errorJson);
    errorMessages = errorData.errors?.map((e: any) => e.command_error_message).join(', ') || 'Unknown error';
  } catch {
    /* keep default */
  }
  return {
    content: [{ type: 'text', text: `${label}: ${errorMessages}` }],
    isError: true,
  };
}

async function fetchTracks(client: PTSLClient): Promise<any[]> {
  const response = await client.sendRequest(CommandId.GetTrackList);
  return response.response_body?.track_list || [];
}

async function createTrack(client: PTSLClient, args: any) {
  try {
    const fail = (text: string) => ({ content: [{ type: 'text', text }], isError: true });

    const parentFolder: string | undefined = args.parent_folder || undefined;
    if (parentFolder && args.insertion_point_track_name) {
      return fail('Provide either parent_folder or insertion_point_track_name, not both.');
    }

    const isTickBased = args.track_type === 'TType_Midi' || args.track_type === 'TType_Instrument';
    const requestBody: any = {
      number_of_tracks: 1,
      track_name: args.track_name,
      track_format: args.track_format,
      track_type: args.track_type,
      track_timebase: args.track_timebase || (isTickBased ? 'TTimebase_Ticks' : 'TTimebase_Samples'),
    };
    if (parentFolder) {
      requestBody.insertion_point_position = 'TIPoint_Last';
      requestBody.insertion_point_track_name = parentFolder;
    } else if (args.insertion_point_track_name) {
      requestBody.insertion_point_position = args.insertion_point_position || 'TIPoint_After';
      requestBody.insertion_point_track_name = args.insertion_point_track_name;
    }

    // Validate against the proto: repairs enum slips and rejects conductor track types.
    const { body, notes, errors } = client.getSchema().validateRequest('CreateNewTracks', requestBody);
    if (errors.length > 0) {
      return fail(`Track "${args.track_name}" was not created:\n${errors.map((e) => `- ${e}`).join('\n')}`);
    }

    // The folder is addressed by name, so it must exist exactly once and be a folder.
    const anchorName: string | undefined = body.insertion_point_track_name;
    const nestsInside = body.insertion_point_position === 'TIPoint_First' || body.insertion_point_position === 'TIPoint_Last';
    let anchor: any;
    if (anchorName) {
      const matches = (await fetchTracks(client)).filter((t) => t.name === anchorName);
      if (matches.length === 0) {
        return fail(`No track named "${anchorName}" exists.`);
      }
      if (matches.length > 1) {
        return fail(`${matches.length} tracks are named "${anchorName}". PTSL addresses the insertion point by name, so it is ambiguous; rename one first.`);
      }
      anchor = matches[0];
      if (nestsInside && !isFolderTrack(anchor)) {
        return fail(`"${anchorName}" is a ${anchor.type} track, not a folder, so a track cannot be created inside it.`);
      }
    }

    const response = await client.sendRequest(CommandId.CreateNewTracks, body);
    if (response.header?.status === 'Failed') {
      return ptslError(`Failed to create track "${args.track_name}"`, response);
    }

    const created: string[] = response.response_body?.created_track_names || [args.track_name];
    const createdIds: string[] = response.response_body?.created_track_ids || [];
    const lines = [`Created ${body.track_type} track: ${created.join(', ')}${createdIds.length ? ` (id ${createdIds.join(', ')})` : ''}`];
    lines.push(...notes.map((n) => `Note: ${n}`));

    // Pro Tools renames silently when the name is taken, including by an orphan playlist.
    if (created.length === 1 && created[0] !== body.track_name) {
      lines.push(
        `Note: the name "${body.track_name}" was not available, so Pro Tools named the track "${created[0]}". ` +
        'The name may be held by another track or by an alternate playlist kept from a deleted track ' +
        '(delete_tracks with keep_alternate_playlists: false avoids that). Address the track as ' +
        `"${created[0]}"${createdIds.length ? ' or by its id' : ''}.`
      );
    }

    // A Completed status does not prove nesting; only parent_folder_name does.
    if (anchorName) {
      const tracks = await fetchTracks(client);
      const createdTrack = tracks.find((t) => (createdIds.length ? createdIds.includes(t.id) : created.includes(t.name)));
      const actualParent = createdTrack?.parent_folder_name || '';
      if (!createdTrack) {
        lines.push('Could not find the new track in the track list to verify its placement.');
      } else if (nestsInside) {
        if (actualParent !== anchorName) {
          return fail(
            `${lines.join('\n')}\nBut it is NOT inside "${anchorName}" (parent folder: ${actualParent ? `"${actualParent}"` : 'none'}).`
          );
        }
        lines.push(`Verified inside folder "${anchorName}".`);
      } else {
        lines.push(`Parent folder: ${actualParent ? `"${actualParent}"` : 'none (top level)'}.`);
        if (isFolderTrack(anchor)) {
          lines.push(`"${anchorName}" is a folder: ${body.insertion_point_position} places the track beside it, not inside. Use parent_folder to nest.`);
        }
      }
    }

    return { content: [{ type: 'text', text: lines.join('\n') }] };
  } catch (error) {
    return { content: [{ type: 'text', text: `Error creating track: ${error}` }], isError: true };
  }
}

async function renameTrack(client: PTSLClient, args: any) {
  try {
    const fail = (text: string) => ({ content: [{ type: 'text', text }], isError: true });
    if (!args.new_name) {
      return fail('Provide new_name.');
    }
    if (!args.current_name && !args.track_id) {
      return fail('Provide current_name or track_id.');
    }

    // Resolve the track's id first, so it can be found again after the rename.
    const tracks = await fetchTracks(client);
    const matches = args.track_id
      ? tracks.filter((t) => t.id === args.track_id)
      : tracks.filter((t) => t.name === args.current_name);
    if (matches.length === 0) {
      return fail(args.track_id ? `No track has id ${args.track_id}.` : `No track named "${args.current_name}" exists.`);
    }
    if (matches.length > 1) {
      return fail(`${matches.length} tracks are named "${args.current_name}". Pass track_id to choose one.`);
    }
    const track = matches[0];

    // current_name is the form verified live; the name was checked to be unique above.
    const response = await client.sendRequest(CommandId.RenameTargetTrack, {
      current_name: track.name,
      new_name: args.new_name,
    });
    if (response.header?.status === 'Failed') {
      return ptslError(`Failed to rename track "${track.name}"`, response);
    }

    const renamed = track.id ? (await fetchTracks(client)).find((t) => t.id === track.id) : undefined;
    const lines = [`Renamed track "${track.name}" to "${renamed?.name ?? args.new_name}". Its target playlist was renamed with it.`];
    if (renamed && renamed.name !== args.new_name) {
      lines.push(`Note: Pro Tools applied "${renamed.name}", not "${args.new_name}" (the requested name was not available).`);
    }

    try {
      const playlists = await client.sendRequest(CommandId.GetTrackPlaylists, track.id ? { track_id: track.id } : { track_name: renamed?.name ?? args.new_name });
      const target = (playlists.response_body?.playlists || []).find((p: any) => p.is_target);
      if (target) {
        lines.push(`Target playlist is now "${target.playlist_name}".`);
      }
    } catch {
      // The rename succeeded; the playlist report is informational only.
    }
    if (track.id) {
      lines.push(`Track id (stable across renames): ${track.id}`);
    }

    return { content: [{ type: 'text', text: lines.join('\n') }] };
  } catch (error) {
    return { content: [{ type: 'text', text: `Error renaming track: ${error}` }], isError: true };
  }
}

async function deleteTracks(client: PTSLClient, args: any) {
  try {
    const trackNames: string[] | undefined = args.track_names;
    const trackIds: string[] | undefined = args.track_ids;
    if ((!trackNames || trackNames.length === 0) && (!trackIds || trackIds.length === 0)) {
      return { content: [{ type: 'text', text: 'Provide track_names or track_ids to delete.' }], isError: true };
    }
    const requestBody: any = {};
    if (trackNames?.length) requestBody.track_names = trackNames;
    if (trackIds?.length) requestBody.track_ids = trackIds;

    // Proto3 booleans default to false, so once the options object is sent every
    // flag must be explicit; unspecified ones take the non-destructive value.
    const optionGiven = ['keep_alternate_playlists', 'keep_folder_members', 'coalesce_automation'].some(
      (k) => typeof args[k] === 'boolean'
    );
    if (optionGiven) {
      requestBody.delete_track_behavior_options = {
        keep_folder_members: args.keep_folder_members ?? true,
        keep_alternate_playlists: args.keep_alternate_playlists ?? true,
        coalesce_automation: args.coalesce_automation ?? false,
      };
    }

    const response = await client.sendRequest(CommandId.DeleteTracks, requestBody);
    if (response.header?.status === 'Failed') {
      return ptslError('Failed to delete tracks', response);
    }

    const requested = trackNames?.length ? trackNames : trackIds || [];
    const lines = [`Deleted track(s): ${requested.join(', ')}`];
    const successCount = response.response_body?.success_count;
    if (typeof successCount === 'number' && successCount !== requested.length) {
      lines.push(`Note: Pro Tools reports ${successCount} of ${requested.length} deleted.`);
    }
    const keptPlaylists = requestBody.delete_track_behavior_options?.keep_alternate_playlists ?? true;
    if (keptPlaylists) {
      lines.push(
        'Alternate playlists were kept, and they keep their names: creating a track with one of these names again ' +
        'may get a different name (e.g. "Name 1"). Use keep_alternate_playlists: false if the names will be reused.'
      );
    }
    return { content: [{ type: 'text', text: lines.join('\n') }] };
  } catch (error) {
    return { content: [{ type: 'text', text: `Error deleting tracks: ${error}` }], isError: true };
  }
}

/**
 * Curated name -> 0-based palette index for the standard 69-colour track palette.
 * These are the established choices used consistently across sessions; this is a
 * FIXED lookup (not a fuzzy hue search) so named colors reproduce the exact same
 * track colors every time. For an arbitrary color, pass a hex string or color_index.
 */
const CURATED_COLORS: Record<string, number> = {
  red: 7,
  orange: 9,
  amber: 10,
  gold: 10,
  yellow: 11,
  green: 14,
  cyan: 18,
  teal: 18,
  lightblue: 19,
  blue: 21,
  purple: 26,
  violet: 26,
  magenta: 5,
  pink: 5,
};

/** Parse a palette hex string. Palette format is #AARRGGBB (alpha FIRST). */
function parseHex(hex: string): { r: number; g: number; b: number } | null {
  const s = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{8}$/.test(s)) {
    // AARRGGBB
    return { r: parseInt(s.slice(2, 4), 16), g: parseInt(s.slice(4, 6), 16), b: parseInt(s.slice(6, 8), 16) };
  }
  if (/^[0-9a-fA-F]{6}$/.test(s)) {
    // RRGGBB
    return { r: parseInt(s.slice(0, 2), 16), g: parseInt(s.slice(2, 4), 16), b: parseInt(s.slice(4, 6), 16) };
  }
  return null;
}

/** Approximate human hue label for an RGB triple. */
function hueName(r: number, g: number, b: number): string {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (d < 25) return max > 200 ? 'white' : max < 60 ? 'black' : 'grey';
  let h = 0;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h = h * 60;
  if (h < 0) h += 360;
  if (h < 15 || h >= 345) return 'red';
  if (h < 45) return 'orange';
  if (h < 70) return 'yellow';
  if (h < 170) return 'green';
  if (h < 200) return 'cyan';
  if (h < 255) return 'blue';
  if (h < 290) return 'purple';
  return 'magenta';
}

async function fetchPalette(client: PTSLClient, target: string): Promise<string[]> {
  const response = await client.sendRequest(CommandId.GetColorPalette, { color_palette_target: target });
  return response.response_body?.color_list || [];
}

/** The 1-based color_index of an exact palette colour, or null. */
export async function paletteIndex(client: PTSLClient, hex: string): Promise<number | null> {
  const index = (await fetchPalette(client, 'CPTarget_Tracks')).findIndex((c) => c.toLowerCase() === hex.toLowerCase());
  return index < 0 ? null : index + 1;
}

/** Resolve a curated name or hex string to a 1-based color_index, with a note on the match. Throws if it is neither. */
export async function resolveColor(client: PTSLClient, color: string): Promise<{ index: number; note: string }> {
  const key = color.trim().toLowerCase().replace(/\s+/g, '');
  if (key in CURATED_COLORS) {
    // 0-based palette -> 1-based color_index
    return { index: CURATED_COLORS[key] + 1, note: ` (curated "${key}" -> palette idx ${CURATED_COLORS[key]})` };
  }
  const target = parseHex(color);
  if (!target) {
    throw new Error(`Unknown color "${color}". Use a curated name (${Object.keys(CURATED_COLORS).join(', ')}), a hex string, or pass color_index directly.`);
  }
  const palette = await fetchPalette(client, 'CPTarget_Tracks');
  let best = -1, bestDist = Infinity;
  palette.forEach((hex, i) => {
    const c = parseHex(hex);
    if (!c) return;
    const dist = (c.r - target.r) ** 2 + (c.g - target.g) ** 2 + (c.b - target.b) ** 2;
    if (dist < bestDist) { bestDist = dist; best = i; }
  });
  if (best < 0) {
    throw new Error(`Could not match hex color "${color}" to the palette.`);
  }
  return { index: best + 1, note: ` (nearest palette idx ${best} = ${palette[best]} to hex ${color})` };
}

async function setTrackColor(client: PTSLClient, trackNames: string[], colorIndex?: number, color?: string) {
  try {
    if (!trackNames || trackNames.length === 0) {
      return { content: [{ type: 'text', text: 'Provide track_names to color.' }], isError: true };
    }

    let resolvedIndex = colorIndex;
    let note = '';

    // Only resolve `color` when color_index was not given (color_index wins, verbatim).
    if (resolvedIndex === undefined && color !== undefined) {
      ({ index: resolvedIndex, note } = await resolveColor(client, color));
    }

    if (resolvedIndex === undefined) {
      return { content: [{ type: 'text', text: 'Provide either color_index or color.' }], isError: true };
    }

    const response = await client.sendRequest(CommandId.SetTrackColor, {
      track_names: trackNames,
      color_index: resolvedIndex,
    });
    if (response.header?.status === 'Failed') {
      return ptslError('Failed to set track color', response);
    }
    return {
      content: [{ type: 'text', text: `Set color_index ${resolvedIndex}${note} on ${trackNames.length} track(s): ${trackNames.join(', ')}` }],
    };
  } catch (error) {
    return { content: [{ type: 'text', text: `Error setting track color: ${error}` }], isError: true };
  }
}

async function getColorPalette(client: PTSLClient, target?: string) {
  try {
    const palette = await fetchPalette(client, target || 'CPTarget_Tracks');
    const rows = palette.map((hex, i) => {
      const c = parseHex(hex);
      const rgb = c ? `rgb(${c.r},${c.g},${c.b})` : '?';
      const hue = c ? hueName(c.r, c.g, c.b) : '?';
      return `color_index ${i + 1} (palette ${i}): ${hex}  ${rgb}  ~${hue}`;
    });
    return {
      content: [{ type: 'text', text: `**Color Palette** (${palette.length} colors)\nPass \`color_index\` to set_track_color (already +1 adjusted below).\n\n${rows.join('\n')}` }],
    };
  } catch (error) {
    return { content: [{ type: 'text', text: `Error getting color palette: ${error}` }], isError: true };
  }
}

async function setTrackHeight(client: PTSLClient, trackNames: string[], height: string) {
  try {
    const response = await client.sendRequest(CommandId.SetTrackHeight, { track_names: trackNames, height });
    if (response.header?.status === 'Failed') {
      return ptslError('Failed to set track height', response);
    }
    return { content: [{ type: 'text', text: `Set height ${height} on ${trackNames.length} track(s): ${trackNames.join(', ')}` }] };
  } catch (error) {
    return { content: [{ type: 'text', text: `Error setting track height: ${error}` }], isError: true };
  }
}

/** The signal path ids an output is described by: explicit ids, a bus whose id is known by name, or another track's output. */
export async function resolveOutput(
  client: PTSLClient, output: { signalpath_ids?: string[]; bus_name?: string; like_track?: string }
): Promise<string[]> {
  const given = [output.signalpath_ids?.length, output.bus_name, output.like_track].filter(Boolean).length;
  if (given !== 1) {
    throw new Error('Provide exactly one of signalpath_ids, bus_name or like_track.');
  }
  if (output.bus_name) return [(await rememberedBus(client, output.bus_name)).id];
  if (output.like_track) {
    const matches = (await fetchTracks(client)).filter((t) => t.name === output.like_track);
    if (matches.length !== 1) throw new Error(`${matches.length || 'No'} track${matches.length === 1 ? '' : 's'} named "${output.like_track}".`);
    const ids = await trackOutput(client, matches[0].id);
    if (ids.length === 0) throw new Error(`"${output.like_track}" has no main output to copy.`);
    return ids;
  }
  return output.signalpath_ids!;
}

/** Give tracks a main output. One given by bus name is checked, and taken back if another bus comes into use; see prepareBuses. */
export async function assignOutput(
  client: PTSLClient, trackNames: string[], output: { signalpath_ids?: string[]; bus_name?: string; like_track?: string }
): Promise<void> {
  const ids = await resolveOutput(client, output);
  const before: { id: string; name: string; output: string[] }[] = [];
  let usedBefore: string[] = [];
  if (output.bus_name) {
    usedBefore = await sourceNames(client, 'EMSType_Bus');
    for (const track of (await fetchTracks(client)).filter((t) => trackNames.includes(t.name))) {
      before.push({ id: track.id, name: track.name, output: await trackOutput(client, track.id) });
    }
  }
  await sendStep(client, 'SetTrackMainOutputAssignments', CommandId.SetTrackMainOutputAssignments, { track_names: trackNames, signalpath_ids: ids });
  if (!output.bus_name) return;
  let inUse: string[];
  try {
    inUse = await sourceNames(client, 'EMSType_Bus');
  } catch (error) {
    throw new Error(`The outputs were changed, but could not be checked against bus "${output.bus_name}": ${errorText(error)}`);
  }
  // A bus in use from before brings up no names; names that appear then belong to another one.
  const surprise = usedBefore.includes(output.bus_name) && inUse.some((n) => !usedBefore.includes(n));
  if (inUse.includes(output.bus_name) && !surprise) return;

  const stuck: string[] = [];
  for (const track of before) {
    try {
      await (track.output.length
        ? sendStep(client, 'Restoring the output', CommandId.SetTrackMainOutputAssignments, { track_ids: [track.id], signalpath_ids: track.output })
        : sendStep(client, 'Restoring the output', CommandId.ClearTrackMainOutputAssignments, { track_ids: [track.id] }));
    } catch (error) {
      stuck.push(`"${track.name}" (${errorText(error)})`);
    }
  }
  const outcome = stuck.length ? `These tracks could not be put back and have the wrong output: ${stuck.join(', ')}.` : 'The outputs were put back.';
  await forgetBus(client, output.bus_name).catch(() => undefined);
  throw new Error(`Bus "${output.bus_name}" is not where it was, so its name or id has changed. ${outcome}`);
}

async function routeTrackOutput(client: PTSLClient, args: any) {
  const action: string = args.action;
  const trackNames: string[] = args.track_names;
  try {
    if (action === 'get') {
      // GetTrackMainOutputAssignments takes only track_ids; a track_names field is silently ignored.
      const tracks = await fetchTracks(client);
      const missing = trackNames.filter((name) => !tracks.some((t) => t.name === name));
      if (missing.length > 0) {
        return { content: [{ type: 'text', text: `No track named ${missing.map((n) => `"${n}"`).join(', ')} exists.` }], isError: true };
      }
      const trackIds = tracks.filter((t) => trackNames.includes(t.name)).map((t) => t.id);
      const response = await client.sendRequest(CommandId.GetTrackMainOutputAssignments, { track_ids: trackIds });
      if (response.header?.status === 'Failed') return ptslError('Failed to get output assignments', response);
      return { content: [{ type: 'text', text: `Output assignments:\n\`\`\`json\n${JSON.stringify(response.response_body || {}, null, 2)}\n\`\`\`` }] };
    }
    if (action === 'clear') {
      const response = await client.sendRequest(CommandId.ClearTrackMainOutputAssignments, { track_names: trackNames });
      if (response.header?.status === 'Failed') return ptslError('Failed to clear output assignments', response);
      return { content: [{ type: 'text', text: `Cleared output on ${trackNames.length} track(s): ${trackNames.join(', ')}` }] };
    }
    if (action === 'assign') {
      const { missing, problems } = await prepareBuses(client, args.bus_name && !args.like_track && !args.signalpath_ids?.length ? [args.bus_name] : []);
      if (missing.size) throw new Error([...missing.values(), ...problems].join(' '));
      await assignOutput(client, trackNames, args);
      if (problems.length) return { content: [{ type: 'text', text: `Assigned output on ${trackNames.join(', ')}. Problem: ${problems.join(' ')}` }], isError: true };
      return { content: [{ type: 'text', text: `Assigned output on ${trackNames.length} track(s): ${trackNames.join(', ')}` }] };
    }
    return { content: [{ type: 'text', text: `Unknown action "${action}". Use get, assign, or clear.` }], isError: true };
  } catch (error) {
    return { content: [{ type: 'text', text: `Error routing track output: ${error}` }], isError: true };
  }
}
