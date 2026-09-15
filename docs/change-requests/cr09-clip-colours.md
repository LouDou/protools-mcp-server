# CR9 — Clip colours, and a palette target the tool cannot ask for

**Status:** Implemented in `3e51347`.

**Severity: low.**

- `SpotClipsByID` sets a clip's colour through
  `clip_instance_attributes.color_index`. Like `SetTrackColor`, it is
  **1-based**, and `0` is rejected.
- The clip palette is `CPTarget_ClipInstances` (2). `get_color_palette` offers
  `CPTarget_Clips` (3), which is a different target, and not
  `CPTarget_ClipInstances`. In 2026.4 the Tracks and ClipInstances palettes are
  the same 69 colours, so the track palette is safe to use for clips. The enum
  should still list the target that matches the command.
- **A clip's colour cannot be read back** over PTSL. It is not in
  `ExportSessionInfoAsText`, and no getter returns it. Worth saying, so a
  caller does not claim it verified clip colours.
