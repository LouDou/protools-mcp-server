# CR4 — Two behaviours worth documenting, because they make probing misleading

**Status:** Implemented in `efa5011`.

**Severity: medium.** Both cost real debugging time and neither is discoverable.

**Unknown JSON fields are silently ignored.** `GetSessionName` with a parameter
that cannot possibly exist returns `Completed`. So a successful response is
never evidence that a field was understood — anything optional has to be
verified by its effect. Worth a line in the `ptsl_command` tool description,
since an LLM caller will otherwise read `Completed` as confirmation.

**File existence is checked before file format.** `Import` against a path that
does not exist fails with "The system cannot find the file specified" whatever
the extension, so probing which formats are accepted requires real files.
