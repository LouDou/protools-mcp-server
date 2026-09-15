# CR8 — Fades land on the wrong track unless edit and track selection are linked

**Status:** Implemented in `3e51347`.

**Severity: high for anyone making fades.** `CreateFadesBasedOnPreset` acts on
the *edit* selection. `SelectTracksByName` changes the *track* selection. With
Pro Tools' "Link Track and Edit Selection" off, the tracks highlight correctly
but the fade goes wherever the edit selection last was. In testing, one
track's fades never appeared and turned up as stray crossfades on another
track. Every call returned `Completed`.

What makes it reliable:

1. `GetEditModeOptions`, then `SetEditModeOptions` with
   `link_track_and_edit_selection: true`. Restore the user's value afterwards.
2. `SelectTracksByName` with `selection_mode: 'SMode_Replace'`, stated
   explicitly.
3. `SetTimelineSelection` over the range, then `CreateFadesBasedOnPreset`.

**A butted edit needs the selection one sample off it.** A selection that
starts exactly on the edit between two clips makes a crossfade, or nothing,
rather than a fade in on the second clip. Selecting from `start + 1` for a fade
in, and to `end - 1` for a fade out, gives the plain fade. With
`auto_adjust_bounds` it still covers the full length.

**Suggested change:** a `create_fade` tool that does the three steps above and
restores the option. At minimum, a reference note on
`CreateFadesBasedOnPreset` saying it follows the edit selection, not the track
selection.
