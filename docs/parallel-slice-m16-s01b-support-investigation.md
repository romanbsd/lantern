# Parallel implementation plan: M16-S01b read-only support investigation

Status: **implemented and locally tested; credentialed Chatwoot proof pending**.

## Reconciled implementation

The merged slice provides exact conversation and message reads through a
provider-neutral `SupportProvider` and bounded Chatwoot adapter. POST-based read
commands require trusted origin plus a caller idempotency key, resolve the
application/connection/account/inbox binding before provider access, and replay
completed reads without calling Chatwoot again.

Lantern records application-scoped immutable evidence, hashed provider
references, additive message corrections, deterministic current-state
projection, audit/company events, and short-lived investigation receipts.
Expiry redacts sensitive receipt linkage while retaining a non-sensitive audit
tombstone. Raw contacts and attachment bytes are not retained, private or
security-sensitive content is withheld, and retrieved text remains inert data.

This slice intentionally implements exact reads only. Provider search/list,
cross-domain case correlation, notes, labels, assignment, status changes,
customer-visible replies, and AgentBot participation remain later slices. A
credentialed canary against an application-bound Chatwoot inbox is still needed.

## Outcome and ownership

Add a provider-neutral `SupportProvider` read port, a bounded Chatwoot implementation, and immutable correction/current-state projection. Own support investigation contracts/adapter/store/route files. Do not add customer-visible writes and do not edit lifecycle, social, or engineering-gate modules.

## Slice

- Read an exact conversation/message only after application, connection, account, and inbox authorization.
- Return bounded metadata and policy-filtered excerpts; raw payloads, contacts, attachments, and credentials remain outside canonical evidence and Mnemon.
- Project `message_updated` as additive correction evidence using hashed provider references and provider timestamps; stale/out-of-order events cannot become current.
- Add an expiry projector/cleanup job for support receipts and restricted artifacts while retaining non-sensitive audit tombstones.
- Provide read-only investigation commands for a human operator and later agent tools, with citations resolving to authorized current evidence.

## Tests and done

Test cross-inbox/application denial, endpoint revocation during request, pagination bounds, malformed provider data, prompt injection, stale correction, equal-timestamp conflict, deletion/expiry, provider 429/5xx, no-data, and no raw identity in evidence/logs/Mnemon. Record one sanitized real Chatwoot read fixture before claiming real-service tested. No notes, labels, assignment, replies, or AgentBot participation belongs here.
