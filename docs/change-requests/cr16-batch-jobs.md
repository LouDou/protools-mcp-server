# CR16 — Batch jobs: what they cost, and how they get stuck

**Status:** Implemented in `2528589`.

**Severity: medium.** Measured on Pro Tools 2026.4.

- **A job's modal blocks keyboard input to Pro Tools.** Any tool that drives
  Pro Tools partly through its GUI -- a key binding for something PTSL cannot
  do -- cannot run inside a batch job.
- **Commands inside a job need the job's id** in
  `versioned_request_header_json` as `{"batch_job_header": {"id": "...",
  "progress": N}}`. Without it they are postponed until the job ends, which
  looks exactly like Pro Tools hanging.
- **A job that cannot be cancelled wedges the feature.** After one
  `CancelBatchJob` failed, `CreateBatchJob` answered "Cannot create batch job
  while Pro Tools has another modal dialog open" indefinitely, with no dialog
  window present (checked by enumerating Pro Tools' child windows). A restart
  clears it; nothing else was affected.

**Suggested change:** if the server offers batch jobs, set `timeout` rather
than relying on cancel, document that GUI input is blocked while one runs, and
report the "another modal dialog open" refusal as "restart Pro Tools" rather
than passing it through.
