# Parallel implementation plan: M16-S01b read-only support investigation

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
