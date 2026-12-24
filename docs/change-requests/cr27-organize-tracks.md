# CR27 — Name, colour and route existing tracks in one call

**Status:** Implemented in `c990980`. Tested against a simulated Pro Tools, not live.

**Severity: medium.** Tidying a session someone else made means many small
calls, with nothing to put it back.

**Change:** `organize_tracks` takes a list of tracks with any of a new name,
colour, height and output, and applies it. `use_rules` fills in what is not
given from the rules in [CR22](cr22-import-stems.md). `dry_run` is the default.
A snapshot is saved first.

**Limits:** PTSL cannot move an existing track into a folder, so a rule's folder
is reported where the track is elsewhere, and not applied.
