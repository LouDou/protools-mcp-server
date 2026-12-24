import { PTSLClient } from './grpc/client.js';
import { COMMAND_PERMISSION_GROUPS, READ_ONLY_COMMANDS } from './grpc/commands.js';

/**
 * Content of the ptsl://reference MCP resource, shared by the stdio and HTTP servers.
 */

const STATIC_REFERENCE = `# PTSL Command Reference

## Overview

PTSL (Pro Tools Scripting Library) provides programmatic control over Pro Tools via gRPC. This reference documents the available commands and data model.

## Data Model

### Sessions
- A Pro Tools session contains tracks, clips, and timeline information
- Sessions have properties like name, path, and sample rate

### Tracks
- Audio, MIDI, or auxiliary tracks in the session
- Each track has properties: id, name, type, mute state, solo state, record enable state
- Tracks contain playlists
- ⚠️ **Address tracks by id where you can, not by name.** Names change underneath you: a track is named after its target playlist, so renaming either renames both, and creating a playlist on \`PL Test\` renames the track to \`PL Test.01\`. Ids (\`id\` in GetTrackList, \`created_track_ids\` from CreateNewTracks) survive renames. Commands that take ids include DeleteTracks (\`track_ids\`), SetTrackColor (\`track_ids\`), SpotClipsByID (\`dst_track_id\`) and GetTrackPlaylists (\`track_id\`).

### Playlists
- A track has one or more playlists, but exactly **one target playlist** at a time. Playlists are *shown* in playlist lanes; that does not make them all active.
- Only the target playlist appears in ExportSessionInfoAsText, and SpotClipsByID places clips on the target playlist, not the main one — so any playlist can be filled once it is the target.
- GetTrackPlaylists lists a track's playlists, with \`is_target\` marking the target.
- **PTSL cannot create or select a playlist**; no command does it. The workaround used in practice: bind Pro Tools' "New playlist on selected tracks" to an unmodified key (e.g. \`\\\`) and send that keystroke. Pro Tools ignores injected modifier chords, so the binding must have no modifier. With one track selected Pro Tools shows a name prompt; with several it does not.

### Clips
- Audio or MIDI files imported into the session
- Appear in the clip list
- Placed on a track's target playlist as clip instances

## Available Commands

Use the \`ptsl_command\` tool with these command names. This is a curated selection; **every** command in the loaded PTSL.proto is reachable, and the full list with each command's permission requirement is at the end of this document. Names are accepted with or without the \`CId_\` prefix PTSL added in 2025.06 (\`CId_GetTrackList\` and \`GetTrackList\` are the same command); commands added since then (e.g. \`ImportAudioToClipList\`, \`SpotClipsByID\`) only exist with the prefix in the proto, but the bare name works here too.

### Connection
- **RegisterConnection**: Register a connection to PTSL (handled automatically)
- **GetPTSLVersion**: Get PTSL API version

### Session Management
- **CreateSession**: Create a new session
- **OpenSession**: Open an existing session
- **CloseSession**: Close the current session
- **SaveSession**: Save the current session
- **SaveSessionAs**: Save session to a new location

⚠️ On Windows, give session paths with **backslashes**. Pro Tools keeps the separators a session was opened with, and a session opened as \`E:/Sessions/X/X.ptx\` later fails SaveSessionAs (\`Cmn_CancelException\`) and Auto Backup (a modal about a mixed-separator backup path). This server converts drive-letter and UNC paths to backslashes in OpenSession \`session_path\`, SaveSessionAs \`session_location\` and CreateSession \`session_location\`/\`path_to_aaf\` before sending.

### Session Properties
- **GetSessionName**: Get the current session name
- **GetSessionPath**: Get the current session file path
- **GetSessionSampleRate**: Get the session sample rate

### Track Operations
- **GetTrackList**: Get all tracks in the session
- **CreateNewTracks**: Create new tracks (see Enum Reference below for required fields)
- **DeleteTracks**: Delete tracks by name or ID. ⚠️ Keeps the tracks' alternate playlists by default, and those orphan playlists keep their names: delete \`Lead Vocal\`, create \`Lead Vocal\` again, and Pro Tools names it \`Lead Vocal 1\` without saying so. Pass \`delete_track_behavior_options: { keep_folder_members, keep_alternate_playlists: false, coalesce_automation }\` when names will be reused — all three flags, since omitted booleans become false (and \`keep_folder_members: false\` deletes a folder's members). CreateNewTracks returns \`created_track_names\`; compare it with the name you asked for.
- **RenameTargetTrack**: Rename a track — and with it the track's target playlist, which is the same operation. \`{ "current_name": "Vox.03", "new_name": "Vox" }\`. The \`rename_track\` tool reports the resulting playlist name.
- **SelectTracksByName**: Select tracks by name. Pass \`selection_mode: "SMode_Replace"\` explicitly when the selection must be exactly these tracks.

### Routing / Signal Paths
- **CreateSignalPath**: Create a bus or renderer signal path. ⚠️ Pro Tools 2025.10 and 2026.4 answer \`SPType_Bus\` with "not yet implemented". Create busses in I/O Setup.
- **DeleteSignalPaths**: Delete signal paths
- **SetTrackMainOutputAssignments**: Assign track output(s) to signal path(s) (multi-output supported)
- **ClearTrackMainOutputAssignments**: Clear a track's output assignment
- **GetTrackMainOutputAssignments**: Read a track's current output assignment

### Not in PTSL (manual in Pro Tools)
The following have no PTSL command and must be done by hand in PT:
- Track **input** assignment (only output routing is exposed). This includes the input of a routing folder: one created over PTSL has none, so tracks routed to a bus stay silent until the user sets that bus as the input
- **Sends** (pre/post-fader sends on tracks). A send the user adds can start at -∞; PTSL does not show its level
- **Moving a track** into, or between, folders. A new track can be created inside a folder; an existing one has to be dragged there
- **Mix/Edit Groups**
- **Plugin inserts** (loading Xpand!2, EQ, reverb, etc.)
- **Renaming or colouring a bus** (Setup > I/O > Bus)
- **Bus creation** on versions that refuse \`SPType_Bus\` (2025.10 and 2026.4 do)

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
Editing operations act on the **edit** selection, which follows the track selection only while "Link Track and Edit Selection" is on (see *Fades follow the edit selection* below). The simplest reliable way is to give the edit tool the tracks and range directly — \`cut\`, \`copy\`, \`clear\` and \`paste\` take \`track_names\`, \`start\` and \`end\`, and link the selections for the duration:
\`\`\`json
{ "track_names": ["Vox"], "start": "48000", "end": "96000" }
\`\`\`
Called without them, they act on the current edit selection, as set by:
1. Select tracks using \`select_tracks\` (by name; replaces the selection by default)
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
- **CreateFadesBasedOnPreset**: Create fades from a preset on the edit selection

**Note:** These are PUBLIC API commands that work without private API access!

### Fades follow the edit selection, not the track selection
CreateFadesBasedOnPreset acts on the **edit** selection; SelectTracksByName changes the **track** selection. With Pro Tools' "Link Track and Edit Selection" off, the right tracks highlight but the fade goes wherever the edit selection last was — in testing, one track's fades never appeared and turned up as stray crossfades on another track, with every call returning \`Completed\`. The reliable sequence (the \`create_fade\` tool does all of it):
1. GetEditModeOptions, then SetEditModeOptions with \`link_track_and_edit_selection: true\`. Send the **whole** \`edit_mode_options\` object — omitted booleans become false. Restore the user's value afterwards.
2. SelectTracksByName with \`selection_mode: "SMode_Replace"\`.
3. SetTimelineSelection over the range, then CreateFadesBasedOnPreset.

**A butted edit needs the selection one sample off it.** A selection starting exactly on the edit between two clips makes a crossfade (or nothing) rather than a fade in on the second clip. Select from \`start + 1\` for a fade in and to \`end - 1\` for a fade out; with \`auto_adjust_bounds: true\` the fade still covers the full length.

### Memory Locations / Markers
Memory locations include markers (time points) and selections (time ranges):
- **GetMemoryLocations**: List all markers/memory locations in the session
- **CreateMemoryLocation**: Create a new marker at a specific time
- **EditMemoryLocation**: Modify an existing marker's properties
- **SelectMemoryLocation**: Jump to a marker (moves timeline position)
- **ClearMemoryLocation**: Delete specific markers by their numbers
- **ClearAllMemoryLocations**: Delete all markers in the session

Markers can be placed on:
- Named rulers (including the default \`Markers\` ruler)
- Specific tracks

What works and what does not (measured on Pro Tools 2026.4):
- **Ranges, colours, edits and deletes all work.** CreateMemoryLocation with \`time_properties: "TProperties_Selection"\`, \`reference: "MLReference_Absolute"\` and sample \`start_time\`/\`end_time\` makes a coloured range, and GetMemoryLocations reports it back in samples. EditMemoryLocation turns a point into a range and recolours it (send the whole marker from GetMemoryLocations with your changes applied). ClearMemoryLocation with \`location_list\` deletes.
- **Marker colours use their own 16-colour palette** (\`CPTarget_Markers\`), not the 69 track colours.
- **\`MarkerLocation_MainRuler\` is not honoured.** The marker lands on the named ruler \`Markers\` and is reported as \`MarkerLocation_NamedRuler\`.
- **A marker ruler cannot be created.** CreateNewTracks with \`TType_Markers\` fails ("Unknown track type: 7"), and no other command makes one. Rulers must exist before markers go on them.
- ⚠️ **Trap:** CreateMemoryLocation naming a ruler that does not exist returns **Failed** ("Couldn't find a track for a given track name") **but still creates the marker, on \`Markers\`.** A caller that retries makes a duplicate. Compare GetMemoryLocations before and after instead; \`create_marker\` does this.
- ⚠️ **Trap:** a MIDI file import brings markers in as points with \`MLReference_BarBeat\`, reported in bar|beat. Compare them in that format, not in samples.

\`\`\`json
{
  "command": "CreateMemoryLocation",
  "params": {
    "name": "Chorus",
    "start_time": "4800000",
    "end_time": "5760000",
    "time_properties": "TProperties_Selection",
    "reference": "MLReference_Absolute",
    "color_index": 5,
    "location": "MarkerLocation_NamedRuler",
    "track_name": "Markers"
  }
}
\`\`\`

### Clips
- **GetClipList**: Get all clips in the clip list (imported audio files), with their file ids
- **GetMediaFileInfo**: \`{ "file_id": "..." }\` → the file's path, channel count and stem format, sample rate, bit depth, length, timestamps and SMPTE uid. Use it to check what was actually imported rather than trusting the caller's idea of it. File ids come from GetClipList and ImportAudioToClipList responses. Tool: \`get_media_file_info\`.
- **GroupClips**: Groups the clips in the **edit** selection. Select the tracks and set a timeline selection first — with "Link Track and Edit Selection" on, as for fades — and the clips inside become a clip group, which ExportSessionInfoAsText shows as a \`<track>.grp\` row spanning the range. Tool: \`group_clips\`.
- **GetTrackPlaylists**: Get playlists for a specific track
- (**GetPlaylistElements** no longer exists as of Pro Tools 2026.4. To see clips on the timeline use the \`get_session_info_text\` tool.)

### Import and spotting
- **Import**: Import a session or audio files
- **ImportAudioToClipList**: Import audio files into the clip list only
- **CreateAudioClips**, **SpotClipsByID**, **Spot**: Create clips and place them on tracks

Clip names:
- CreateAudioClips refuses a clip name ending in a space, \`.\` or \`-\` followed by a speaker channel label, in any case, for mono and stereo clips alike: \`Invalid clip name 'Piano Front R', consider using 'Piano Front'; No audio clips were created.\` The whole request fails.
- Refused labels: \`L R C S M Ls Rs LFE Lc Rc Cs Lss Rss Lsr Rsr Lw Rw Lf Ltf Rtf Ltm Rtm Ltr Rtr Lts Rts\`. Accepted: the same labels after \`_\` (\`Front_R\`) or with no separator, and \`Lt\`, \`Rt\`, \`Left\`, \`Right\`, \`Sl\`, \`Sr\`, \`X\`, \`Y\`, \`Z\`, \`W\`, \`A\`, \`B\`, digits and \`(R)\`. Pro Tools reserves the pattern for a multichannel clip's channel names (\`Name.L\`). Track names are not affected.
- \`ptsl_command\` renames such clips before sending (\`Piano Front R\` → \`Piano Front_R\`) and reports it.

Clip colours:
- SpotClipsByID colours the placed clip with \`clip_instance_attributes.color_index\`. Like SetTrackColor it is **1-based**, and \`0\` is rejected.
- The matching palette is \`CPTarget_ClipInstances\`, not \`CPTarget_Clips\` (a different target). In 2026.4 it is the same 69 colours as \`CPTarget_Tracks\`.
- **A clip's colour cannot be read back** over PTSL: it is not in ExportSessionInfoAsText and no getter returns it. Do not claim to have verified clip colours.

Clip locks:
- **Locks can only be set when a clip is spotted**: SpotClipsByID \`clip_instance_attributes.locked_states\` (\`CILState_TimeLocked\`, \`CILState_EditLocked\`). There is no command to lock or unlock a clip already on a track, and none that reads a clip's lock state.
- Spotting over a time-locked clip trims it. Spotting over an edit-locked clip also trims it, with the warning "This command will affect one or more locked clips" and status \`Completed\`.
- ⚠️ **Clear cuts through an edit-locked clip**, with status \`Completed\` and no warning. A lock does not protect a clip from PTSL edits.
- ⚠️ **CreateFadesBasedOnPreset over an edit-locked clip returns \`Completed\` and makes no fade.** Only reading the session back shows it is missing: fades appear in ExportSessionInfoAsText track listings as \`(fade in)\`, \`(fade out)\` and \`(cross fade)\` rows. \`create_fade\` compares the listing before and after and reports this.

### Export
- **ExportClipsAsFiles**: Export clips as audio files
- **ExportMix**: Export mix as audio file
- **ExportSessionInfoAsText**: The whole session as text — every track, every clip with start/end/duration per channel, plus markers. With \`output_type: "ESIOType_String"\` the report comes back in \`session_info\` and nothing is written to disk; the \`get_session_info_text\` tool wraps this and is the best way to verify session contents.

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
    "time_properties": "TProperties_Marker",
    "reference": "MLReference_Absolute",
    "location": "MarkerLocation_NamedRuler",
    "track_name": "Markers"
  }
}

{
  "command": "CreateMemoryLocation",
  "params": {
    "name": "Verse 1",
    "start_time": "00:00:08:00",  // Timecode format
    "time_properties": "TProperties_Marker",
    "location": "MarkerLocation_NamedRuler",
    "track_name": "Markers"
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

### Import audio onto a named track (keeps names under your control)
\`\`\`json
// Step 1: Import into the clip list only
{
  "command": "ImportAudioToClipList",
  "params": {
    "file_list": ["/path/to/Click.wav"],
    "audio_operations": "AOperations_CopyAudio"
  }
}

// Step 2: Create the destination track yourself
{
  "command": "CreateNewTracks",
  "params": {
    "number_of_tracks": 1,
    "track_name": "Click",
    "track_type": "TType_Audio",
    "track_format": "TFormat_Mono",
    "track_timebase": "TTimebase_Samples"
  }
}

// Step 3: Spot the clip (clip ids come from step 1's response)
{
  "command": "SpotClipsByID",
  "params": {
    "src_clips": ["<clip id>"],
    "dst_track_name": "Click",
    "dst_location_data": {
      "location_type": "SLType_Start",
      "location": { "location": "0", "time_type": "TLType_Samples" }
    }
  }
}
\`\`\`
Prefer this to \`Import\` with \`MDestination_NewTrack\`, which names the new track after the source file's **full path** with slashes turned to underscores (e.g. \`_Music_Project_Audio_Click\`).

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
- \`header.status\`: "Completed" or "Failed" ("Completed" does not mean every field was understood — see Probing pitfalls)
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
- ⚠️ EXACT casing/spelling matters — these are protobuf enum names, not free text. Folder types are **one word, no underscore** (\`TType_BasicFolder\`, \`TType_RoutingFolder\`) and VCA is \`TType_Vca\` (NOT \`TType_VCA\`). There is no \`TType_Routing\`. An unrecognized name is silently coerced to enum value 0, and Pro Tools then rejects the call with the misleading error **"Unknown track type: 0"** — if you see that, the \`track_type\` string is wrong, not the rest of the request. (\`ptsl_command\` now corrects case/underscore slips and reports the correction.)
- To make a **routing/summing folder** (auto-creates its stereo summing bus once it has members) use \`track_type: "TType_RoutingFolder"\` with \`track_format: "TFormat_Stereo"\`; a plain visual folder is \`TType_BasicFolder\`.
- **Conductor and marker ruler tracks cannot be created.** \`TType_Tempo\`, \`TType_Meter\`, \`TType_KeySignature\` and \`TType_Markers\` are declared in TrackType to describe tracks in GetTrackList; CreateNewTracks rejects them ("Unknown track type: 6", "…: 7").

### Enums that are easy to take from the wrong family
A wrong enum name fails with a bare "is invalid" that does not say which enum was expected. \`ptsl_command\` checks every enum field against the proto before sending and names the expected enum, but know these:
- \`audio_data.audio_operations\` (Import) and \`audio_operations\` (ImportAudioToClipList) take **AudioOperations**: \`AOperations_AddAudio\`, \`AOperations_CopyAudio\`, \`AOperations_ConvertAudio\`, \`AOperations_Default\`. Not the similarly named AudioMediaOptions (\`AMOptions_CopyFromSourceAudio\`, …), which is for session import.
- \`location_data.location_type\` takes a **SpotLocationType** — which point of the clip is placed: \`SLType_Start\`, \`SLType_SyncPoint\`, \`SLType_End\`. The \`location\` object nested inside it takes the **TimelineLocationType** (\`time_type: "TLType_Samples"\`). Two different enums, one field apart:
\`\`\`json
"location_data": {
  "location_type": "SLType_Start",
  "location": { "location": "48000", "time_type": "TLType_Samples" }
}
\`\`\`

### Probing pitfalls
- **Unknown JSON fields are silently ignored.** A command given a field that does not exist still returns \`Completed\`, so success is never evidence that a field was understood. Verify optional fields by their effect. \`ptsl_command\` warns about fields that are not in the proto.
- **File existence is checked before file format.** \`Import\` of a path that does not exist fails with "The system cannot find the file specified" whatever the extension, so probing which formats are accepted needs real files.
- **Importing a session needs every \`session_data\` field**, including \`audio_handle_size\` (0), \`track_data_preset_path\` (""), \`timecode_mapping_start_time\` and \`adjust_session_start_time_to_match_source\`. Without them \`IType_Session\` fails with only the name of the missing field, or "unknown error". Imported tracks keep their ids from the source session unless those are taken.
- **MIDI import goes in as audio, and opens a dialog.** \`Import\` has no MIDI type. A \`.mid\` as \`IType_Session\` makes Pro Tools assert (\`PtSess_XChg.cpp\`). As \`IType_Audio\` (\`MDestination_NewTrack\`, \`MLocation_Spot\`) Pro Tools recognises the file and opens **MIDI Import Options**, and the call blocks until the dialog is answered. \`ptsl_command\` refuses \`.mid\`/\`.midi\` paths; the \`import_midi\` tool sends the import and answers the dialog with a posted Return (Windows). Return accepts the options as last set, so check what arrived: on 2026.4 a format 1 file came in as one stereo instrument track per MIDI track, named from its track names, timing kept.

### Batch jobs
CreateBatchJob puts Pro Tools behind a progress modal for a run of commands; GetBatchJobStatus, CompleteBatchJob and CancelBatchJob manage it (all take \`{ "id": "..." }\`).
\`\`\`json
{ "command": "CreateBatchJob", "params": { "job": { "name": "Building session", "timeout": 30000, "is_cancelable": true, "cancel_on_failure": false } } }
\`\`\`
- **Commands inside a job need the job's id** in the request header (\`versioned_request_header_json\`: \`{"batch_job_header": {"id": "...", "progress": N}}\`). Without it Pro Tools postpones them until the job ends, which looks exactly like a hang. This server attaches the header automatically to everything it sends after a CreateBatchJob it made, until CompleteBatchJob, CancelBatchJob or the timeout; pass \`batch_job_progress\` to \`ptsl_command\` to report progress.
- **The job's modal blocks keyboard input to Pro Tools**, so anything done through the GUI — such as a key binding for something PTSL cannot do, like making a playlist — cannot happen inside a job.
- **Set \`timeout\` rather than relying on CancelBatchJob.** It is an inactivity timeout in milliseconds: the job is cancelled after that long with no request carrying its id. \`ptsl_command\` sets 30000 if none is given.
- ⚠️ **A job that cannot be cancelled wedges the feature.** After one CancelBatchJob failed, CreateBatchJob answered "Cannot create batch job while Pro Tools has another modal dialog open" indefinitely, with no dialog present. Only restarting Pro Tools clears it; nothing else is affected. This server reports that refusal as a restart instruction.

### Long, heavy runs degrade Pro Tools
After several thousand PTSL calls, commands can start failing with messages containing \`access violation\` or \`Assertion in "...Cmn_Handle.h", line 98\`. These are not request errors: Pro Tools itself is in a bad state. The command may have partly or fully worked anyway (a DeleteTracks that reported the assertion had deleted every track), and everything after is unreliable. **Do not retry — restart Pro Tools**, then check the session state; a fresh Pro Tools runs the same work cleanly. This server reports these errors as a restart instruction.

### TrackFormat (\`track_format\`)
- \`TFormat_Mono\`, \`TFormat_Stereo\`, \`TFormat_LCR\`, \`TFormat_LCRS\`, \`TFormat_Quad\`
- \`TFormat_5_0\`, \`TFormat_5_1\`, \`TFormat_5_0_2\`, \`TFormat_5_1_2\`, \`TFormat_5_0_4\`, \`TFormat_5_1_4\`
- \`TFormat_6_0\`, \`TFormat_6_1\`, \`TFormat_7_0\`, \`TFormat_7_1\`, \`TFormat_7_0_2\`, \`TFormat_7_1_2\`, \`TFormat_7_0_4\`, \`TFormat_7_1_4\`, \`TFormat_9_1_6\`, etc.

### TrackTimebase (\`track_timebase\`)
- \`TTimebase_Samples\` — for audio, aux, master tracks (use this by default)
- \`TTimebase_Ticks\` — for MIDI and instrument tracks
- \`TTimebase_None\`

### SignalPathType (\`signalpath_type\`)
- \`SPType_Bus\` — internal bus. ⚠️ Refused by PT 2025.10 and 2026.4: "Creating signal paths of type 'SPType_Bus' is not yet implemented." Create busses manually in I/O Setup.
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
Pass either \`track_names\` or \`track_ids\`. \`signalpath_ids\` come from CreateSignalPath responses (or GetTrackMainOutputAssignments on an existing track). ⚠️ The ids change every time a session is opened: never keep one across a reopen.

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

### Folder membership
CreateNewTracks has no parent-folder field; \`insertion_point_position\` does two different jobs depending on its value:

| \`insertion_point_position\` | \`insertion_point_track_name\` | Result |
| --- | --- | --- |
| \`TIPoint_Before\` | a folder | sibling, *beside* the folder |
| \`TIPoint_After\` | a folder | sibling, *beside* the folder |
| \`TIPoint_First\` | a folder | **inside** the folder, at the top |
| \`TIPoint_Last\` | a folder | **inside** the folder, at the bottom |

⚠️ The trap: \`TIPoint_After\` against a folder looks like "inside" in the GUI, returns \`Completed\`, and produces the right visual order — but nothing is nested. Only \`parent_folder_name\` in GetTrackList reveals it. Anchoring Before/After to a track that is already *inside* a folder creates a sibling of that track, so it also lands in the folder.

It recurses: a folder created with \`TIPoint_Last\` inside another folder becomes a child folder, and its own children then name *it*. A tree of any depth rebuilds by walking it and appending each track with \`TIPoint_Last\` against its parent's name.
\`\`\`json
{
  "number_of_tracks": 1,
  "track_name": "Strings",
  "track_type": "TType_BasicFolder",
  "track_format": "TFormat_None",
  "track_timebase": "TTimebase_Samples",
  "insertion_point_position": "TIPoint_Last",
  "insertion_point_track_name": "Orchestra"
}
\`\`\`
The \`create_track\` tool does this with \`parent_folder\` and verifies the result.

Limits:
- The folder is addressed **by name**, so a folder whose name is shared with another track cannot be targeted.
- There is **no command to move an existing track into a folder** (\`parent_folder_id\`/\`parent_folder_name\` are read-only).
- Selecting tracks and then creating a folder does **not** sweep the selection in, for either folder type.
- Routing folders (\`TType_RoutingFolder\`) auto-create their summing bus once they have members, but a track created inside one over PTSL keeps the main output.

### Memory location time formats
\`start_time\` accepts samples (\`"48000"\`), bars/beats, or timecode (\`"00:00:08:00"\`). Set \`reference\` explicitly (\`MLReference_Absolute\` for samples): positions are reported back in the marker's reference, so a \`MLReference_BarBeat\` marker comes back in bar|beat.

## High-Level Tools vs Raw Commands

For common operations, use the high-level tools (get_track_list, set_track_mute, etc.) which handle error checking and formatting.

PREFER these typed track tools over raw \`ptsl_command\` — their input schemas validate the enums so calls can't fail on a bad value, and \`set_track_color\` handles the index off-by-one and color-name lookup for you:
- \`create_track\` — CreateNewTracks with schema-validated track_type/format/timebase (no more "Unknown track type: 0"), and \`parent_folder\` to create inside a folder.
- \`get_session_info_text\` — the whole session as text, for verifying what is actually on the timeline.
- \`rename_track\` — RenameTargetTrack, reporting the applied name and the renamed target playlist.
- \`create_fade\` — fades on the right tracks regardless of the "Link Track and Edit Selection" setting.
- \`group_clips\` — GroupClips on exactly these tracks and range, confirmed from the session text.
- \`get_media_file_info\` — GetMediaFileInfo for one or more file ids.
- \`import_midi\` — Import a .mid onto new tracks, answering the MIDI Import Options dialog (Windows), and report the tracks, markers and tempo that arrived.
- \`delete_tracks\` — with \`keep_alternate_playlists\` to free names for reuse.
- \`set_track_color\` — pass \`color_index\` (1-based, verbatim) OR \`color\` (curated name like "red"/"purple", or a hex). Named colors resolve to fixed, consistent palette indices.
- \`get_color_palette\` — returns parsed entries with the ready-to-use \`color_index\`, RGB, and a hue label.
- \`set_track_height\`, \`delete_tracks\`, \`route_track_output\` (get/assign/clear main output; assign by \`bus_name\`, \`like_track\` or ids).
- \`create_bus\` — CreateSignalPath, remembering the id. Pro Tools 2025.10 and 2026.4 refuse it.
- \`find_buses\` — ids of existing mono and stereo buses, by routing a temporary track to each signal path. Routing by name does this by itself when it has to, so renamed buses need no announcement. PTSL never gives a bus's name and id together; for a bus in use, copy the output of a routed track with \`like_track\`.
- \`bounce_versions\` — ExportMix for a list of mix, mute, solo and per-track versions, over one session or a queue. Mutes and solos are restored and each file is checked.
- \`create_session\`, \`import_stems\`, \`import_session_tracks\` — build a session from a template, audio files and other sessions.
- \`organize_tracks\`, \`clean_up_names\`, \`strip_silence\` — tidy an existing session.
- \`snapshot_tracks\` / \`restore_tracks\` — Pro Tools does not undo mutes, solos, outputs or heights. Take a snapshot before changing them.
- \`analyze_audio_files\` — level, fake stereo, tempo and key of files on disk.
Tools that change many things take \`dry_run\`, true by default: show the user the plan, then run with \`dry_run: false\`.
Use raw \`ptsl_command\` only for commands without a dedicated tool.

Use \`ptsl_command\` for:
- Advanced operations not covered by high-level tools
- Chaining multiple commands for complex workflows
- Exploring PTSL capabilities
`;

/** Every command in the loaded PTSL.proto, with what it takes to run it. */
function commandInventory(client: PTSLClient): string {
  let registry;
  try {
    registry = client.getCommandRegistry();
  } catch (error) {
    return `\n## All Commands\n\nThe command list is unavailable: ${error}\n`;
  }

  const rows = registry.names().map((name) => {
    const group = COMMAND_PERMISSION_GROUPS.get(name);
    const access = READ_ONLY_COMMANDS.has(name)
      ? 'always allowed'
      : group
        ? `\`${group}\``
        : 'blocked (unclassified)';
    return `| ${name} | ${access} |`;
  });

  return `
## All Commands

Generated from the loaded PTSL.proto (${rows.length} commands). "Always allowed" commands need no permissions; the others need their group in \`ALLOW_WRITES\`. Exports to the system temp directory are allowed without the \`export\` group.

| Command | Permission |
| --- | --- |
${rows.join('\n')}
`;
}

export function buildReference(client: PTSLClient): string {
  return STATIC_REFERENCE + commandInventory(client);
}
