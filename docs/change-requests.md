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

---

# Round 2

CR1–CR5 were implemented in `efa5011`. These came later, from the full
conversion: comps on playlists, fades, colours and long runs. All were tested
live against **Pro Tools 2026.4.0**.

---

## CR6 — Renaming a track works, and it renames the playlist too

**Severity: medium.** A request to rename a track once failed through this
server. That was before CR2: `RenameTargetTrack` was one of the 86 unreachable
commands. It is reachable now through `ptsl_command`, but there is still no
first-class tool, and it has two behaviours a caller needs to know about.

```js
{ command: 'RenameTargetTrack', params: { current_name: 'Vox.03', new_name: 'Vox' } }
```

- **It renames the track's target playlist.** A track is named after its target
  playlist, so these are the same operation. A caller can name each alternate
  playlist this way: make it the target, rename the track, and move on.
- **Creating a playlist renames the track.** When a new playlist is made on
  `PL Test`, the track becomes `PL Test.01`. Anything holding track *names*
  loses the track at that point. Track *ids* survive renames. `SpotClipsByID`
  accepts `dst_track_id`, and `SetTrackColor` accepts `track_ids`.

**Suggested change:** a `rename_track` tool that reports the playlist rename in
its reply, and a note in the reference that ids, not names, are the stable way
to address a track.

---

## CR7 — `delete_tracks` leaves orphan playlists that keep their names

**Severity: medium.** `DeleteTracks` keeps alternate playlists by default.
Those orphan playlists still own their names. Delete `Lead Vocal`, which had
alternates, create `Lead Vocal` again, and Pro Tools names the new track
`Lead Vocal 1`. Nothing reports this. It surfaces later, when something
addresses the track by name.

```js
delete_track_behavior_options: {
  keep_folder_members: false, keep_alternate_playlists: false, coalesce_automation: false,
}
```

**Suggested change:** expose `keep_alternate_playlists` (and the other two) on
`delete_tracks`, and say in the description what keeping them does to reused
names. `create_track` already reads `created_track_names`. It could flag a
created name that differs from the one requested.

---

## CR8 — Fades land on the wrong track unless edit and track selection are linked

**Severity: high for anyone making fades.** `CreateFadesBasedOnPreset` acts on
the *edit* selection. `SelectTracksByName` changes the *track* selection. With
Pro Tools' "Link Track and Edit Selection" off, the tracks highlight correctly
but the fade goes wherever the edit selection last was. In testing, one
track's fades never appeared and turned up as stray crossfades on another
track. Every call returned `Completed`.

What makes it reliable:

1. `GetEditModeOptions`, then `SetEditModeOptions` with
   `link_track_and_edit_selection: true`. Restore the user's value afterwards.
2. `SelectTracksByName` with `selection_mode: 'SMode_Replace'`, stated
   explicitly.
3. `SetTimelineSelection` over the range, then `CreateFadesBasedOnPreset`.

**A butted edit needs the selection one sample off it.** A selection that
starts exactly on the edit between two clips makes a crossfade, or nothing,
rather than a fade in on the second clip. Selecting from `start + 1` for a fade
in, and to `end - 1` for a fade out, gives the plain fade. With
`auto_adjust_bounds` it still covers the full length.

**Suggested change:** a `create_fade` tool that does the three steps above and
restores the option. At minimum, a reference note on
`CreateFadesBasedOnPreset` saying it follows the edit selection, not the track
selection.

---

## CR9 — Clip colours, and a palette target the tool cannot ask for

**Severity: low.**

- `SpotClipsByID` sets a clip's colour through
  `clip_instance_attributes.color_index`. Like `SetTrackColor`, it is
  **1-based**, and `0` is rejected.
- The clip palette is `CPTarget_ClipInstances` (2). `get_color_palette` offers
  `CPTarget_Clips` (3), which is a different target, and not
  `CPTarget_ClipInstances`. In 2026.4 the Tracks and ClipInstances palettes are
  the same 69 colours, so the track palette is safe to use for clips. The enum
  should still list the target that matches the command.
- **A clip's colour cannot be read back** over PTSL. It is not in
  `ExportSessionInfoAsText`, and no getter returns it. Worth saying, so a
  caller does not claim it verified clip colours.

---

## CR10 — Opening a session with forward slashes breaks saving later

**Severity: medium.** Pro Tools reports a session's path using the separators it
was opened with. `OpenSession` with `E:/Sessions/X/X.ptx` succeeds,
but afterwards:

- `SaveSessionAs` fails with `Cmn_CancelException`;
- Auto Backup fails minutes later with a modal about the backup path, which
  shows mixed separators (`e:\Session File Backups\/Sessions/...`).

Opening the same session with backslashes avoids both.

**Suggested change:** normalise `session_path` to backslashes on Windows in
`OpenSession`, `SaveSessionAs` and `CreateSession` before sending it.

---

## CR11 — Pro Tools degrades over long heavy runs, and says so in errors

**Severity: medium.** After a long run of several thousand PTSL calls, commands
start failing with messages containing `access violation` or
`Assertion in "...Cmn_Handle.h", line 98`. Sometimes the command half works,
too. A `DeleteTracks` that reported the assertion had in fact deleted every
track. Whatever the caller does next is unreliable until Pro Tools is
restarted, and a fresh restart ran the same work clean.

**Suggested change:** recognise these two messages in `ptslError` and say
plainly that Pro Tools should be restarted, and that the session state may not
match what was reported. Do not present them as ordinary request errors, which
invites a retry.

---

## CR12 — Notes on playlists

**Severity: low; documentation.**

- **`SpotClipsByID` places on the track's *target* playlist,** not its main
  one. So PTSL can fill any playlist, once it is the target.
- **PTSL cannot create or select a playlist.** No command does it. A client can
  bind Pro Tools' "New playlist on selected tracks" to a plain `\` and send
  the key.
  Pro Tools ignores injected modifier chords, so the binding must be unmodified.
  With one track selected Pro Tools shows a name prompt; with several it does
  not. The reference could say this directly, rather than leave a caller to
  search for a command that does not exist.
- The reference's "Playlists (lanes in Pro Tools UI)" conflates the two:
  playlists are *shown* in playlist lanes, but a track has one target playlist.
  Only that one appears in `ExportSessionInfoAsText`, and only that one is what
  `SpotClipsByID` places on.

---

## CR13 — Clip names ending in a channel label are refused

**Severity: medium.** Found on a full conversion, where it failed 240 clips of
one track. `CreateAudioClips` refuses a clip name that ends in a space, `.` or
`-` followed by a speaker channel label, in any case, for mono and stereo clips
alike:

```
Invalid clip name 'Piano Front R', consider using 'Piano Front'; No audio clips were created.
```

Measured refused: `L R C S M Ls Rs LFE Lc Rc Cs Lss Rss Lsr Rsr Lw Rw Lf Ltf
Rtf Ltm Rtm Ltr Rtr Lts Rts`. Accepted: the same labels after `_` (`Front_R`),
or with no separator, and `Lt`, `Rt`, `Left`, `Right`, `Sl`, `Sr`, `X`, `Y`,
`Z`, `W`, `A`, `B`, digits, and `(R)`. Track names are not affected. Pro Tools
presumably reserves the pattern because it names a multichannel clip's
channels `Name.L`, `Name.R`.

**Suggested change:** in any tool that names clips, validate against this
pattern first and either rename (`_` instead of the separator) or reject with
the reason, rather than passing Pro Tools' error through.
