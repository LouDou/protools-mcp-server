# CR7 — `delete_tracks` leaves orphan playlists that keep their names

**Status:** Implemented in `3e51347`.

**Severity: medium.** `DeleteTracks` keeps alternate playlists by default.
Those orphan playlists still own their names. Delete `Lead Vocal`, which had
alternates, create `Lead Vocal` again, and Pro Tools names the new track
`Lead Vocal 1`. Nothing reports this. It surfaces later, when something
addresses the track by name.

```js
delete_track_behavior_options: {
  keep_folder_members: false, keep_alternate_playlists: false, coalesce_automation: false,
}
```

**Suggested change:** expose `keep_alternate_playlists` (and the other two) on
`delete_tracks`, and say in the description what keeping them does to reused
names. `create_track` already reads `created_track_names`. It could flag a
created name that differs from the one requested.
