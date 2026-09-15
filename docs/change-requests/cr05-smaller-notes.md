# CR5 — Smaller notes

**Status:** Implemented in `efa5011`.

- **`Import` to `MDestination_NewTrack` names the track after the source file's
  full path**, slashes to underscores:
  `_Projects_Session Name_..._Audio Click`. For any caller
  that cares about track names, the better route is
  `ImportAudioToClipList` → `CreateNewTracks` → `SpotClipsByID`, which keeps
  name, type and format under the caller's control.

- **`ExportSessionInfoAsText` with `output_type: ESI_String` and
  `location_type: TLType_Samples`** returns the whole session as text — every
  track, every clip with start/end/duration per channel, plus markers. It is by
  far the best verification tool available over PTSL and is currently not
  exposed. Worth a first-class tool.

- **Conductor tracks cannot be created.** `TType_Tempo` (6), `TType_Meter` (8)
  and `TType_KeySignature` (9) are declared in `TrackType` but
  `CreateNewTracks` rejects them — "Unknown track type: 6". They exist to
  *describe* tracks in `GetTrackList`, not to make them. Worth rejecting client
  side with a clear message.

- **Feeding a MIDI file to `Import` as `IType_Session` makes Pro Tools assert**
  (`PtSess_XChg.cpp`, line 5327) and pop a modal dialog. There is no MIDI import
  type in PTSL — only `IType_Session` and `IType_Audio`. Worth rejecting `.mid`
  client side rather than letting it reach Pro Tools.
