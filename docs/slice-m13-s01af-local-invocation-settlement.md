# M13-S01af — Preserve local invocation settlement

A Mastodon invocation may finish while Lantern cannot confirm its provider-result
checkpoint. The worker now attempts one separate immutable `invocation_settled`
checkpoint, bound to the exact admitted dispatch intent. Operators can distinguish
a recorded local completion from a missing result or an invocation that might
still be running.

This is **local invocation evidence only**. A fulfilled or rejected promise does
not prove remote processing stopped, the process died, a publication succeeded,
or a retry is safe. Gap acceptance, account quarantine and held funds remain
unchanged. Absence of this checkpoint is unknown, including after process death
or a second persistence failure.

## Production path

The existing dispatch recorder waits for the invocation to fulfill or reject.
If result persistence or receipt validation fails, it logs the original failure,
then attempts the settlement checkpoint. A pre-invocation abort or merely firing
an abort signal cannot create it. Confirmed provider results need no extra record.
Settlement failure has its own structured error log and preserves the original
non-retryable, unknown-outcome execution error. No automatic write replay occurs.

The canonical contract distinguishes this phase from `provider_result`, excludes
provider outcome fields and fixes both permission flags to false. The existing
store locks the scoped immutable start, checks its full identity and replays the
settlement idempotently. Migration 0085 extends the existing checkpoint table;
0086 consolidates linkage and settlement ordering in the existing immutable guard
and removes the competing trigger without rewriting 0085 or its applied checksum.
Previous migrations and checkpoint JSON stay unchanged. Admission/start linkage,
false authority, absence of provider claims, ordering and immutability are guarded
in PostgreSQL. Existing bounded triage reads expose the new phase without another
store or transport. Payload labels it explicitly as not acceptance proof.

## Adverse-case matrix

- Abort-ignoring pending invocation: no checkpoint until actual settlement.
- Invocation fulfillment or rejection with result-confirmation failure: one
  scoped checkpoint, original unknown-outcome error, no second provider call.
- Start failure, pre-invocation abort, or confirmed result: no settlement marker.
- Settlement persistence/identity failure: explicit failure log, no authority.
- Concurrent replay: same receipt, unchanged action and account guard.
- Foreign intent, altered digest, wrong start, impossible ordering, invented
  provider result or permission flags: refuse.
- Update/delete/truncate: existing immutable guards remain enforced.
- Dashboard: distinguish local settlement, no publication-acceptance control.

## Remaining boundary

This slice does not close writer-quiescence or verified gap acceptance. Future
acceptance must reconcile every possible local dispatch and remote uncertainty,
then use fresh bounded GET verification and atomic publication materialization.
Lease expiry, a cancellation request, a local settled promise or a matching status
alone must never authorize another POST. Local PostgreSQL/fixture tests are not
live Mastodon, real OS process-death or VPS evidence.
