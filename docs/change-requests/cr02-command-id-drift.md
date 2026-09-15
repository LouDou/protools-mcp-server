# CR2 — `CommandId` has drifted from the proto, and will keep drifting

**Status:** Implemented in `efa5011`.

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
