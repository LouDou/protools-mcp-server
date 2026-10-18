# CR18 — MIDI import works, behind a dialog

**Status:** Implemented (uncommitted).

**Severity: medium.** Measured live on Pro Tools 2026.4.

CR4 recorded that `Import` has no MIDI type, and the server refused `.mid`
paths. That holds for `IType_Session`, which asserts (`PtSess_XChg.cpp`), but
not for `IType_Audio`:

- **`Import` as `IType_Audio` with a `.mid` imports it.** With
  `MDestination_NewTrack` and `MLocation_Spot`, Pro Tools recognises the file
  and opens **MIDI Import Options**. The call blocks until the dialog is
  answered, and every later call queues behind it.
- **The dialog can be answered from outside.** Pro Tools draws it itself
  (`DigiDialogClass`, no child controls), so there is no button to click, but
  a Return posted to the window with `PostMessage` accepts it. A posted message
  reaches the window whether or not Pro Tools has focus.
- **Return accepts the options as last set.** Pro Tools remembers them, so the
  result must be checked rather than assumed.
- **What arrives:** a format 1 file comes in as one stereo instrument track per
  MIDI track (`TT_Instrument`, `TF_Stereo`), named from its track-name events;
  an unnamed track is called `MIDI`. Timing is kept from the session start, and
  the file's markers arrive as bar|beat points.
- **The spot location is ignored.** A request spotted at 88200 samples still
  placed the file at the session start; placement follows the dialog's own
  Location option.
- **A tempo map arrives with the file.** A 100 bpm file moved bar 2 from 88200
  to 105840 samples (44.1 kHz), so asking where bar 2 falls tells whether a map
  came in, except for a file that is itself 120 bpm 4/4.

**Change:** an `import_midi` tool (Windows only) sends the import while a
PowerShell watcher posts Return to any dialog titled `*MIDI Import*`, leaving
other dialogs alone and reporting them. It then reports the new tracks, the
markers added and where bar 2 falls. `ptsl_command` still refuses `.mid` paths,
now pointing to the tool.
