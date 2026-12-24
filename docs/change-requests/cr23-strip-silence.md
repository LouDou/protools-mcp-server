# CR23 — Strip silence

**Status:** Implemented in `7066b98`. Verified live on 2026.4, including the undo after a cut goes wrong.

**Severity: medium.** PTSL has no Strip Silence command. It can be composed:
find the silence in each clip's source file, then `Clear` those ranges.

**Change:** `strip_silence` takes tracks, a threshold, a minimum silence and
start and end pads. `dry_run` is the default and returns the ranges.

Clip positions come from the session text in samples; the file and the offset
into it come from `GetClipList` and `GetFileLocation`.

**`Clear` is destructive in ways its status does not show**, so:

- the edit mode is set to Slip for the run: in Shuffle, clearing a range pulls
  everything after it earlier;
- "Automation Follows Edit" is off for the run, so automation stays;
- the timeline is read back after the first range, after every 20, and at the
  end. If a range is not empty, or anything else moved, the cuts since the last good check are undone and the run stops.
  Undo is only sent while the timeline differs: a `Clear` that had no effect
  leaves no undo step, and undoing it would take back an earlier edit;
- if a step fails between checks, the timeline is read before anything is
  reported, and only cuts seen on it are counted;
- a stereo clip is only cut where both channels are silent.

**Skipped and reported:** clip groups, clips whose length differs from their
source (faded or varisped), files that are missing or not WAV or AIFF,
files at another sample rate, and clips that are silent throughout.

**Edit groups are ignored.** `Clear` over PTSL cuts only the selected track, even
when it belongs to an active edit group. PTSL does not show groups or
their members, so the user has to say which tracks belong together. Each track is
analysed by itself, so the cuts of a group's tracks can differ.

**Locked clips are cut like any other.** PTSL does not show clip locks, and they do
not stop `Clear` ([CR15](cr15-clip-locks.md)). The plan says so.

**Elastic Audio is not detected.** Warping inside a clip leaves its ends in
place, and PTSL has no field that shows it, so the silence in the file may not be
silent on the track. The plan says to render or commit such tracks first.

Detection reads the source file, so clip gain and inserts do not affect it.
