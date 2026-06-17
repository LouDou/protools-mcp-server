#!/usr/bin/env node

/**
 * Pro Tools MCP Server
 *
 * Enables AI assistants like Claude to control Pro Tools via PTSL
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { PTSLClient } from './grpc/client.js';
import { loadConfig, validateConfig } from './config.js';
import { allTools, handleToolCall } from './tools/index.js';

async function main() {
  // Load and validate configuration
  let config;
  try {
    config = loadConfig();
    validateConfig(config);
  } catch (error) {
    console.error(`Configuration error: ${error}`);
    console.error('');
    console.error('Please set the PTSL_PROTO_PATH environment variable:');
    console.error('  export PTSL_PROTO_PATH=/path/to/PTSL.proto');
    console.error('');
    console.error('Or create ~/.protools-mcp/config.json:');
    console.error('  {');
    console.error('    "protoPath": "/path/to/PTSL.proto",');
    console.error('    "serverAddress": "localhost:31416"');
    console.error('  }');
    process.exit(1);
  }

  // Initialize PTSL client. The actual connection to Pro Tools is established
  // lazily on the first tool call, so the MCP server still starts (and stays
  // up) even if Pro Tools isn't running yet. We attempt an eager connection
  // here purely for a faster first call and clearer startup logging.
  const client = new PTSLClient(config.protoPath, config.serverAddress);
  try {
    await client.ensureReady('Pro Tools MCP Server');
  } catch (error) {
    console.error(`⚠️  Could not connect to Pro Tools yet: ${error}`);
    console.error('   The MCP server will start anyway and connect on the first tool use.');
    console.error('   Make sure Pro Tools is running with the PTSL server on '
      + `${config.serverAddress}, and that your PTSL.proto matches your Pro Tools version.`);
  }

  // Create MCP server
  const server = new Server(
    {
      name: 'protools-mcp',
      version: '0.1.0',
    },
    {
      capabilities: {
        tools: {},
        resources: {},
      },
    }
  );

  // List available tools
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: allTools,
  }));

  // List available resources
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [
      {
        uri: 'ptsl://reference',
        name: 'PTSL Command Reference',
        description: 'Documentation of available PTSL commands and the Pro Tools data model',
        mimeType: 'text/markdown',
      },
    ],
  }));

  // Read resource content
  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    if (request.params.uri === 'ptsl://reference') {
      const content = `# PTSL Command Reference

## Overview

PTSL (Pro Tools Scripting Library) provides programmatic control over Pro Tools via gRPC. This reference documents the available commands and data model.

## Data Model

### Sessions
- A Pro Tools session contains tracks, clips, and timeline information
- Sessions have properties like name, path, and sample rate

### Tracks
- Audio, MIDI, or auxiliary tracks in the session
- Each track has properties: name, type, mute state, solo state, record enable state
- Tracks contain playlists

### Playlists
- Each track has one or more playlists (lanes in Pro Tools UI)
- Playlists contain playlist elements (clips/regions on the timeline)

### Playlist Elements
- Individual clips/regions on a track
- Have timeline position (start_time, end_time)
- Reference a clip with its own range (clip.start_point, clip.end_point)

### Clips
- Audio or MIDI files imported into the session
- Appear in the clip list
- Can be referenced by playlist elements on tracks

## Available Commands

Use the \`ptsl_command\` tool with these command names:

### Connection
- **RegisterConnection**: Register a connection to PTSL (handled automatically)
- **GetPTSLVersion**: Get PTSL API version

### Session Management
- **CreateSession**: Create a new session
- **OpenSession**: Open an existing session
- **CloseSession**: Close the current session
- **SaveSession**: Save the current session
- **SaveSessionAs**: Save session to a new location

### Session Properties
- **GetSessionName**: Get the current session name
- **GetSessionPath**: Get the current session file path
- **GetSessionSampleRate**: Get the session sample rate

### Track Operations
- **GetTrackList**: Get all tracks in the session
- **CreateNewTracks**: Create new tracks (see Enum Reference below for required fields)
- **DeleteTracks**: Delete tracks by name or ID
- **SelectTracksByName**: Select tracks by name

### Routing / Signal Paths
- **CreateSignalPath**: Create a bus or renderer signal path. ⚠️ As of Pro Tools 2025.10, \`SPType_Bus\` returns "not yet implemented" — busses must be created manually in I/O Setup.
- **DeleteSignalPaths**: Delete signal paths
- **SetTrackMainOutputAssignments**: Assign track output(s) to signal path(s) (multi-output supported)
- **ClearTrackMainOutputAssignments**: Clear a track's output assignment
- **GetTrackMainOutputAssignments**: Read a track's current output assignment

### Not in PTSL (manual in Pro Tools)
The following have no PTSL command and must be done by hand in PT:
- Track **input** assignment (only output routing is exposed)
- **Sends** (pre/post-fader sends on tracks)
- **Mix/Edit Groups**
- **Plugin inserts** (loading Xpand!2, EQ, reverb, etc.)
- **Bus creation** until Avid implements \`SPType_Bus\` server-side

### Track Properties
- **SetTrackMuteState**: Mute/unmute tracks
- **SetTrackSoloState**: Solo/unsolo tracks
- **SetTrackRecordEnableState**: Enable/disable record on tracks
- **SetTrackColor**: Set track color by palette index (get indices from GetColorPalette)
- **SetTrackHeight**: Set track height (THeight_Micro/Mini/Small/Medium/Large/Jumbo/ExtremelyLarge)
- **GetColorPalette**: Read the color palette (hex strings) for a target; index into it for SetTrackColor

### Transport
- **SetPlaybackMode**: Set playback mode (normal, loop, dynamic transport, etc.)
- **SetRecordMode**: Set record mode
- **GetPlaybackMode**: Get current playback mode
- **GetRecordMode**: Get current record mode
- **TogglePlayState**: Start/stop playback
- **ToggleRecordEnable**: Enable/disable recording
- **PlayHalfSpeed**: Play at half speed
- **RecordHalfSpeed**: Record at half speed

### Editing Workflow
Editing operations work on selected tracks within a timeline selection:
1. Select tracks using \`select_tracks\` (by name)
2. Set timeline selection (in/out points) using \`set_timeline_selection\`
3. Perform editing operations: \`cut\`, \`copy\`, \`clear\`
4. Move timeline position or select different tracks
5. Use \`paste\` to paste the clipboard content

Commands:
- **Cut**: Cut selected audio/MIDI within timeline selection
- **Copy**: Copy selected audio/MIDI within timeline selection
- **Paste**: Paste clipboard content at current position
- **Clear**: Delete selected audio/MIDI without copying to clipboard
- **SetTimelineSelection**: Set timeline selection range (in/out points)
- **GetTimelineSelection**: Get current timeline selection
- **Undo**: Undo last operation
- **Redo**: Redo last undone operation

**Note:** These are PUBLIC API commands that work without private API access!

### Memory Locations / Markers
Memory locations include markers (time points) and selections (time ranges):
- **GetMemoryLocations**: List all markers/memory locations in the session
- **CreateMemoryLocation**: Create a new marker at a specific time
- **EditMemoryLocation**: Modify an existing marker's properties
- **SelectMemoryLocation**: Jump to a marker (moves timeline position)
- **ClearMemoryLocation**: Delete specific markers by their numbers
- **ClearAllMemoryLocations**: Delete all markers in the session

Markers can be placed on:
- Main ruler (timeline)
- Specific tracks
- Named rulers

**Note:** All marker commands are PUBLIC API!

### Clips
- **GetClipList**: Get all clips in the clip list (imported audio files)
- **GetTrackPlaylists**: Get playlists for a specific track
- **GetPlaylistElements**: Get playlist elements (clips on timeline) for a playlist

### Export
- **ExportClipsAsFiles**: Export clips as audio files
- **ExportMix**: Export mix as audio file

## Example Usage

### Get session information
\`\`\`json
{
  "command": "GetSessionName"
}
\`\`\`

### Mute tracks
\`\`\`json
{
  "command": "SetTrackMuteState",
  "params": {
    "track_names": ["Track 1", "Track 2"],
    "enabled": true
  }
}
\`\`\`

### Editing workflow example (cut and paste)
\`\`\`json
// Step 1: Select tracks
{
  "command": "SelectTracksByName",
  "params": {
    "track_names": ["Track 1"]
  }
}

// Step 2: Set timeline selection (in samples or timecode)
{
  "command": "SetTimelineSelection",
  "params": {
    "in_time": "0",
    "out_time": "48000"  // 1 second at 48kHz
  }
}

// Step 3: Cut the selection
{
  "command": "Cut"
}

// Step 4: Move to new position and paste
{
  "command": "SetTimelineSelection",
  "params": {
    "in_time": "96000",
    "out_time": "96000"  // Paste point
  }
}

{
  "command": "Paste"
}
\`\`\`

### Creating and navigating markers
\`\`\`json
// Step 1: Create markers for song sections
{
  "command": "CreateMemoryLocation",
  "params": {
    "name": "Intro",
    "start_time": "0",
    "location": "MarkerLocation_MainRuler"
  }
}

{
  "command": "CreateMemoryLocation",
  "params": {
    "name": "Verse 1",
    "start_time": "00:00:08:00",  // Timecode format
    "location": "MarkerLocation_MainRuler"
  }
}

// Step 2: List all markers
{
  "command": "GetMemoryLocations"
}

// Step 3: Jump to a marker
{
  "command": "SelectMemoryLocation",
  "params": {
    "number": 2  // Jump to Verse 1
  }
}
\`\`\`

### Get clips on a track (multi-step)
\`\`\`json
// Step 1: Get playlists for the track
{
  "command": "GetTrackPlaylists",
  "params": {
    "track_name": "Track 1"
  }
}

// Step 2: Get elements from a playlist (use playlist name from step 1)
{
  "command": "GetPlaylistElements",
  "params": {
    "playlist_name": "Track 1.01"
  }
}
\`\`\`

## Common Parameter Patterns

### Track Names
Most track commands accept \`track_names\` (array of strings):
\`\`\`json
{
  "track_names": ["Track 1", "Track 2"]
}
\`\`\`

### Time Representation
PTSL uses multiple time representations:
- \`time_string\`: Human-readable (e.g., "00:01:30.000")
- \`samples\`: Sample count (string representation of large number)
- \`ticks\`: MIDI ticks

### Response Format
All commands return:
- \`header.status\`: "Succeeded" or "Failed"
- \`response_body\`: Command-specific response data
- \`response_error_json\`: Error details if status is "Failed"

## Enum Reference & Request Schemas

Most CreateNewTracks / routing failures come from guessing enum values. Use these verbatim.

### TrackType (\`track_type\`)
- \`TType_Audio\` — audio track
- \`TType_Aux\` — aux input (bus return / sub-mix)
- \`TType_Master\` — master fader
- \`TType_Midi\` — MIDI track
- \`TType_Instrument\` — instrument track
- \`TType_Vca\`, \`TType_Video\`, \`TType_BasicFolder\`, \`TType_RoutingFolder\`
- ⚠️ EXACT casing/spelling matters — these are protobuf enum names, not free text. Folder types are **one word, no underscore** (\`TType_BasicFolder\`, \`TType_RoutingFolder\`) and VCA is \`TType_Vca\` (NOT \`TType_VCA\`). There is no \`TType_Routing\`. An unrecognized name is silently coerced to enum value 0, and Pro Tools then rejects the call with the misleading error **"Unknown track type: 0"** — if you see that, the \`track_type\` string is wrong, not the rest of the request.
- To make a **routing/summing folder** (auto-creates its stereo summing bus once it has members) use \`track_type: "TType_RoutingFolder"\` with \`track_format: "TFormat_Stereo"\`; a plain visual folder is \`TType_BasicFolder\`.

### TrackFormat (\`track_format\`)
- \`TFormat_Mono\`, \`TFormat_Stereo\`, \`TFormat_LCR\`, \`TFormat_LCRS\`, \`TFormat_Quad\`
- \`TFormat_5_0\`, \`TFormat_5_1\`, \`TFormat_5_0_2\`, \`TFormat_5_1_2\`, \`TFormat_5_0_4\`, \`TFormat_5_1_4\`
- \`TFormat_6_0\`, \`TFormat_6_1\`, \`TFormat_7_0\`, \`TFormat_7_1\`, \`TFormat_7_0_2\`, \`TFormat_7_1_2\`, \`TFormat_7_0_4\`, \`TFormat_7_1_4\`, \`TFormat_9_1_6\`, etc.

### TrackTimebase (\`track_timebase\`)
- \`TTimebase_Samples\` — for audio, aux, master tracks (use this by default)
- \`TTimebase_Ticks\` — for MIDI and instrument tracks
- \`TTimebase_None\`

### SignalPathType (\`signalpath_type\`)
- \`SPType_Bus\` — internal bus. ⚠️ NOT YET IMPLEMENTED server-side as of PT 2025.10. Returns "Creating signal paths of type 'SPType_Bus' is not yet implemented." Create busses manually in I/O Setup.
- \`SPType_RendererBed\`, \`SPType_RendererObject\` — Atmos renderer paths
- \`SPType_Input\`, \`SPType_Output\` — read-only, returned by queries

### StemFormat (\`signalpath_format\`)
Same naming as TrackFormat but with \`SFormat_\` prefix: \`SFormat_Mono\`, \`SFormat_Stereo\`, \`SFormat_5_1\`, etc.

### CreateNewTracks request body
\`\`\`json
{
  "number_of_tracks": 1,
  "track_name": "Piano Mic 1",
  "track_format": "TFormat_Mono",
  "track_type": "TType_Audio",
  "track_timebase": "TTimebase_Samples",
  "insertion_point_position": "TIPoint_After",
  "insertion_point_track_name": "Audio 1"
}
\`\`\`
All four enum fields are **required** — the server rejects with a misleading "track timebase is required" if any is missing or has an unknown value.

⚠️ Naming with \`number_of_tracks > 1\`: the server does NOT smart-increment a trailing digit. It appends \` N\` to the *whole* \`track_name\`. So \`track_name: "Piano Mic 1"\` + 3 tracks → \`"Piano Mic 1 1"\`, \`"Piano Mic 1 2"\`, \`"Piano Mic 1 3"\` (not "Piano Mic 1/2/3"). To get clean sequential names, create tracks **one at a time** with explicit names.

### DeleteTracks request body
\`\`\`json
{
  "track_names": ["Audio 1", "Audio 2"]
}
\`\`\`
Or pass \`"track_ids": [...]\` instead.

### CreateSignalPath request body
\`\`\`json
{
  "signalpath_name": "Verb Bus",
  "signalpath_type": "SPType_Bus",
  "signalpath_format": "SFormat_Stereo"
}
\`\`\`

### SetTrackMainOutputAssignments request body
\`\`\`json
{
  "track_names": ["Piano Mic 1", "Piano Mic 2"],
  "signalpath_ids": ["{0000-...}"]
}
\`\`\`
Pass either \`track_names\` or \`track_ids\`. \`signalpath_ids\` come from CreateSignalPath responses (or GetTrackMainOutputAssignments on an existing track).

### SetTrackColor request body
\`\`\`json
{
  "track_names": ["Piano Mic 1", "Piano Mic 2"],
  "color_index": 5
}
\`\`\`
\`color_index\` indexes the palette returned by GetColorPalette (target \`CPTarget_Tracks\`). ⚠️ OFF-BY-ONE: SetTrackColor's \`color_index\` is 1-BASED while GetColorPalette returns a 0-BASED list — so \`color_index: N\` applies the color at palette position \`N-1\` (verified). To apply \`color_list[i]\`, pass \`color_index: i + 1\`. Pass \`track_ids\` instead of \`track_names\` if preferred.

### GetColorPalette request body
\`\`\`json
{ "color_palette_target": "CPTarget_Tracks" }
\`\`\`
Returns an ordered list of hex color strings; the 0-based position is the \`color_index\` for SetTrackColor (apply the +1 off-by-one noted above: to use \`color_list[i]\`, pass \`color_index: i + 1\`).

⚠️ COLOR FORMAT — do NOT assume index 0 is red and count up the rainbow. Each entry is **\`#AARRGGBB\` (alpha FIRST)**: e.g. \`#ff2c00fc\` = alpha \`ff\`, R \`2c\`(44), G \`00\`(0), B \`fc\`(252) → blue-violet. The palette is a continuous **hue wheel that begins in violet/magenta**, running violet→magenta→pink→red→orange→yellow→green→cyan→blue and back to violet — it is NOT red-first. To choose a hue reliably, **parse the hex** (after \`#\`: A=chars 1-2, R=3-4, G=5-6, B=7-8) instead of guessing by position. Reference indices for the standard 69-colour track palette (0-based palette index; add 1 for \`color_index\`): red ≈ 7 (\`#ffbc000d\`), orange ≈ 9 (\`#ffbd520e\`), amber/gold ≈ 10, yellow ≈ 11, green ≈ 14, cyan ≈ 18, light-blue ≈ 19, blue ≈ 21, purple ≈ 26, pink/magenta ≈ 5.

### SetTrackHeight request body
\`\`\`json
{
  "track_names": ["Piano"],
  "height": "THeight_Medium"
}
\`\`\`
TrackHeight values: \`THeight_Micro\`, \`THeight_Mini\`, \`THeight_Small\`, \`THeight_Medium\`, \`THeight_Large\`, \`THeight_Jumbo\`, \`THeight_ExtremelyLarge\`.

### Folder membership (nuanced — corrected)
\`parent_folder_id\`/\`parent_folder_name\` in GetTrackList are read-only and there is **no command to MOVE an existing track into a folder** (moving existing tracks is manual drag in PT — confirmed by the user).

HOWEVER, a NEWLY created track CAN be nested into a folder at creation time via the insertion point — the new track inherits the parent folder of the track it is anchored to:
- \`insertion_point_track_name\` = a track that is ALREADY A MEMBER of the target folder → new track is created INSIDE that folder (verified: per-instrument sub-group folders created \`before\` an in-folder member landed inside the parent).
- \`insertion_point_track_name\` = an EMPTY folder's header track → new track lands OUTSIDE/after the folder, NOT inside (verified: a track created \`after\` an empty "Piano" folder had parent_folder = "").

So: you can populate an ALREADY-NON-EMPTY folder programmatically (anchor to any existing member). You cannot seed the FIRST member of an empty folder this way, and you cannot relocate existing tracks. Creating a routing folder does NOT auto-swallow neighbouring tracks. Routing folders (\`TType_RoutingFolder\`) auto-create their summing bus once they have members.

### Memory location time formats
\`start_time\` accepts samples (\`"48000"\`), bars/beats, or timecode (\`"00:00:08:00"\`). The reference type is inferred from format.

## High-Level Tools vs Raw Commands

For common operations, use the high-level tools (get_track_list, set_track_mute, etc.) which handle error checking and formatting.

PREFER these typed track tools over raw \`ptsl_command\` — their input schemas validate the enums so calls can't fail on a bad value, and \`set_track_color\` handles the index off-by-one and color-name lookup for you:
- \`create_track\` — CreateNewTracks with schema-validated track_type/format/timebase (no more "Unknown track type: 0").
- \`set_track_color\` — pass \`color_index\` (1-based, verbatim) OR \`color\` (curated name like "red"/"purple", or a hex). Named colors resolve to fixed, consistent palette indices.
- \`get_color_palette\` — returns parsed entries with the ready-to-use \`color_index\`, RGB, and a hue label.
- \`set_track_height\`, \`delete_tracks\`, \`route_track_output\` (get/assign/clear main output).
Use raw \`ptsl_command\` only for commands without a dedicated tool.

Use \`ptsl_command\` for:
- Advanced operations not covered by high-level tools
- Chaining multiple commands for complex workflows
- Exploring PTSL capabilities
`;

      return {
        contents: [
          {
            uri: request.params.uri,
            mimeType: 'text/markdown',
            text: content,
          },
        ],
      };
    }

    throw new Error(`Unknown resource: ${request.params.uri}`);
  });

  // Handle tool calls
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
      return await handleToolCall(
        request.params.name,
        request.params.arguments || {},
        client
      );
    } catch (error: any) {
      return {
        content: [
          {
            type: 'text',
            text: `Error executing tool: ${error.message}`,
          },
        ],
        isError: true,
      };
    }
  });

  // Start server
  const transport = new StdioServerTransport();
  await server.connect(transport);

  console.error('Pro Tools MCP Server running');
  if (client.getSessionId()) {
    console.error(`Connected to Pro Tools with session ID: ${client.getSessionId()}`);
  } else {
    console.error('Not yet connected to Pro Tools — will connect on the first tool use.');
  }
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
