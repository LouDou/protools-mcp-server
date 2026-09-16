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
    description: 'Cut the content in the edit selection. With track_names and start/end it selects exactly those tracks and that range first, linking track and edit selection for the duration (without the link, Pro Tools acts on wherever the edit selection last was, and still reports success). Without them it acts on the current edit selection.',
    inputSchema: {
      type: 'object',
      properties: {
        track_names: { type: 'array', items: { type: 'string' }, description: 'Optional: run on exactly these tracks. Needs start (and end).' },
        start: { type: 'string', description: 'Optional: range start (samples, or any format set_timeline_selection accepts)' },
        end: { type: 'string', description: 'Optional: range end' },
      },
    },
  },
  {
    name: 'copy',
    description: 'Copy the content in the edit selection. With track_names and start/end it selects exactly those tracks and that range first, linking track and edit selection for the duration (without the link, Pro Tools acts on wherever the edit selection last was, and still reports success). Without them it acts on the current edit selection.',
    inputSchema: {
      type: 'object',
      properties: {
        track_names: { type: 'array', items: { type: 'string' }, description: 'Optional: run on exactly these tracks. Needs start (and end).' },
        start: { type: 'string', description: 'Optional: range start (samples, or any format set_timeline_selection accepts)' },
        end: { type: 'string', description: 'Optional: range end' },
      },
    },
  },
  {
    name: 'paste',
    description: 'Paste previously copied/cut content at the edit selection. With track_names and start/end it selects exactly those tracks and that range first, linking track and edit selection for the duration (without the link, Pro Tools acts on wherever the edit selection last was, and still reports success). Without them it acts on the current edit selection. For paste, end defaults to start (an insertion point).',
    inputSchema: {
      type: 'object',
      properties: {
        track_names: { type: 'array', items: { type: 'string' }, description: 'Optional: run on exactly these tracks. Needs start (and end).' },
        start: { type: 'string', description: 'Optional: range start (samples, or any format set_timeline_selection accepts)' },
        end: { type: 'string', description: 'Optional: range end' },
      },
    },
  },
  {
    name: 'clear',
    description: 'Clear (delete) the content in the edit selection without copying it to the clipboard. With track_names and start/end it selects exactly those tracks and that range first, linking track and edit selection for the duration (without the link, Pro Tools acts on wherever the edit selection last was, and still reports success). Without them it acts on the current edit selection.',
    inputSchema: {
      type: 'object',
      properties: {
        track_names: { type: 'array', items: { type: 'string' }, description: 'Optional: run on exactly these tracks. Needs start (and end).' },
        start: { type: 'string', description: 'Optional: range start (samples, or any format set_timeline_selection accepts)' },
        end: { type: 'string', description: 'Optional: range end' },
      },
    },
  },
  {
    name: 'create_fade',
    description:
      'Create a fade in, fade out or crossfade on specific tracks over a sample range, using a fade preset. ' +
      'Fades follow the EDIT selection, not the track selection, so with "Link Track and Edit Selection" off a plain select-then-fade lands on whatever track was last edited while reporting success. ' +
      'This tool turns that link on, selects exactly these tracks, sets the range, creates the fade, and restores your link setting. ' +
      'For fade_in/fade_out on a butted edit it starts the selection one sample inside the clip, which gives a plain fade instead of a crossfade. ' +
      'It compares the tracks\' clip listing before and after, and reports an error if nothing changed: over an edit-locked clip Pro Tools returns success and makes no fade.',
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
    name: 'group_clips',
    description:
      'Make the clips on specific tracks within a sample range into a clip group. ' +
      'GroupClips acts on the EDIT selection, so, as for create_fade, this turns "Link Track and Edit Selection" on, selects exactly these tracks and the range, groups, and restores your link setting. ' +
      'It confirms the group from the session text, where it appears as a "<track>.grp" row spanning the range, and reports an error if nothing changed.',
    inputSchema: {
      type: 'object',
      properties: {
        track_names: { type: 'array', items: { type: 'string' }, description: 'Tracks whose clips to group' },
        start: { type: 'string', description: 'Range start, in samples' },
        end: { type: 'string', description: 'Range end, in samples' },
      },
      required: ['track_names', 'start', 'end'],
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
      return await clipboardEdit(client, args, CommandId.Cut, 'Cut', PermissionGroup.CLIPBOARD);
    case 'copy':
      return await clipboardEdit(client, args, CommandId.Copy, 'Copy', null);
    case 'paste':
      return await clipboardEdit(client, args, CommandId.Paste, 'Paste', PermissionGroup.CLIPBOARD);
    case 'clear':
      return await clipboardEdit(client, args, CommandId.Clear, 'Clear', PermissionGroup.CLIPBOARD);
    case 'create_fade':
      return await createFade(client, args);
    case 'group_clips':
      return await groupClips(client, args);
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

type ToolResult = { content: { type: string; text: string }[]; isError?: boolean };

const failure = (text: string): ToolResult => ({ content: [{ type: 'text', text }], isError: true });

/** Parse whole-sample start/end arguments. */
function sampleRange(args: any): { inTime: bigint; outTime: bigint } | string {
  const isSamples = (v: unknown) => /^\d+$/.test(String(v ?? '').trim());
  if (!isSamples(args.start) || !isSamples(args.end)) {
    return 'start and end must be whole sample positions (e.g. "48000").';
  }
  return { inTime: BigInt(String(args.start).trim()), outTime: BigInt(String(args.end).trim()) };
}

/**
 * Run an edit on exactly these tracks over a range.
 *
 * Commands such as CreateFadesBasedOnPreset, GroupClips and Cut act on the EDIT
 * selection, which follows SelectTracksByName only while "Link Track and Edit
 * Selection" is on; with it off they act wherever the edit selection last was
 * and still report success. So:
 * 1. Link track and edit selection (restored afterwards).
 * 2. Replace the track selection with exactly the requested tracks.
 * 3. Select the range, then run the edit.
 *
 * Times in whole samples are sent as TLType_Samples; other formats (timecode,
 * bars|beats) are passed through for Pro Tools to interpret, as
 * set_timeline_selection does. `requires` is the permission group the edit
 * needs, or null for a selection-only or read-only operation.
 *
 * `edit` pushes its report onto `lines` and returns whether it succeeded.
 */
export async function onEditSelection(
  client: PTSLClient,
  operation: string,
  trackNames: string[],
  range: { start: string; end: string },
  requires: PermissionGroup | null,
  edit: (lines: string[]) => Promise<boolean>
): Promise<ToolResult> {
  if (trackNames.length === 0) {
    return failure('Provide track_names.');
  }
  const start = String(range.start ?? '').trim();
  const end = String(range.end ?? '').trim();
  if (!start || !end) {
    return failure('Provide start and end for the range.');
  }
  const inSamples = /^\d+$/.test(start) && /^\d+$/.test(end);
  if (inSamples && BigInt(end) < BigInt(start)) {
    return failure(`The range ${start}–${end} ends before it starts.`);
  }

  // Fail before touching the user's selection or options if the edit itself would be refused.
  if (requires && !client.isPermissionGroupAllowed(requires)) {
    return failure(
      `Permission denied: ${operation} requires the '${requires}' permission group. ` +
      `Set ALLOW_WRITES=${requires} (or add it to the existing list) to enable it.`
    );
  }

  let originalOptions: any = null;
  let linkChanged = false;
  const lines: string[] = [];
  let ok = false;
  try {
    const optionsResponse = await sendStep(client, 'GetEditModeOptions', CommandId.GetEditModeOptions);
    originalOptions = optionsResponse.response_body?.edit_mode_options;
    if (!originalOptions || typeof originalOptions !== 'object') {
      return failure('Could not read the edit mode options, so the track/edit selection link cannot be set safely. Nothing was changed.');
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
      in_time: start,
      out_time: end,
      ...(inSamples ? { location_type: 'TLType_Samples' } : {}),
    });

    ok = await edit(lines);
  } catch (error) {
    lines.push(`Error ${operation}: ${error}`);
    ok = false;
  }

  if (linkChanged) {
    try {
      await sendStep(client, 'SetEditModeOptions', CommandId.SetEditModeOptions, { edit_mode_options: originalOptions });
      lines.push('Restored "Link Track and Edit Selection" to off.');
    } catch (error) {
      lines.push(`Warning: could not restore "Link Track and Edit Selection" to off (${error}). It is still on.`);
    }
  }

  return { content: [{ type: 'text', text: lines.join('\n') }], ...(ok ? {} : { isError: true }) };
}

async function createFade(client: PTSLClient, args: any): Promise<ToolResult> {
  if (!['fade_in', 'fade_out', 'crossfade'].includes(args.kind)) {
    return failure('kind must be fade_in, fade_out or crossfade.');
  }
  const range = sampleRange(args);
  if (typeof range === 'string') {
    return failure(range);
  }
  // On a butted edit, a selection exactly on the edit makes a crossfade; one sample inside gives a plain fade.
  let { inTime, outTime } = range;
  if (args.kind === 'fade_in') inTime += 1n;
  if (args.kind === 'fade_out') outTime -= 1n;
  if (outTime <= inTime) {
    return failure(`The range ${args.start}–${args.end} is too short for a ${args.kind}.`);
  }

  const trackNames: string[] = args.track_names || [];
  const fadeRange = { start: inTime.toString(), end: outTime.toString() };
  return onEditSelection(client, 'creating fades', trackNames, fadeRange, PermissionGroup.EDITING, async (lines) => {
    const fadeBody: any = { auto_adjust_bounds: args.auto_adjust_bounds ?? true };
    if (args.fade_preset_name) {
      fadeBody.fade_preset_name = args.fade_preset_name;
    }

    // Pro Tools returns Completed without making a fade over an edit-locked clip,
    // and clip locks cannot be read over PTSL, so judge by the effect instead.
    const before = await selectedTrackListing(client);
    await sendStep(client, 'CreateFadesBasedOnPreset', CommandId.CreateFadesBasedOnPreset, fadeBody);
    const after = await selectedTrackListing(client);

    const what = `${args.kind.replace('_', ' ')} on ${trackNames.join(', ')} over samples ${inTime}–${outTime}`;
    if (before !== null && after !== null && before === after) {
      lines.push(
        `No ${what} was made. Pro Tools reported success, but the tracks' clip listing is unchanged. ` +
        'An edit-locked clip in the range does this silently (clip locks cannot be read over PTSL, and a lock can only be set when a clip is spotted). ' +
        'Also check that the range covers a clip edge.'
      );
      return false;
    }

    lines.push(
      `Created ${what}` +
      `${args.fade_preset_name ? ` with preset "${args.fade_preset_name}"` : ' with the last-used fade settings'}.`
    );
    if (inTime.toString() !== String(args.start).trim() || outTime.toString() !== String(args.end).trim()) {
      lines.push('The selection was offset by one sample from the requested edge, so a butted edit gets a plain fade rather than a crossfade.');
    }
    if (before === null || after === null) {
      lines.push('Could not read the session text to confirm the fade; check with get_session_info_text.');
    } else {
      lines.push('Confirmed: the tracks\' clip listing changed. Check placement with get_session_info_text if it matters.');
    }
    return true;
  });
}

async function groupClips(client: PTSLClient, args: any): Promise<ToolResult> {
  const range = sampleRange(args);
  if (typeof range === 'string') {
    return failure(range);
  }
  if (range.outTime <= range.inTime) {
    return failure(`The range ${args.start}–${args.end} is empty.`);
  }
  const trackNames: string[] = args.track_names || [];
  const groupRange = { start: range.inTime.toString(), end: range.outTime.toString() };
  return onEditSelection(client, 'grouping clips', trackNames, groupRange, PermissionGroup.EDITING, async (lines) => {
    const before = await selectedTrackListing(client);
    await sendStep(client, 'GroupClips', CommandId.GroupClips);
    const after = await selectedTrackListing(client);

    const what = `clips on ${trackNames.join(', ')} over samples ${range.inTime}–${range.outTime}`;
    if (before !== null && after !== null && before === after) {
      lines.push(`No clip group was made from the ${what}: Pro Tools reported success, but the tracks' clip listing is unchanged. Check that the range covers clips.`);
      return false;
    }

    lines.push(`Grouped the ${what}.`);
    if (before === null || after === null) {
      lines.push('Could not read the session text to confirm the group; check with get_session_info_text.');
    } else {
      const groupRows = (text: string) => text.split(/\r?\n/).filter((l) => /\.grp\b/.test(l));
      const existing = new Set(groupRows(before));
      const added = groupRows(after).filter((row) => !existing.has(row));
      lines.push(
        added.length > 0
          ? `Confirmed in the session text:\n${added.map((row) => `  ${row.trim().replace(/\s+/g, ' ')}`).join('\n')}`
          : 'The clip listing changed, but no new ".grp" row appeared; check with get_session_info_text.'
      );
    }
    return true;
  });
}

/**
 * The clip listing (EDLs, with fades shown) of the selected tracks, or null if
 * it cannot be read. Only the track listing is compared, not the header.
 */
async function selectedTrackListing(client: PTSLClient): Promise<string | null> {
  try {
    const response = await client.sendRequest(CommandId.ExportSessionInfoAsText, {
      include_file_list: false,
      include_clip_list: false,
      include_markers: false,
      include_plugin_list: false,
      include_track_edls: true,
      show_sub_frames: false,
      include_user_timestamps: false,
      track_list_type: 'TListType_SelectedTracksOnly',
      fade_handling_type: 'FHType_ShowCrossfades',
      location_type: 'TLType_Samples',
      text_as_file_format: 'TFFormat_UTF8',
      output_type: 'ESIOType_String',
    });
    if (response.header?.status === 'Failed') {
      return null;
    }
    const text: string = response.response_body?.session_info ?? '';
    const listing = text.indexOf('T R A C K');
    return listing >= 0 ? text.slice(listing) : text;
  } catch {
    return null;
  }
}

/**
 * Cut, copy, paste or clear. With track_names and a range, run on exactly those
 * tracks via onEditSelection; otherwise act on the current edit selection.
 */
async function clipboardEdit(
  client: PTSLClient,
  args: any,
  commandId: number,
  commandName: string,
  requires: PermissionGroup | null
): Promise<any> {
  const trackNames: string[] = Array.isArray(args.track_names) ? args.track_names : [];
  if (trackNames.length === 0) {
    if (args.start !== undefined || args.end !== undefined) {
      return failure('start and end need track_names as well.');
    }
    return performEdit(client, commandId, commandName);
  }
  const range = { start: args.start, end: commandName === 'Paste' ? (args.end ?? args.start) : args.end };
  return onEditSelection(client, commandName.toLowerCase(), trackNames, range, requires, async (lines) => {
    await sendStep(client, commandName, commandId);
    lines.push(`${commandName} done on ${trackNames.join(', ')} over ${range.start}–${range.end}.`);
    return true;
  });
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
