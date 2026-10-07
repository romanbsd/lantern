# M13-S01x — durable Mastodon dispatch checkpoints

Lantern records immutable, application-scoped checkpoints around each actual
Mastodon publication call. An admission receipt remains a policy decision, not
proof that a provider call occurred. Checkpoints make the dispatch boundary
inspectable without adding another execution control plane.

## Execution boundary

The existing worker acquires its execution lease and account lock, checks the
current application, approval, connection, revision, frequency and autonomy
policy, then records an admission. The new recorder commits a `dispatch_started`
checkpoint before invoking `postStatus`. It records a `provider_result` after
the invocation, before returning to the existing publication/evidence path.

Each checkpoint binds company, application, action, admission, request digest,
lease, execution attempt and dispatch sequence. PostgreSQL rejects mutation,
replayed intents, mismatched admissions and starts without a live approval-bound
lease. Equal result persistence is idempotent; conflicting outcomes are refused.
Result recording does not require a still-live lease: completed provider work
must remain visible after cancellation or expiry.

| Checkpoint outcome   | Meaning                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------- |
| `response_recorded`  | A parsed provider response was observed; only its SHA-256 digest is retained here       |
| `definite_rejection` | A typed provider HTTP rejection was observed                                            |
| `uncertain`          | Outcome cannot safely establish whether the write landed                                |
| `not_sent`           | Invocation was aborted before dispatch, or a typed DNS/unreachable failure was observed |

Only the existing single bounded rate-limit retry is supported. Sequence two
requires a fresh admission and a durable sequence-one `definite_rejection` with
`rate_limit` / HTTP 429 under the same lease and attempt. Failure to save intent
or result requires reconciliation, never provider replay. Generic errors are
sanitized to uncertainty rather than misclassified as definite rejection.

## Operator diagnostics

Select a Mastodon action in **Applications → application → Autonomy → Mastodon
admission history and refusal diagnostics**. The existing triage snapshot now
includes up to 50 current-attempt provider checkpoints, independently of history
pagination. The repeatable-read snapshot validates scoped identities and links;
truncation is explicit. Old attempts do not become current-attempt proof.

Incomplete, uncertain or not-yet-materialized response checkpoints require reconciliation even if a generic
failure has since been recorded. The account-wide unresolved-outcome guard also
checks durable checkpoints, closing the gap before the outer worker writes its
`reconciling` state. Existing confirmed success with a recorded response and
provider reference clears this account guard; the historical uncertainty is
never rewritten. The UI exposes no dispatch, approval or retry controls.

## Safety limits and compromises

- `dispatch_started` proves only a committed local intent. A crash before the
  HTTP invocation still leaves an unknown outcome; it does not prove delivery.
- A response digest is not a business metric, independent store confirmation,
  or proof of attribution. Existing normalized publication evidence remains
  the result consumer; checkpoints never store copy, tokens or raw responses.
- If PostgreSQL fails after a provider response, the recorder logs safe observed
  outcome metadata and fails closed. An intent may remain the only durable
  checkpoint; do not infer that missing result means no write happened.
- Legacy attempts without checkpoints remain unknown. No backfill fabricates
  dispatch or provider history.
- This slice does not add live Mastodon testing, policy-based approval bypass,
  another worker/pool, or a new retry mechanism.

## Verification and follow-on

Focused tests cover invocation ordering, identity drift, safe outcome recording,
abort, persistence faults, original typed errors, generic-error sanitization and
no replay. Real PostgreSQL tests exercise the worker/gate/store path, the 429
retry, concurrent intent creation, result idempotency, late completion, scoped
refusals, immutable records and migration installation. Payload rendering tests
assert uncertainty language and absence of execution controls.

Next: append explicit reconciliation proof linked to the original dispatch and
canonical resulting state. Preserve historical uncertainty while distinguishing
provider observation, independent confirmation and attributable measurement.
