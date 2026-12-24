# CR26 — Import tracks from another session

**Status:** Implemented in `d6e92ae`. Tested against a simulated Pro Tools, not live.

**Severity: medium.** `Import` with `IType_Session` brings in the tracks of
another session, such as a template. Through `ptsl_command` a caller has to know
seven enum families and that `AMOptions_*` belongs here and not in audio import.

**Change:** `import_session_tracks` with plain options for media, playlists,
track matching, clip gain and volume automation. It reports the tracks that
arrived.

`track_data_preset_path` names a preset saved from the Import Session Data
dialog, and passes through unchanged.

**Limits:** PTSL imports every track in the source; there is no field to choose
among them. The tempo and meter map, markers and window settings are declared in
the proto and commented out as unused.
