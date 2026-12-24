# CR21 — Analyse audio files without external programs

**Status:** Implemented in `546a5f2`. Tested against a simulated Pro Tools, not live.

**Severity: medium.** `analyze_audio` needs ffmpeg and aubio, finds them with
`which` (absent on Windows), and works on a bounce rather than on files that
have yet to be imported.

**Change:** `analyze_audio_files` reads WAV and AIFF directly, in TypeScript:

- format, length, peak and RMS level, and whether the file is silent;
- **fake stereo**: both channels identical sample for sample, or one silent;
- **tempo**, from the spacing of onsets, with half and double time listed;
- **key**, from the balance of pitch classes, with the runner-up.

`combine: true` treats the files as stems of one song, so the drums settle the
tempo and the harmony settles the key.

Both estimates carry a confidence and can be wrong. Tempo is commonly out by a
factor of two, and key by a relative major or minor.

`analyze_audio` looks its programs up with `where` on Windows.
