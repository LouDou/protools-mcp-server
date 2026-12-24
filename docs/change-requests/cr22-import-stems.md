# CR22 — Build a session from a folder of stems

**Status:** Implemented in `9a40841`. Tested against a simulated Pro Tools, not live.

**Severity: high.** `Import` puts files on new tracks at the end of the session,
with no say over folder, colour or output.

**Change:**

- `create_session` creates a session, from a template if one is named.
- `import_stems` turns files into tracks that arrive named, in their folder,
  coloured and routed. `dry_run` is the default and returns the plan.

**Order of work.** PTSL cannot move a track into a folder
([CR1](cr01-folder-tracks.md)), so the track is created in the folder first:

1. create missing folders;
2. `CreateNewTracks` inside the folder, in the file's channel format;
3. `ImportAudioToClipList`, which returns the clip ids for each file. A
   multichannel file has several, and all of them belong in one
   `SpotClipsByID`;
4. `SpotClipsByID` onto the track;
5. colour, height and output;
6. read the timeline back, and report any track whose clip is missing or is in
   the wrong place.

**Conversions.** Files at another sample rate are sent with
`AOperations_ConvertAudio`. A stereo file with identical channels goes in as a
mono copy; the original is not touched. It can then play quieter than it did,
because pan depth applies to a mono track. A one-sided file stays stereo, because
PTSL cannot set a pan.

**Buses.** A bus that cannot be created ([CR25](cr25-buses.md)) is reported, and
its tracks are imported with their default output.

**Rules.** An instrument is recognised from words in the file name.
`~/.protools-mcp/rules.json` gives instruments their folder, colour, height and
output bus:

```json
{ "instruments": [
  { "name": "Kick", "keywords": ["kick", "bd"], "folder": "Drums", "color": "red", "output_bus": "Drum Bus" }
] }
```

User entries are matched before the built-in list, which supplies names only.
Anything given in the call wins over a rule.

MIDI files are refused: importing one means answering a dialog
([CR18](cr18-midi-import.md)).
