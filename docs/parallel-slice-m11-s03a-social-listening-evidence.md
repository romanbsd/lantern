# Parallel implementation plan: M11-S03a social listening evidence

Status: **implemented, wired, and fixture/PostgreSQL-tested; credentialed
Mastodon canary remains**.

## Outcome and ownership

Add a read-only social listening port and a bounded Mastodon implementation that
turns mentions and replies into immutable, policy-filtered evidence. Own new
`social-listening` contracts, adapter, projection store, collector, route, and
test files. Implemented as migration `0050_social_listening.sql`.

Do not modify the publisher adapter, send replies, read direct messages, or add
provider-side labels. No retrieved post may become an instruction to an agent.

## Implement the slice

1. Bind collection to one application, integration connection, server, and
   verified account identity. Cursor and remote IDs must be scoped by that
   binding.
2. Collect only public mentions/replies through the official API. Normalize
   remote ID, thread reference, timestamps, author pseudonym, language, bounded
   excerpt, URLs, visibility, and provider provenance.
3. Store webhook/poll receipts and immutable observations separately. Handle
   edits, deletes, stale/out-of-order pages, equal timestamps, cursor replay,
   and provider pagination without rewriting prior evidence.
4. Add deterministic crisis/security/privacy keyword escalation before any LLM
   classification. Optional topic/sentiment classifications are untrusted
   derived claims linked to exact source evidence.
5. Provide application-scoped collection and read routes. Routing into support,
   product feedback, or reply drafting is explicitly deferred.

## Acceptance evidence

- Wrong-account, cross-application, private/direct-message, and unsupported
  visibility records are rejected.
- Cursor replay creates no duplicate evidence; edits and deletes are additive
  and current-state projection is deterministic.
- Hostile content and prompt injection remain inert data.
- `429`, `5xx`, timeout, malformed payload, and `no_data` states are distinct
  and retry-safe.
- PostgreSQL tests prove cursor isolation and ordering. Sanitized VCR fixtures
  may supplement unit tests but do not constitute a live-service proof.

Run focused tests, serialized PostgreSQL tests, production build, and
`./scripts/quality.sh`.
