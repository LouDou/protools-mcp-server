# CR1 — Folder tracks: children can be created, and the obvious way is wrong

**Status:** Implemented in `efa5011`.

**Severity: high.** This is the known folder/child-track problem, and it has a
clean answer.

`CreateNewTracks` has no `parent_folder` field, which makes it look as though
folder membership is unreachable. It is not. `insertion_point_position` does
**two different jobs** depending on its value:

| `insertion_point_position` | `insertion_point_track_name` | Result |
| --- | --- | --- |
| `TIPoint_Before` | a folder | sibling, *beside* the folder |
| `TIPoint_After` | a folder | sibling, *beside* the folder |
| `TIPoint_First` | a folder | **inside** the folder, at the top |
| `TIPoint_Last` | a folder | **inside** the folder, at the bottom |

The trap is that `TIPoint_After` is the intuitive choice — "insert after the
folder track, which in the GUI means inside it" — and it *succeeds*. It returns
`Completed` and produces a track list in the right visual order. Only
`parent_folder_name` reveals that nothing was nested. A caller checking status
codes will believe it worked.

It recurses: a folder created with `TIPoint_Last` inside another folder becomes
a child folder, and its children then name *it*. A three-deep tree rebuilds
exactly by walking it and appending each track with `TIPoint_Last` against its
parent's name.

```js
// inside "Taylors"
{ number_of_tracks: 1, track_name: 'Taylor 04-13 #1',
  track_type: 'TType_BasicFolder', track_format: 'TFormat_None',
  track_timebase: 'TTimebase_Samples',
  insertion_point_position: 'TIPoint_Last',
  insertion_point_track_name: 'Taylors' }
```

**Suggested change:** give `create_track` an optional `parent_folder` argument
that maps to `TIPoint_Last` + `insertion_point_track_name`, and document that
`TIPoint_After` does not nest. Note the destination is addressed **by name**, so
duplicate track names make a folder unaddressable.

What does *not* work, though the GUI does it: selecting tracks and then creating
a folder does not sweep the selection in, for either folder type.
