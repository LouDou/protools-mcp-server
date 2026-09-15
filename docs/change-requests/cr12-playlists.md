# CR12 — Notes on playlists

**Status:** Implemented in `3e51347`.

**Severity: low; documentation.**

- **`SpotClipsByID` places on the track's *target* playlist,** not its main
  one. So PTSL can fill any playlist, once it is the target.
- **PTSL cannot create or select a playlist.** No command does it. A client can
  bind Pro Tools' "New playlist on selected tracks" to a plain `\` and send
  the key.
  Pro Tools ignores injected modifier chords, so the binding must be unmodified.
  With one track selected Pro Tools shows a name prompt; with several it does
  not. The reference could say this directly, rather than leave a caller to
  search for a command that does not exist.
- The reference's "Playlists (lanes in Pro Tools UI)" conflates the two:
  playlists are *shown* in playlist lanes, but a track has one target playlist.
  Only that one appears in `ExportSessionInfoAsText`, and only that one is what
  `SpotClipsByID` places on.
