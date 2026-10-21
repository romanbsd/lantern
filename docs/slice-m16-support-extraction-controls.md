# M16 support label extraction controls

The Support signals page can queue the existing deterministic
`support.product_signals.extract_labels` capability for one eligible Chatwoot
inbox. Endpoint options are a bounded, secret-free discovery view. The command
service rechecks current application, endpoint, connection, account, capability,
and grant state before it creates a run.

The request uses the existing collection run queue and actor-bound request ID.
Retries with the same intent recover the same run; changed input conflicts.
Admission only acknowledges a queued worker run. The runtime remains responsible
for current source eligibility, application/run scope, cancellation, stop and
kill controls, and canonical signal proposal insertion. Operators must review
resulting proposals separately; queueing does not validate a signal.
