# CR29 — Set up mix groups from a tracking session

**Status:** Implemented. Creating and routing a group are verified live on 2026.4; the check after the manual steps is tested against a simulated Pro Tools only.

**Severity: medium.** Turning a tracking session into a mix session repeats one
pattern for drums, vocals, backing vocals, guitars and so on:

```
[]Drums        routing folder
  ΣDrums       sum aux, routed to []Drums
  Para_Drums   parallel aux, fed by a send on ΣDrums, routed to []Drums
  BD In ...    the recorded tracks, routed to ΣDrums
```

**What PTSL offers:** creating folders and auxes, creating a track inside a
folder, setting main outputs, and track colours.

**What it does not:** moving a track into a folder, setting a track's input,
adding a send, renaming or colouring a bus. A routing folder created over PTSL
has no bus as its input.

**Change:**

- `set_up_boxed_groups` takes groups of existing tracks. It creates the folder
  before the first track, with the auxes inside, routes the tracks to the sum's
  bus and the auxes to the folder's bus, and gives the folder the output the
  tracks had. It uses buses that carry the names of the group's parts, or else
  the next default stereo buses (`Bus 1-2`, ...) that nothing uses, and stops
  before any change if there are too few.
- The steps PTSL cannot do come back as a checklist with the exact buses. The
  tracks are not duplicated to get them into the folder: that would lose
  plug-ins, automation and playlists.
- The groups and their buses are kept in `~/.protools-mcp/groups.json` by session,
  so a later call does not take a bus that only an input or a send uses, which
  PTSL does not show.
- `check_boxed_groups` reads back what PTSL shows (folder members, outputs, bus
  names) and repeats the steps that are left or cannot be seen.
