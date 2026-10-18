# Current evidence before listing proposal use

## Operator outcome

A matching listing revision does not establish that its supporting evidence is
still usable. New proposals and current-proposal consumption must reject
expired, restricted or no-longer-current materialized evidence, including facts
in the base snapshot that the proposal omits. Historical records stay readable.

This bounded follow-up to [screenshot readiness](slice-m08-listing-screenshot-readiness.md)
and [owned-review coverage](slice-m08-owned-review-coverage.md) adds no collector,
table, provider call, publication authority or immutable review-snapshot claim.
The broader screenshot/review capture work and live-store parity remain open.

## Authoritative seam

`PostgresStoreListingStore.createProposal` checks evidence before persisting a
new proposal. `requireCurrentProposal` rechecks before returning a consumable
proposal. Both include the deduplicated union of base snapshot and proposal
evidence IDs, while retaining existing scope, opportunity and screenshot checks.

Reuse `PostgresEvidenceStore.getManyForModel`, not a second SQL eligibility
policy. Its current policy is public/internal, unexpired evidence and active
current customer-voice/social-listening materialization where applicable. Share
its existing 200-ID hydration bound and use bounded batches: each input contract
allows 500 evidence IDs, so the union requires at most five queries. A later
batch must not disappear through silent truncation. No per-record fan-out.

Existing consumers are the authenticated current-proposal endpoint, external
action preparation/rechecks, Apple inspection and Apple/Google publication
adapter preflight. They must continue using this seam. Refusal raises the
existing `StoreListingConflictError` (HTTP 409); no provider write should occur.
The external-action runtime already classifies unhandled preflight exceptions
as definite, non-retryable failures rather than unknown provider outcomes.

## History and concurrency limits

Do not filter historical snapshot/proposal lists or overwrite immutable
evidence. A saved proposal's `status: current` means its **metadata revision**
matches; it is not evidence-readiness or publication authority. Idempotent
creation receipts remain historical results and must not bypass the current-use
seam. Snapshot recording retains its existing scope checks, allowing historical
observations without promoting them to a fresh recommendation.

The existing application transaction lock serializes snapshot/proposal writes.
This slice checks canonical eligibility when it reads it; it does not claim
privacy-write serialization, provider-commit atomicity or validity after the
method returns. Existing execution approvals, binding and readback checks remain.

## Adverse cases and acceptance

| Case                                                          | Required behavior                                                                  |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Expired or confidential/restricted evidence at creation       | Refuse without a proposal row                                                      |
| Evidence expires after creation                               | Current use refuses; history and same-request receipt remain                       |
| Invalid base evidence omitted from proposal citations         | Still refuse                                                                       |
| Customer review corrected or privacy-deleted                  | Old evidence cannot authorize current use; recollection does not resurrect it      |
| Customer/social source without an active materialized pointer | Refuse                                                                             |
| Maximum base/proposal citation sets, later invalid batch      | Read every batch; accept all-valid and refuse a late invalid reference             |
| Foreign application                                           | Existing isolation refusal remains                                                 |
| HTTP or Apple/Play preflight receives readiness refusal       | HTTP 409 or definite failure; no provider dispatch/secret loading/readback receipt |

First reproduce missing refusals against the real PostgreSQL store, then add the
shared-seam implementation. Run affected store, HTTP and adapter tests plus
existing evidence hydration tests. Commit, complete configured OCR, run stable
serialized build/PostgreSQL/quality acceptance, and integrate before closing.
