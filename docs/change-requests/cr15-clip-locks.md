# CR15 — Clip locks: set only when spotting, and an edit lock blocks fades silently

**Status:** Implemented in `b634491`.

**Severity: medium.**

- `SpotClipsByID` accepts `clip_instance_attributes.locked_states`
  (`CILState_TimeLocked`, `CILState_EditLocked`). There is no command to lock
  or unlock a clip already on a track.
- Spotting over a time-locked clip trims it. Spotting over an edit-locked clip
  also trims it, with the warning "This command will affect one or more locked
  clips" and status `Completed`.
- **`CreateFadesBasedOnPreset` over an edit-locked clip returns `Completed`
  and makes no fade.** Only reading the session back shows it is missing.

- **`Clear` cuts through an edit-locked clip**, with status `Completed` and no
  warning. A lock does not protect a clip from PTSL edits.

**Suggested change:** document that locks can only be set at spot time; and in
any fade tool, check for edit-locked clips in the selection and report them
rather than returning success.
