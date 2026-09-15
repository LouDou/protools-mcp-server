# CR3 — Enum-name confusion goes well beyond track types

**Status:** Implemented in `efa5011`.

**Severity: medium.** The existing `TRACK_TYPE_ALIASES` fix is the right idea
applied to one case out of several. The pattern that makes these expensive: a
wrong enum name is reported as *invalid*, but with no hint that a
similarly-named enum was picked from the wrong family.

Confirmed mix-ups, each of which cost a round trip:

| Field | Wrong (plausible) | Correct |
| --- | --- | --- |
| `audio_data.audio_operations` | `AMOptions_CopyFromSourceAudio` | `AOperations_CopyAudio` |
| `location_data.location_type` | `TLType_Samples` | `SLType_Start` |

`location_type` is especially nasty: it takes a **`SpotLocationType`**
(Start / SyncPoint / End) while the `location` nested *inside it* takes a
`TimelineLocationType` (`TLType_Samples`). Two different enums, one field apart.

**Suggested change:** extend the alias/validation layer to `AudioOperations`
and `SpotLocationType`, and on an "is invalid" error name the enum the field
actually expects and list its values.
