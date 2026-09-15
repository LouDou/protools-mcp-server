# CR10 — Opening a session with forward slashes breaks saving later

**Status:** Implemented in `3e51347`.

**Severity: medium.** Pro Tools reports a session's path using the separators it
was opened with. `OpenSession` with `E:/Sessions/X/X.ptx` succeeds,
but afterwards:

- `SaveSessionAs` fails with `Cmn_CancelException`;
- Auto Backup fails minutes later with a modal about the backup path, which
  shows mixed separators (`e:\Session File Backups\/Sessions/...`).

Opening the same session with backslashes avoids both.

**Suggested change:** normalise `session_path` to backslashes on Windows in
`OpenSession`, `SaveSessionAs` and `CreateSession` before sending it.
