# CR17 — Two commands worth exposing

**Status:** Implemented in `2528589`.

- **`GroupClips`** works on the current selection: select tracks, set a
  timeline selection, and the clips inside become a clip group, which
  `ExportSessionInfoAsText` shows as `<track>.grp` spanning the range.
- **`GetMediaFileInfo`** takes a `file_id` and returns the file's sample rate,
  timestamps and SMPTE uid -- useful for checking what was actually imported
  rather than trusting the caller's idea of it.
