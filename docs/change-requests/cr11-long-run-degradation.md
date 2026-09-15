# CR11 — Pro Tools degrades over long heavy runs, and says so in errors

**Status:** Implemented in `3e51347`.

**Severity: medium.** After a long run of several thousand PTSL calls, commands
start failing with messages containing `access violation` or
`Assertion in "...Cmn_Handle.h", line 98`. Sometimes the command half works,
too. A `DeleteTracks` that reported the assertion had in fact deleted every
track. Whatever the caller does next is unreliable until Pro Tools is
restarted, and a fresh restart ran the same work clean.

**Suggested change:** recognise these two messages in `ptslError` and say
plainly that Pro Tools should be restarted, and that the session state may not
match what was reported. Do not present them as ordinary request errors, which
invites a retry.
