# CR20 — Save and restore track state

**Status:** Implemented in `7957cef`. Verified live on 2026.4.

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

Pro Tools gives signal paths new ids every time a session is opened. Outputs are
therefore only restored while the session and its connection have stayed open
since the snapshot; otherwise they are left alone and that is reported.
