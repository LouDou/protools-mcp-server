# CR25 — Create buses, and route to them by name

**Status:** Implemented in `f21be80`. Pro Tools 2026.4 refuses to create the bus; routing by `like_track` is tested against a simulated Pro Tools only.

**Severity: medium.** `route_track_output` takes signal path ids, which are hard
to come by.

**Pro Tools 2025.10 and 2026.4 refuse to create a bus:** `CreateSignalPath` with
`SPType_Bus` answers "not yet implemented".

**What PTSL offers:**

- `CreateSignalPath` returns the new path's id and name.
- `GetExportMixSourceList` returns names of buses and outputs, without ids.
- `GetTrackMainOutputAssignments` returns ids, without names.
- Ids change every time a session is opened, so a remembered id is only used
  until then.

Nothing links a name to an id for a bus that already exists. An id can be had
only from creating the bus, or from a track that is already routed to it.

**Change:**

- `create_bus` creates a bus and remembers its id for the session, under
  `~/.protools-mcp/buses.json`. It refuses a name that is already taken. Where
  Pro Tools refuses, the error gives the alternatives: a bus made in I/O Setup
  and `like_track`.
- `route_track_output` with `action: "assign"` also accepts `bus_name`, for a
  remembered bus, or `like_track`, to copy another track's output. An unknown
  `bus_name` gets an error that says to use `like_track`.
