# CR13 — Clip names ending in a channel label are refused

**Status:** Implemented in `5925c42`.

**Severity: medium.** Found on a full conversion, where it failed 240 clips of
one track. `CreateAudioClips` refuses a clip name that ends in a space, `.` or
`-` followed by a speaker channel label, in any case, for mono and stereo clips
alike:

```
Invalid clip name 'Piano Front R', consider using 'Piano Front'; No audio clips were created.
```

Measured refused: `L R C S M Ls Rs LFE Lc Rc Cs Lss Rss Lsr Rsr Lw Rw Lf Ltf
Rtf Ltm Rtm Ltr Rtr Lts Rts`. Accepted: the same labels after `_` (`Front_R`),
or with no separator, and `Lt`, `Rt`, `Left`, `Right`, `Sl`, `Sr`, `X`, `Y`,
`Z`, `W`, `A`, `B`, digits, and `(R)`. Track names are not affected. Pro Tools
presumably reserves the pattern because it names a multichannel clip's
channels `Name.L`, `Name.R`.

**Suggested change:** in any tool that names clips, validate against this
pattern first and either rename (`_` instead of the separator) or reject with
the reason, rather than passing Pro Tools' error through.
