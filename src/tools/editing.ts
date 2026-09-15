import { PTSLClient } from '../grpc/client.js';
import { CommandId, PermissionGroup } from '../grpc/commands.js';

/**
 * Editing operation MCP tools
 *
 * These tools work with timeline selections and selected tracks to perform
 * standard editing operations like cut, copy, paste, and clear.
 */

export const editingTools = [
  {
    name: 'set_timeline_selection',
    description: 'Set the timeline selection (in/out points) for editing operations. Times can be in samples, timecode, or other formats.',
    inputSchema: {
      type: 'object',
      properties: {
        in_time: {
          type: 'string',
          description: 'Start time of selection (e.g., "0", "1000000" for samples, "00:00:10:00" for timecode)',
        },
        out_time: {
          type: 'string',
          description: 'End time of selection (e.g., "5000000" for samples, "00:00:20:00" for timecode)',
        },
      },
      required: ['in_time', 'out_time'],
    },
  },
  {
    name: 'get_timeline_selection',
    description: 'Get the current timeline selection (in/out points)',
    inputSchema: {
      type: 'object',
      properties: {
        location_type: {
          type: 'string',
          description: 'Time format to return: "TLType_Samples", "TLType_TimeCode", "TLType_MinSecs", etc. Defaults to TLType_Samples',
          default: 'TLType_Samples',
        },
      },
    },
  },
  {
    name: 'cut',
    description: 'Cut the selected content on selected tracks within the timeline selection. Use select_tracks and set_timeline_selection first.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'copy',
    description: 'Copy the selected content on selected tracks within the timeline selection. Use select_tracks and set_timeline_selection first.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'paste',
    description: 'Paste previously copied/cut content at the current timeline position on selected tracks.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'clear',
    description: 'Clear (delete) the selected content on selected tracks within the timeline selection without copying to clipboard.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'create_fade',
    description:
      'Create a fade in, fade out or crossfade on specific tracks over a sample range, using a fade preset. ' +
      'Fades follow the EDIT selection, not the track selection, so with "Link Track and Edit Selection" off a plain select-then-fade lands on whatever track was last edited while reporting success. ' +
      'This tool turns that link on, selects exactly these tracks, sets the range, creates the fade, and restores your link setting. ' +
      'For fade_in/fade_out on a butted edit it starts the selection one sample inside the clip, which gives a plain fade instead of a crossfade. ' +
      'Verify the result with get_session_info_text.',
    inputSchema: {
      type: 'object',
      properties: {
        track_names: { type: 'array', items: { type: 'string' }, description: 'Tracks to fade' },
        kind: {
          type: 'string',
          enum: ['fade_in', 'fade_out', 'crossfade'],
          description: 'fade_in: start is the clip start. fade_out: end is the clip end. crossfade: the range spans the edit.',
        },
        start: { type: 'string', description: 'Range start, in samples' },
        end: { type: 'string', description: 'Range end, in samples' },
        fade_preset_name: {
          type: 'string',
          description: 'Fade preset to apply. Omit to use the settings last used in the Fades dialog.',
        },
        auto_adjust_bounds: {
          type: 'boolean',
          description: 'Let Pro Tools adjust the fade bounds to the clip (default: true). Keeps a one-sample offset fade at full length.',
        },
      },
      required: ['track_names', 'kind', 'start', 'end'],
    },
  },
  {
    name: 'undo',
    description: 'Undo the last editing operation',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'redo',
    description: 'Redo the last undone operation',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
];

export async function handleEditingTool(
  toolName: string,
  args: any,
  client: PTSLClient
): Promise<any> {
  switch (toolName) {
    case 'set_timeline_selection':
      return await setTimelineSelection(client, args.in_time, args.out_time);
    case 'get_timeline_selection':
      return await getTimelineSelection(client, args.location_type || 'TLType_Samples');
    case 'cut':
      return await performEdit(client, CommandId.Cut, 'Cut');
    case 'copy':
      return await performEdit(client, CommandId.Copy, 'Copy');
    case 'paste':
      return await performEdit(client, CommandId.Paste, 'Paste');
    case 'clear':
      return await performEdit(client, CommandId.Clear, 'Clear');
    case 'create_fade':
      return await createFade(client, args);
    case 'undo':
      return await performEdit(client, CommandId.Undo, 'Undo');
    case 'redo':
      return await performEdit(client, CommandId.Redo, 'Redo');
    default:
      throw new Error(`Unknown editing tool: ${toolName}`);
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
async function setTimelineSelection(client: PTSLClient, inTime: string, outTime: string) {
  try {
    const response = await client.sendRequest(CommandId.SetTimelineSelection, {
      in_time: inTime,
      out_time: outTime,
    });

    if (response.header?.status === 'Failed') {
      const errorJson = response.response_error_json || '{}';
      const errorData = JSON.parse(errorJson);
      const errorMessages = errorData.errors?.map((e: any) => e.command_error_message).join(', ') || 'Unknown error';

      return {
        content: [
          {
            type: 'text',
            text: `Failed to set timeline selection: ${errorMessages}`,
          },
        ],
        isError: true,
      };
    }

    return {
      content: [
        {
          type: 'text',
          text: `**Timeline Selection Set**\n\nIn: ${inTime}\nOut: ${outTime}\n\nYou can now perform editing operations (cut, copy, clear) on the selected tracks within this range.`,
        },
      ],
    };
  } catch (error) {
    return {
      content: [
        {
          type: 'text',
          text: `Error setting timeline selection: ${error}`,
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
 *     "in_time": "0",
 *     "out_time": "48000",
 *     "play_start_marker_time": "0"
 *   }
 * }
 */
async function getTimelineSelection(client: PTSLClient, locationType: string) {
  try {
    const response = await client.sendRequest(CommandId.GetTimelineSelection, {
      location_type: locationType,
    });

    if (response.header?.status === 'Failed') {
      const errorJson = response.response_error_json || '{}';
      const errorData = JSON.parse(errorJson);
      const errorMessages = errorData.errors?.map((e: any) => e.command_error_message).join(', ') || 'Unknown error';

      return {
        content: [
          {
            type: 'text',
            text: `Failed to get timeline selection: ${errorMessages}`,
          },
        ],
        isError: true,
      };
    }

    const selection = response.response_body || {};
    const inTime = selection.in_time || 'Unknown';
    const outTime = selection.out_time || 'Unknown';
    const playStartTime = selection.play_start_marker_time || 'N/A';

    return {
      content: [
        {
          type: 'text',
          text: `**Timeline Selection**\n\n` +
                `In Point: ${inTime}\n` +
                `Out Point: ${outTime}\n` +
                `Play Start: ${playStartTime}\n` +
                `Format: ${locationType}`,
        },
      ],
    };
  } catch (error) {
    return {
      content: [
        {
          type: 'text',
          text: `Error getting timeline selection: ${error}`,
        },
      ],
      isError: true,
    };
  }
}

/** Send a request and throw if Pro Tools reports failure, labelled with the step. */
async function sendStep(client: PTSLClient, step: string, commandId: number, body: any = {}): Promise<any> {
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

/**
 * Fade creation over PTSL, made reliable:
 * 1. Link track and edit selection (restored afterwards), because
 *    CreateFadesBasedOnPreset acts on the edit selection.
 * 2. Replace the track selection with exactly the requested tracks.
 * 3. Select the range (one sample inside a butted edit for a plain fade), then fade.
 */
async function createFade(client: PTSLClient, args: any) {
  const fail = (text: string) => ({ content: [{ type: 'text', text }], isError: true });

  const trackNames: string[] = args.track_names || [];
  if (trackNames.length === 0) {
    return fail('Provide track_names.');
  }
  if (!['fade_in', 'fade_out', 'crossfade'].includes(args.kind)) {
    return fail('kind must be fade_in, fade_out or crossfade.');
  }
  const isSamples = (v: unknown) => /^\d+$/.test(String(v ?? '').trim());
  if (!isSamples(args.start) || !isSamples(args.end)) {
    return fail('start and end must be whole sample positions (e.g. "48000").');
  }
  let inTime = BigInt(String(args.start).trim());
  let outTime = BigInt(String(args.end).trim());
  if (args.kind === 'fade_in') inTime += 1n;
  if (args.kind === 'fade_out') outTime -= 1n;
  if (outTime <= inTime) {
    return fail(`The range ${args.start}–${args.end} is too short for a ${args.kind}.`);
  }

  // Fail before touching the user's selection or options if the fade itself would be refused.
  if (!client.isPermissionGroupAllowed(PermissionGroup.EDITING)) {
    return fail(
      "Permission denied: creating fades requires the 'editing' permission group. " +
      'Set ALLOW_WRITES=editing (or add it to the existing list) to enable it.'
    );
  }

  let originalOptions: any = null;
  let linkChanged = false;
  const lines: string[] = [];
  try {
    const optionsResponse = await sendStep(client, 'GetEditModeOptions', CommandId.GetEditModeOptions);
    originalOptions = optionsResponse.response_body?.edit_mode_options;
    if (!originalOptions || typeof originalOptions !== 'object') {
      return fail('Could not read the edit mode options, so the track/edit selection link cannot be set safely. No fade was created.');
    }
    if (!originalOptions.link_track_and_edit_selection) {
      // Send the full options object: omitted booleans would be reset to false.
      await sendStep(client, 'SetEditModeOptions', CommandId.SetEditModeOptions, {
        edit_mode_options: { ...originalOptions, link_track_and_edit_selection: true },
      });
      linkChanged = true;
    }

    await sendStep(client, 'SelectTracksByName', CommandId.SelectTracksByName, {
      track_names: trackNames,
      selection_mode: 'SMode_Replace',
    });
    await sendStep(client, 'SetTimelineSelection', CommandId.SetTimelineSelection, {
      in_time: inTime.toString(),
      out_time: outTime.toString(),
      location_type: 'TLType_Samples',
    });

    const fadeBody: any = { auto_adjust_bounds: args.auto_adjust_bounds ?? true };
    if (args.fade_preset_name) {
      fadeBody.fade_preset_name = args.fade_preset_name;
    }
    await sendStep(client, 'CreateFadesBasedOnPreset', CommandId.CreateFadesBasedOnPreset, fadeBody);

    lines.push(
      `Created ${args.kind.replace('_', ' ')} on ${trackNames.join(', ')} over samples ${inTime}–${outTime}` +
      `${args.fade_preset_name ? ` with preset "${args.fade_preset_name}"` : ' with the last-used fade settings'}.`
    );
    if (inTime.toString() !== String(args.start).trim() || outTime.toString() !== String(args.end).trim()) {
      lines.push('The selection was offset by one sample from the requested edge, so a butted edit gets a plain fade rather than a crossfade.');
    }
    lines.push('Pro Tools reports success even when a fade lands elsewhere; check with get_session_info_text.');
  } catch (error) {
    lines.push(`Error creating fade: ${error}`);
    return fail((await restoreLink(client, originalOptions, linkChanged, lines)).join('\n'));
  }

  return { content: [{ type: 'text', text: (await restoreLink(client, originalOptions, linkChanged, lines)).join('\n') }] };
}

/** Put the user's "Link Track and Edit Selection" setting back if create_fade changed it. */
async function restoreLink(client: PTSLClient, originalOptions: any, linkChanged: boolean, lines: string[]): Promise<string[]> {
  if (!linkChanged) {
    return lines;
  }
  try {
    await sendStep(client, 'SetEditModeOptions', CommandId.SetEditModeOptions, { edit_mode_options: originalOptions });
    lines.push('Restored "Link Track and Edit Selection" to off.');
  } catch (error) {
    lines.push(`Warning: could not restore "Link Track and Edit Selection" to off (${error}). It is still on.`);
  }
  return lines;
}

/**
 * Sample PTSL response (success):
 * {
 *   "header": {
 *     "status": "Completed"
 *   }
 * }
 */
async function performEdit(client: PTSLClient, commandId: number, commandName: string) {
  try {
    const response = await client.sendRequest(commandId);

    if (response.header?.status === 'Failed') {
      const errorJson = response.response_error_json || '{}';
      const errorData = JSON.parse(errorJson);
      const errorMessages = errorData.errors?.map((e: any) => e.command_error_message).join(', ') || 'Unknown error';

      return {
        content: [
          {
            type: 'text',
            text: `**${commandName} Failed**\n\n${errorMessages}\n\n` +
                  `**Tip:** Ensure you have:\n` +
                  `1. Selected tracks using select_tracks\n` +
                  `2. Set timeline selection using set_timeline_selection (for cut/copy/clear)\n` +
                  `3. Content in clipboard (for paste)`,
          },
        ],
        isError: true,
      };
    }

    return {
      content: [
        {
          type: 'text',
          text: `**${commandName} Successful**\n\nOperation completed on selected tracks within the timeline selection.`,
        },
      ],
    };
  } catch (error) {
    return {
      content: [
        {
          type: 'text',
          text: `Error performing ${commandName}: ${error}`,
        },
      ],
      isError: true,
    };
  }
}
