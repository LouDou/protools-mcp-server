# CR28 — What stays out of reach without driving the GUI

**Status:** Recorded; no change proposed

PTSL 2026.04 has no command for these. They can only be reached through Pro
Tools' own menus and windows, and this server does not emulate input for them.

| Feature | What PTSL has |
| --- | --- |
| Set the tempo or meter | Nothing. A MIDI file carries a tempo map in, but its dialog has to be answered with a key press ([CR18](cr18-midi-import.md)) |
| Edit and mix groups | Nothing |
| Pan, fader and send levels | Nothing |
| Insert, bypass, copy or read plug-ins | Plug-in names in the session text, and nothing else |
| Recall a track preset | Nothing |
| Move an existing track into a folder | `parent_folder_id` is read-only. On 2026.4, a folder created while tracks are selected does not take them in, wherever it is inserted. Deleting a folder but keeping its members moves them up a level, never down |
| Set a track's or routing folder's input, add a send | Nothing |
| Rename or colour a bus | Nothing |
| Pro Tools' own Strip Silence | Nothing; [CR23](cr23-strip-silence.md) composes an equivalent |
| List buses with their ids | Names only ([CR25](cr25-buses.md)) |
| Track comments | Nothing |
