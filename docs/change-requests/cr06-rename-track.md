# CR6 — Renaming a track works, and it renames the playlist too

**Status:** Implemented in `3e51347`.

**Severity: medium.** A request to rename a track once failed through this
server. That was before CR2: `RenameTargetTrack` was one of the 86 unreachable
commands. It is reachable now through `ptsl_command`, but there is still no
first-class tool, and it has two behaviours a caller needs to know about.

```js
{ command: 'RenameTargetTrack', params: { current_name: 'Vox.03', new_name: 'Vox' } }
```

- **It renames the track's target playlist.** A track is named after its target
  playlist, so these are the same operation. A caller can name each alternate
  playlist this way: make it the target, rename the track, and move on.
- **Creating a playlist renames the track.** When a new playlist is made on
  `PL Test`, the track becomes `PL Test.01`. Anything holding track *names*
  loses the track at that point. Track *ids* survive renames. `SpotClipsByID`
  accepts `dst_track_id`, and `SetTrackColor` accepts `track_ids`.

**Suggested change:** a `rename_track` tool that reports the playlist rename in
its reply, and a note in the reference that ids, not names, are the stable way
to address a track.
