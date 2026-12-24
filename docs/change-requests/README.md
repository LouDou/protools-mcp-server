# Change requests

Findings from building an external PTSL client that also apply to this
server. One file per request.

Everything was tested live against **Pro Tools 2026.4.0** with the 2026.04 SDK
proto. CR1–CR5 came first; CR6 onward came from the full conversion (comps on
playlists, fades, colours, markers, locks and long runs).

CR19–CR28 cover whole session-preparation and delivery jobs. They are designed
from the proto and the findings above, and are not verified against a running
Pro Tools.

| CR | Title | Status |
| --- | --- | --- |
| [CR1](cr01-folder-tracks.md) | Folder tracks: children can be created, and the obvious way is wrong | Implemented in `efa5011` |
| [CR2](cr02-command-id-drift.md) | `CommandId` has drifted from the proto, and will keep drifting | Implemented in `efa5011` |
| [CR3](cr03-enum-families.md) | Enum-name confusion goes well beyond track types | Implemented in `efa5011` |
| [CR4](cr04-probing-pitfalls.md) | Two behaviours worth documenting, because they make probing misleading | Implemented in `efa5011` |
| [CR5](cr05-smaller-notes.md) | Smaller notes | Implemented in `efa5011` |
| [CR6](cr06-rename-track.md) | Renaming a track works, and it renames the playlist too | Implemented in `3e51347` |
| [CR7](cr07-orphan-playlists.md) | `delete_tracks` leaves orphan playlists that keep their names | Implemented in `3e51347` |
| [CR8](cr08-fade-selection.md) | Fades land on the wrong track unless edit and track selection are linked | Implemented in `3e51347` |
| [CR9](cr09-clip-colours.md) | Clip colours, and a palette target the tool cannot ask for | Implemented in `3e51347` |
| [CR10](cr10-session-path-separators.md) | Opening a session with forward slashes breaks saving later | Implemented in `3e51347` |
| [CR11](cr11-long-run-degradation.md) | Pro Tools degrades over long heavy runs, and says so in errors | Implemented in `3e51347` |
| [CR12](cr12-playlists.md) | Notes on playlists | Implemented in `3e51347` |
| [CR13](cr13-clip-name-suffixes.md) | Clip names ending in a channel label are refused | Implemented in `5925c42` |
| [CR14](cr14-markers.md) | Markers: what works, and two traps | Implemented in `b634491` |
| [CR15](cr15-clip-locks.md) | Clip locks: set only when spotting, and an edit lock blocks fades silently | Implemented in `b634491` |
| [CR16](cr16-batch-jobs.md) | Batch jobs: what they cost, and how they get stuck | Implemented in `2528589` |
| [CR17](cr17-group-clips-media-info.md) | Two commands worth exposing | Implemented in `2528589` |
| [CR18](cr18-midi-import.md) | MIDI import works, behind a dialog | Implemented in `bc95bb8` |
| [CR19](cr19-bounce-versions.md) | Bounce a list of mix versions and stems, for one session or many | Implemented in `4692a4f`, not verified live |
| [CR20](cr20-track-snapshots.md) | Save and restore track state | Implemented in `7957cef`, not verified live |
| [CR21](cr21-audio-file-analysis.md) | Analyse audio files without external programs | Implemented in `546a5f2`, not verified live |
| [CR22](cr22-import-stems.md) | Build a session from a folder of stems | Implemented in `9a40841`, not verified live |
| [CR23](cr23-strip-silence.md) | Strip silence | Implemented in `7066b98`, not verified live |
| [CR24](cr24-clean-up-names.md) | Clean up track names | Implemented in `3d14b21`, not verified live |
| [CR25](cr25-buses.md) | Create buses, and route to them by name | Implemented in `f21be80`, not verified live |
| [CR26](cr26-import-session-tracks.md) | Import tracks from another session | Implemented in `d6e92ae`, not verified live |
| [CR27](cr27-organize-tracks.md) | Name, colour and route existing tracks in one call | Implemented in `c990980`, not verified live |
| [CR28](cr28-outside-ptsl.md) | What stays out of reach without driving the GUI | Recorded |
