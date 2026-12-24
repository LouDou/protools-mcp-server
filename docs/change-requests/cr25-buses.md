# CR25 — Create buses, and route to them by name

**Status:** Open

**Severity: medium.** `route_track_output` takes signal path ids and describes
bus creation as unavailable. `CreateSignalPath` creates one.

**What PTSL offers:**

- `CreateSignalPath` returns the new path's id and name.
- `GetExportMixSourceList` returns names of buses and outputs, without ids.
- `GetTrackMainOutputAssignments` returns ids, without names.

Nothing links a name to an id for a bus that already exists. An id can be had
only from creating the bus, or from a track that is already routed to it.

**Change:**

- `create_bus` creates a bus and remembers its id for the session, under
  `~/.protools-mcp/buses.json`. It refuses a name that is already taken.
- `route_track_output` with `action: "assign"` also accepts `bus_name`, for a
  remembered bus, or `like_track`, to copy another track's output. An unknown
  `bus_name` gets an error that says to use `like_track`.
