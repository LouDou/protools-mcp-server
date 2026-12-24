import { PTSLClient } from '../grpc/client.js';
import { CommandId } from '../grpc/commands.js';
import { getTimelineCacheStats, refreshProToolsIndex } from './timeline.js';

/**
 * Session management MCP tools
 */

export const sessionTools = [
  {
    name: 'get_session_info',
    description: 'Get information about the current Pro Tools session (name, path, sample rate)',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'get_session_overview',
    description:
      'Get comprehensive overview of the Pro Tools session including format details, tracks, ' +
      'transport state, edit mode, and timeline index status. This is the best tool to understand ' +
      'the complete state of the session at a glance.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'save_session',
    description: 'Save the current Pro Tools session',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'get_session_length',
    description: 'Get the session length (duration from start to the end of the last content)',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'get_session_info_text',
    description:
      'Get Pro Tools\' "Session Info as Text" report as a string: every track, every clip with start/end/duration per channel, ' +
      'plus files, clip list, plugins and markers. The most complete way to verify session contents after building or editing it. ' +
      'Read-only: nothing is written to disk. Audio tracks only — MIDI clips are not included.',
    inputSchema: {
      type: 'object',
      properties: {
        location_type: {
          type: 'string',
          description: 'Time format for clip positions. Defaults to TLType_Samples (exact, unambiguous).',
          enum: ['TLType_Samples', 'TLType_TimeCode', 'TLType_BarsBeats', 'TLType_MinSecs', 'TLType_FeetFrames'],
        },
        selected_tracks_only: {
          type: 'boolean',
          description: 'Only report the selected tracks (default: false, all tracks).',
        },
        include_file_list: { type: 'boolean', description: 'Include the audio file list (default: false).' },
        include_clip_list: { type: 'boolean', description: 'Include the clip list (default: false).' },
        include_markers: { type: 'boolean', description: 'Include markers (default: true).' },
        include_plugin_list: { type: 'boolean', description: 'Include the plugin list (default: false).' },
        include_track_edls: { type: 'boolean', description: 'Include per-track clip listings (default: true).' },
        max_length: {
          type: 'number',
          description: 'Truncate the report to this many characters (default: 200000).',
        },
      },
    },
  },
];

export async function handleSessionTool(
  toolName: string,
  args: any,
  client: PTSLClient
): Promise<any> {
  switch (toolName) {
    case 'get_session_info':
      return await getSessionInfo(client);
    case 'get_session_overview':
      return await getSessionOverview(client);
    case 'save_session':
      return await saveSession(client);
    case 'get_session_length':
      return await getSessionLength(client);
    case 'get_session_info_text':
      return await getSessionInfoText(client, args);
    default:
      throw new Error(`Unknown session tool: ${toolName}`);
  }
}

/**
 * Sample PTSL responses:
 *
 * GetSessionName:
 * {
 *   "response_body": {
 *     "session_name": "Assign 1_SteveKrulewitz"
 *   }
 * }
 *
 * GetSessionPath:
 * {
 *   "response_body": {
 *     "session_path": {
 *       "path": "/Users/user/Documents/Pro Tools/Sessions/MySession.ptx",
 *       "info": {
 *         "is_online": true
 *       }
 *     }
 *   }
 * }
 *
 * GetSessionSampleRate:
 * {
 *   "response_body": {
 *     "sample_rate": "SR_48000"
 *   }
 * }
 */
async function getSessionInfo(client: PTSLClient) {
  try {
    const opening = client.getOpening();
    // Get session name
    const nameResponse = await client.sendRequest(CommandId.GetSessionName);
    const pathResponse = await client.sendRequest(CommandId.GetSessionPath);
    const sampleRateResponse = await client.sendRequest(CommandId.GetSessionSampleRate);

    // The caller sees which session this is, so writes are allowed again after a reset.
    if (nameResponse.response_body?.session_name) client.confirmSession(nameResponse.response_body.session_name, opening);

    const sessionInfo = {
      name: nameResponse.response_body?.session_name || 'Unknown',
      path: pathResponse.response_body?.session_path?.path || 'Unknown',
      is_online: pathResponse.response_body?.session_path?.info?.is_online || false,
      sample_rate: sampleRateResponse.response_body?.sample_rate || 'Unknown',
    };

    return {
      content: [
        {
          type: 'text',
          text: `**Pro Tools Session Info**\n\n` +
                `Name: ${sessionInfo.name}\n` +
                `Path: ${sessionInfo.path}\n` +
                `Online: ${sessionInfo.is_online}\n` +
                `Sample Rate: ${sessionInfo.sample_rate}`,
        },
      ],
    };
  } catch (error) {
    return {
      content: [
        {
          type: 'text',
          text: `Error getting session info: ${error}`,
        },
      ],
      isError: true,
    };
  }
}

