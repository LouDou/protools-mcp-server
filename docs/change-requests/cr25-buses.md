# CR25 — Create buses, and route to them by name

**Status:** Implemented in `f21be80`. Pro Tools 2026.4 refuses to create the bus. Finding the 12 default buses and routing to one by name are verified live on 2026.4; mono buses and an unused folder bus are tested against a simulated Pro Tools only.

**Severity: medium.** `route_track_output` takes signal path ids, which are hard
to come by.

**Pro Tools 2025.10 and 2026.4 refuse to create a bus:** `CreateSignalPath` with
`SPType_Bus` answers "not yet implemented".

**What PTSL offers:**

- `CreateSignalPath` returns the new path's id and name.
- `GetExportMixSourceList` returns names of buses and outputs, without ids. It
  lists a bus only while something uses it.
- `GetTrackMainOutputAssignments` returns ids, without names.
- Ids change every time a session is opened, so a remembered id is only used
  until then.
- Assigning an id that does not exist is refused.

No command links a name to an id for a bus that already exists, but two together
do: route an empty track to an id, and the name that appears is that
id's bus.

**On 2026.4, signal path ids are numbers in runs, with gaps.** In a session with the 12
default buses, the main output is `0x30000301`, Bus 1-2 is `0x30000304` to `306`,
and so on in threes to Bus 23-24. The bus of a routing folder made afterwards is
at `0x30000350` to `352`, after a gap of 40.

A stereo bus has three ids: the pair, left and right. All three can be the output
of a stereo audio track, which then plays on one side only if the id is left or
right. The pair is first for the default buses and last for the folder's bus. A
stereo master fader accepts only the pair, which tells them apart.

**Change:**

- `create_bus` creates a bus and remembers its id for the session, under
  `~/.protools-mcp/buses.json`. It refuses a name that is already taken. Where
  Pro Tools refuses, the error gives the alternatives: make the bus in
  I/O Setup, or use an existing one through `find_buses`.
- `route_track_output` with `action: "assign"` also accepts `bus_name`, for a
  remembered bus, or `like_track`, to copy another track's output. `organize_tracks`
  and `import_stems` take a bus name as `output_bus`.
- Buses get renamed, made and deleted in Pro Tools while the server runs, and
  nothing announces it. So before routing by name, a bus that is not in use is
  tried with a temporary track: a remembered id that shows another name takes
  that name, one that shows none is forgotten, and a name that is still unknown
  is searched for. After routing, the bus has to be in use and no other may have
  come into use; otherwise the outputs are put back and the id is forgotten.
  One case cannot be seen: buses that are all in use and have traded names.
- `find_buses` finds existing buses as described above, with a temporary audio
  track and master faders that it deletes and checks are gone. It remembers the
  ids like those of created buses. The search starts at the outputs of the
  tracks and goes up, then down, until 96 ids in a row do not exist, or for 40
  seconds; another run skips the buses found so far. An id counts only if the ids on both
  sides of its bus were tried, and a bus that something else starts using during
  the search is left out. It never changes the output of a track in the
  session, so a bus that is already in use cannot be found, and `like_track`
  serves for that. Buses that are neither mono nor stereo are only named.
