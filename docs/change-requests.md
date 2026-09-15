# Change requests

Findings from building an external PTSL client that also apply to this
server. Recorded here
rather than acted on, since the work was done in a separate repository.

Everything below was tested live against **Pro Tools 2026.4.0** with the
2026.04 SDK proto.

---

## CR1 — Folder tracks: children can be created, and the obvious way is wrong

**Severity: high.** This is the known folder/child-track problem, and it has a
clean answer.

`CreateNewTracks` has no `parent_folder` field, which makes it look as though
folder membership is unreachable. It is not. `insertion_point_position` does
**two different jobs** depending on its value:

| `insertion_point_position` | `insertion_point_track_name` | Result |
| --- | --- | --- |
| `TIPoint_Before` | a folder | sibling, *beside* the folder |
| `TIPoint_After` | a folder | sibling, *beside* the folder |
| `TIPoint_First` | a folder | **inside** the folder, at the top |
| `TIPoint_Last` | a folder | **inside** the folder, at the bottom |

The trap is that `TIPoint_After` is the intuitive choice — "insert after the
folder track, which in the GUI means inside it" — and it *succeeds*. It returns
`Completed` and produces a track list in the right visual order. Only
`parent_folder_name` reveals that nothing was nested. A caller checking status
codes will believe it worked.

It recurses: a folder created with `TIPoint_Last` inside another folder becomes
a child folder, and its children then name *it*. A three-deep tree rebuilds
exactly by walking it and appending each track with `TIPoint_Last` against its
parent's name.

```js
// inside "Taylors"
{ number_of_tracks: 1, track_name: 'Taylor 04-13 #1',
  track_type: 'TType_BasicFolder', track_format: 'TFormat_None',
  track_timebase: 'TTimebase_Samples',
  insertion_point_position: 'TIPoint_Last',
  insertion_point_track_name: 'Taylors' }
```

**Suggested change:** give `create_track` an optional `parent_folder` argument
that maps to `TIPoint_Last` + `insertion_point_track_name`, and document that
`TIPoint_After` does not nest. Note the destination is addressed **by name**, so
duplicate track names make a folder unaddressable.

What does *not* work, though the GUI does it: selecting tracks and then creating
a folder does not sweep the selection in, for either folder type.

---

## CR2 — `CommandId` has drifted from the proto, and will keep drifting

**Severity: high.** `src/grpc/commands.ts` hand-maintains the enum. Against the
2026.04 proto's 153 commands it exposes **67**, so 86 are unreachable through
`ptsl_command` even though the server already loads the proto that defines them.

Unreachable commands include much of what any session-building client needs:

```
Import  ImportAudioToClipList  CreateAudioClips  SpotClipsByID  Spot
RenameTargetTrack  SetTrackTimebase  SetTrackInactiveState  SetTrackHiddenState
SetTrackFrozenState  SetSessionStartTime  SetSessionBitDepth  SetSessionLength
GetTimeAsType  GetMediaFileInfo  GetEditSelection  GroupClips  BounceTrack
```

`GetPlaylistElements` runs the other way: it is still listed as command 158 but
**no longer exists** in 2026.4, and calling it fails.

**Suggested change:** read the enum from the loaded proto instead of
transcribing it. The server already parses `PTSL.proto`, so the map is a few
lines and can never fall out of step:

```ts
const enumType = protoDescriptor.ptsl.CommandId;
const commandIds = Object.fromEntries(
  enumType.type.value.map((v: any) => [v.name, v.number])
);
```

Accept both the `CId_`-prefixed names and the legacy aliases — PTSL renamed
every command in 2025.06 and kept the old names, so callers use both.

Keep the permission groups as a hand-maintained table keyed by name; that is a
policy decision and *should* be explicit. It is only the command inventory that
should be derived.

---

## CR3 — Enum-name confusion goes well beyond track types

**Severity: medium.** The existing `TRACK_TYPE_ALIASES` fix is the right idea
applied to one case out of several. The pattern that makes these expensive: a
wrong enum name is reported as *invalid*, but with no hint that a
similarly-named enum was picked from the wrong family.

Confirmed mix-ups, each of which cost a round trip:

| Field | Wrong (plausible) | Correct |
| --- | --- | --- |
| `audio_data.audio_operations` | `AMOptions_CopyFromSourceAudio` | `AOperations_CopyAudio` |
| `location_data.location_type` | `TLType_Samples` | `SLType_Start` |

`location_type` is especially nasty: it takes a **`SpotLocationType`**
(Start / SyncPoint / End) while the `location` nested *inside it* takes a
`TimelineLocationType` (`TLType_Samples`). Two different enums, one field apart.

**Suggested change:** extend the alias/validation layer to `AudioOperations`
and `SpotLocationType`, and on an "is invalid" error name the enum the field
actually expects and list its values.

---

## CR4 — Two behaviours worth documenting, because they make probing misleading

**Severity: medium.** Both cost real debugging time and neither is discoverable.

**Unknown JSON fields are silently ignored.** `GetSessionName` with a parameter
that cannot possibly exist returns `Completed`. So a successful response is
never evidence that a field was understood — anything optional has to be
verified by its effect. Worth a line in the `ptsl_command` tool description,
since an LLM caller will otherwise read `Completed` as confirmation.

**File existence is checked before file format.** `Import` against a path that
does not exist fails with "The system cannot find the file specified" whatever
the extension, so probing which formats are accepted requires real files.

---

## CR5 — Smaller notes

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
