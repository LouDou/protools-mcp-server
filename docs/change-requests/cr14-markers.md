# CR14 — Markers: what works, and two traps

**Status:** Implemented in `b634491`.

**Severity: medium.** Measured live on Pro Tools 2026.4.

- **Ranges, colours, edits and deletes all work.** `CreateMemoryLocation`
  with `time_properties: TProperties_Selection`, `reference:
  MLReference_Absolute` and sample positions makes a coloured range, and
  `GetMemoryLocations` reports it back in samples. `EditMemoryLocation` turns a
  point into a range and recolours it. `ClearMemoryLocation` with
  `location_list` deletes them.
- **Marker colours use their own 16-colour palette** (`CPTarget_Markers`), not
  the 69 track colours.
- **`MarkerLocation_MainRuler` is not honoured.** The marker lands on the named
  ruler `Markers` and is reported as `MarkerLocation_NamedRuler`.
- **A marker ruler cannot be created.** `CreateNewTracks` with
  `TType_Markers` fails: "Unknown track type: 7".
- **Trap:** `CreateMemoryLocation` naming a ruler that does not exist returns
  **Failed** ("Couldn't find a track for a given track name") **but still
  creates the marker, on `Markers`.** A caller that retries makes a duplicate.
- **Trap:** a MIDI file import brings markers in as points at bar|beat
  (`MLReference_BarBeat`), so they have to be compared in that format, not in
  samples.

**Suggested change:** marker tools that take a range and a colour; a
duplicate check after a failed create on a named ruler; and a note that rulers
must exist first.