/**
 * Get comprehensive session overview
 */
async function getSessionOverview(client: PTSLClient) {
  try {
    // Auto-refresh timeline cache if not initialized
    if (!getTimelineCacheStats()) {
      await refreshProToolsIndex(client);
    }

    // Gather all session information in parallel
    const opening = client.getOpening();
    const [
      nameResponse,
      pathResponse,
      sampleRateResponse,
      bitDepthResponse,
      timecodeRateResponse,
      startTimeResponse,
      lengthResponse,
      counterFormatResponse,
      transportStateResponse,
      editModeResponse,
      editToolResponse,
      trackListResponse,
    ] = await Promise.all([
      client.sendRequest(CommandId.GetSessionName),
      client.sendRequest(CommandId.GetSessionPath),
      client.sendRequest(CommandId.GetSessionSampleRate),
      client.sendRequest(CommandId.GetSessionBitDepth),
      client.sendRequest(CommandId.GetSessionTimeCodeRate),
      client.sendRequest(CommandId.GetSessionStartTime),
      client.sendRequest(CommandId.GetSessionLength),
      client.sendRequest(CommandId.GetMainCounterFormat),
      client.sendRequest(CommandId.GetTransportState),
      client.sendRequest(CommandId.GetEditMode),
      client.sendRequest(CommandId.GetEditTool),
      client.sendRequest(CommandId.GetTrackList),
    ]);

    // The caller sees which session this is, so writes are allowed again after a reset.
    if (nameResponse.response_body?.session_name) client.confirmSession(nameResponse.response_body.session_name, opening);

    // Parse responses
    const sessionName = nameResponse.response_body?.session_name || 'Unknown';
    const sessionPath = pathResponse.response_body?.session_path?.path || 'Unknown';
    const isOnline = pathResponse.response_body?.session_path?.info?.is_online || false;
    const sampleRate = sampleRateResponse.response_body?.sample_rate || 'Unknown';
    const bitDepth = bitDepthResponse.response_body?.current_setting || 'Unknown';
    const timecodeRate = timecodeRateResponse.response_body?.current_setting || 'Unknown';
    const startTime = startTimeResponse.response_body?.session_start_time || 'Unknown';
    const sessionLength = lengthResponse.response_body?.session_length || 'Unknown';
    const counterFormat = counterFormatResponse.response_body?.current_setting || 'Unknown';
    const transportState = transportStateResponse.response_body?.current_setting || 'Unknown';
    const editMode = editModeResponse.response_body?.current_setting || 'Unknown';
    const editTool = editToolResponse.response_body?.current_setting || 'Unknown';

    // Analyze tracks
    const tracks = trackListResponse.response_body?.track_list || [];
    const tracksByType: { [key: string]: number } = {};
    tracks.forEach((track: any) => {
      const type = track.type || 'Unknown';
      tracksByType[type] = (tracksByType[type] || 0) + 1;
    });

    const trackSummary = Object.entries(tracksByType)
      .map(([type, count]) => `  - ${type}: ${count}`)
      .join('\n');

    // Get timeline cache stats if available
    const cacheStats = getTimelineCacheStats();
    const timelineSection = cacheStats
      ? `## Timeline Index
- **Total Tracks**: ${cacheStats.totalTracks}
- **Total Clips**: ${cacheStats.totalClips}
- **Last Synced**: ${cacheStats.lastSync.toISOString()}

`
      : `## Timeline Index
- **Status**: Not initialized
- *Run refresh_pro_tools_index to build the timeline cache*

`;

    // Format output
    const overview = `# Pro Tools Session Overview

## Session Details
- **Name**: ${sessionName}
- **Path**: ${sessionPath}
- **Status**: ${isOnline ? 'Online' : 'Offline'}

## Audio Format
- **Sample Rate**: ${sampleRate}
- **Bit Depth**: ${bitDepth}
- **Timecode Rate**: ${timecodeRate}
- **Start Time**: ${startTime}
- **Session Length**: ${sessionLength}

## Current State
- **Transport**: ${transportState}
- **Edit Mode**: ${editMode}
- **Edit Tool**: ${editTool}
- **Counter Format**: ${counterFormat}

## Tracks (Total: ${tracks.length})
${trackSummary || '  No tracks'}

${timelineSection}---
*Use refresh_pro_tools_index to update the timeline cache*
`;

    return {
      content: [
        {
          type: 'text',
          text: overview,
        },
      ],
    };
  } catch (error) {
    return {
      content: [
        {
          type: 'text',
          text: `Error getting session overview: ${error}`,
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
async function saveSession(client: PTSLClient) {
  try {
    const response = await client.sendRequest(CommandId.SaveSession);

    // Check if Pro Tools command failed
    if (response.header?.status === 'Failed') {
      const errorJson = response.response_error_json || '{}';
      const errorData = JSON.parse(errorJson);
      const errorMessages = errorData.errors?.map((e: any) => e.command_error_message).join(', ') || 'Unknown error';

      return {
        content: [
          {
            type: 'text',
            text: `Failed to save session: ${errorMessages}`,
          },
        ],
        isError: true,
      };
    }

    return {
      content: [
        {
          type: 'text',
          text: 'Session saved successfully',
        },
      ],
    };
  } catch (error) {
    return {
      content: [
        {
          type: 'text',
          text: `Error saving session: ${error}`,
        },
      ],
      isError: true,
    };
  }
}

/**
 * Sample PTSL response:
 * {
 *   "response_body": {
 *     "session_length": "24:00:00:00"
 *   }
 * }
 */
async function getSessionLength(client: PTSLClient) {
  try {
    const response = await client.sendRequest(CommandId.GetSessionLength);

    // Check if Pro Tools command failed
    if (response.header?.status === 'Failed') {
      const errorJson = response.response_error_json || '{}';
      const errorData = JSON.parse(errorJson);
      const errorMessages = errorData.errors?.map((e: any) => e.command_error_message).join(', ') || 'Unknown error';

      return {
        content: [
          {
            type: 'text',
            text: `Failed to get session length: ${errorMessages}`,
          },
        ],
        isError: true,
      };
    }

    const sessionLength = response.response_body?.session_length || 'Unknown';

    return {
      content: [
        {
          type: 'text',
          text: `**Session Length**\n\n${sessionLength}\n\nNote: This represents the end of the last content in the session across all tracks.`,
        },
      ],
    };
  } catch (error) {
    return {
      content: [
        {
          type: 'text',
          text: `Error getting session length: ${error}`,
        },
      ],
      isError: true,
    };
  }
}

/**
 * Sample PTSL response (output_type ESIOType_String):
 * {
 *   "response_body": {
 *     "session_info": "SESSION NAME:\tMySession\n..."
 *   }
 * }
 */
async function getSessionInfoText(client: PTSLClient, args: any) {
  try {
    const response = await client.sendRequest(CommandId.ExportSessionInfoAsText, {
      include_file_list: args.include_file_list ?? false,
      include_clip_list: args.include_clip_list ?? false,
      include_markers: args.include_markers ?? true,
      include_plugin_list: args.include_plugin_list ?? false,
      include_track_edls: args.include_track_edls ?? true,
      show_sub_frames: false,
      include_user_timestamps: false,
      track_list_type: args.selected_tracks_only ? 'TListType_SelectedTracksOnly' : 'TListType_AllTracks',
      fade_handling_type: 'FHType_ShowCrossfades',
      location_type: args.location_type || 'TLType_Samples',
      text_as_file_format: 'TFFormat_UTF8',
      output_type: 'ESIOType_String',
    });

    if (response.header?.status === 'Failed') {
      const errorJson = response.response_error_json || '{}';
      const errorData = JSON.parse(errorJson);
      const errorMessages = errorData.errors?.map((e: any) => e.command_error_message).join(', ') || 'Unknown error';
      return { content: [{ type: 'text', text: `Failed to get session info text: ${errorMessages}` }], isError: true };
    }

    const report: string = response.response_body?.session_info || '';
    const maxLength = args.max_length > 0 ? args.max_length : 200000;
    const text = report.length > maxLength
      ? `${report.slice(0, maxLength)}\n\n[Truncated at ${maxLength} of ${report.length} characters. Narrow with selected_tracks_only or the include_* options, or raise max_length.]`
      : report;

    return { content: [{ type: 'text', text: text || '(Pro Tools returned an empty report)' }] };
  } catch (error) {
    return { content: [{ type: 'text', text: `Error getting session info text: ${error}` }], isError: true };
  }
}
