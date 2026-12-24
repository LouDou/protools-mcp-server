# CR24 — Clean up track names

**Status:** Implemented in `3d14b21`. Tested against a simulated Pro Tools, not live.

**Severity: low.** Duplicating, comping and exporting leave endings on names:
`Vox.dup1`, `Vox.01`, `Vox copy`, `Vox.wav`.

**Change:** `clean_up_names` removes those endings. Tracks left with the same
name are numbered in session order: `Vox`, `Vox.dup1`, `Vox.dup1.03` become
`Vox 1`, `Vox 2`, `Vox 3`. `dry_run` is the default and returns old → new.

- A name that is already clean and unique is left alone.
- No track is given a name that a track outside the run holds.
- Where one track needs a name another still holds, it goes through a temporary
  name.
- Names are saved as a snapshot first, so
  `restore_tracks` with `fields: ["name"]` reverses it.

Renaming a track renames its target playlist ([CR6](cr06-rename-track.md)). A
name held by an orphan playlist ([CR7](cr07-orphan-playlists.md)) cannot be seen
in advance, so the applied name is read back.
