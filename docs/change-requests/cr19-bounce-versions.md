# CR19 — Bounce a list of mix versions and stems, for one session or many

**Status:** Implemented in `4692a4f`. Tested against a simulated Pro Tools, not live.

**Severity: high.** Instrumentals, TV mixes, a cappellas and stems are all one
mix with something muted or soloed. PTSL has every piece (`ExportMix`,
`SetTrackMuteState`, `SetTrackSoloState`, `OpenSession`, `CloseSession`), but a
caller doing it step by step can leave a mute behind.

**Change:** `bounce_versions` takes a list of versions and runs it unattended.

| `mode` | Files | State while bouncing |
| --- | --- | --- |
| `mix` | one | as the session is |
| `mute` | one | `tracks` muted as well |
| `solo` | one | only `tracks` soloed |
| `each` | one per track in `tracks` | each soloed on its own (stems) |

- **`dry_run` is the default.** It returns the files, range, source and
  warnings, and changes nothing.
- **Mute, solo, solo-safe and the timeline selection are always restored**, and
  the restore is read back. The state is also saved as a snapshot
  ([CR20](cr20-track-snapshots.md)) before the first change, so it survives the
  server being killed.
- **Aux tracks that are not solo safe go silent when another track is soloed.**
  `solo_safe_tracks` makes them solo safe for the run; the plan warns about any
  that are not covered.
- **Existing files are never overwritten.** A name that is taken stops the plan.
- **The range is sent with each request.** Without `start_time` and `end_time`,
  `ExportMix` exports the whole session, whatever is selected.
- **Every WAV or AIFF result is read back** for level and length. A silent file
  or one of the wrong length is a problem, and one at full scale is noted,
  because `Completed` says nothing about the content.
- **`sessions`** opens each session in turn, bounces it and closes it without
  saving, then reopens the first one. Sessions share version names, so a common
  `directory` gets a subfolder for each. The session that is open must be saved
  first, so it needs `save_open_session: true`.
- **Bounces outlast a tool call.** The work runs as a job: `get_bounce_status`
  waits for or reports on it, `cancel_bounce` stops after the current file.
  Other tools are refused while it runs, since they would alter the bounce. At
  any time, tools that use Pro Tools take turns rather than overlap. A call that
  has waited 30 seconds is given up without being run, naming the tool that is
  running; `stop` and cancelling a batch job do not wait.

**Limits:** inserts and sends cannot be bypassed over PTSL. To leave out master
processing, choose a bus ahead of the master as `mix_source`.
