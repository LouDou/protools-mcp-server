# CR20 — Save and restore track state

**Status:** Implemented in `7957cef`. Tested against a simulated Pro Tools, not live.

**Severity: medium.** Pro Tools does not undo mutes, solos, output changes or
track heights, so an agent that changes them cannot put them back.

**Change:**

- `snapshot_tracks` saves name, mute, solo, solo safe, height, colour and main
  output for every track, to `~/.protools-mcp/snapshots/<label>.json`.
- `restore_tracks` compares a snapshot with the session, changes only what
  differs, and reads the result back. Without a label it lists the snapshots.

Tracks are matched by id, then by name. A snapshot belongs to one session path
and is refused for any other. Names are restored only when asked for, because
a rename is usually deliberate.

`GetTrackMainOutputAssignments` returns one flat list for all the ids it is
given, so outputs need one request per track.
