# M11-S02a official social publisher

Status: **implemented and fixture-tested with Mastodon; real canary pending**.

## Delivered behavior

Lantern uses a provider-neutral publication contract and a first official API
adapter for Mastodon. Creative packages remain Lantern state; Mastodon is an
application-bound actuator.

- `OperatorCommandService` validates the immutable export-package revision,
  destination, account binding, media, copy, schedule, connection health,
  application state, approval subject, and kill switch before proposing the
  external action.
- The worker revalidates mutable state immediately before publication.
- A company-and-account-scoped PostgreSQL lock serializes frequency checks and
  publishing across processes and application bindings of the same account.
- A stable hashed idempotency key survives retries. Uncertain writes query
  recent remote statuses before any retry; unresolved outcomes block another
  publication for that account.
- Provider timestamps, remote identifiers, status URLs, and request lineage are
  recorded as immutable evidence without storing credentials.
- Mastodon-specific URL weighting, status limits, rate-limit timing, and remote
  HTML normalization stay inside the adapter/runtime boundary.

## Verification and remaining proof

The focused suites cover cross-application and wrong-account access, stale
packages and approvals, missing credentials, copy and media mismatch, schedule
drift, duplicate submission, ambiguous timeout reconciliation, rate limits,
frequency policy, kill switches, and secret/body-safe failures.

No listening, replies, direct messages, or multi-network expansion is included.
Production proof requires an approved post to a dedicated canary account,
followed by independent retrieval and evidence reconciliation.
