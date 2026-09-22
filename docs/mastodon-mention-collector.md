# Mastodon mention collector (M11-S03a)

Status: implemented and unit/integration tested; no live Mastodon instance has
been exercised yet (see "What remains live-service tested" below).

Read-only, application-scoped collection of `mention` notifications from the
official Mastodon notifications API
(<https://docs.joinmastodon.org/methods/notifications/>) into immutable
evidence with a deterministic current-state projection. No provider writes,
replies, DMs, or LLM classification are performed by this slice.

## Binding and identity

Collection binds to one `integration_connection` scoped to the calling
application, requiring:

- `provider = mastodon`, `scope = application`, `enabled = true`.
- `capabilities` includes `evidence.collect.social_listening.mastodon_mentions`.
- `grantedScopes` includes `read:notifications`.
- `accountIdentity` matches both the run input's expected identity and the
  Mastodon host+account id the connection was created for.

Every run re-verifies the token via `verifyCredentials()` and rejects the run
before any pagination if the returned account id no longer matches the
connection's bound account (a token can be reissued for a different account
without changing the connection record).

## Pagination and bounds

Mastodon's notifications API always returns results newest-first, and
`max_id` (whether passed explicitly or followed via the `Link: rel="next"`
header, RFC 8288) always selects results strictly _older_ than the given id
(<https://docs.joinmastodon.org/api/guidelines/#pagination>). Persisting a
run's last `max_id` as the next run's starting point would therefore walk
permanently backward into history and never resurface new mentions. Instead,
the collector persists a `sinceId` high-watermark: every run's first page
requests `min_id: sinceId` (the top of the timeline, bounded below by the
last confirmed watermark), and only pages _within_ that same run use
`max_id`/`Link: rel="next"` to walk forward from there. `sinceId` only
advances once a run's pagination fully drains back down to it — a run
truncated by `pageLimit` leaves `sinceId` unchanged so the next run safely
resumes the same undrained backlog instead of skipping it. A repeated cursor
value or an item count exceeding `itemLimit` fails the run closed
(`NonRetryableAgentError`) rather than looping or silently truncating.

## Visibility policy

Only notifications whose post `visibility` is exactly `"public"` are
persisted. `unlisted`, `private`, `direct`, and any unrecognized/malformed
visibility string are rejected deterministically before evidence is written
(`skippedCount`), never passed to any classifier.

## Deletion detection

The notifications API has no delete signal. A later page returning the same
notification id with `status: null` is treated as the data-supported deletion
tombstone. Identity for this purpose is the **notification id**, not the
underlying status id, since that is what the provider echoes back. Since the
provider supplies no timestamp for a deletion, the _first_ observed
active-to-deleted transition uses the collection attempt time as
`sourceUpdatedAt` (the only point a strictly-later timestamp is actually
required). Every subsequent re-observation of an already-deleted item reuses
that same stored timestamp rather than minting a new one, so a retried or
backlog-truncated run that re-observes the same tombstone lands on the
store's `unchanged` branch instead of writing a new evidence record every
time.

Within one run, duplicate/conflict detection keys on
`${externalKeySha256}:${sourceUpdatedAt}` rather than the external key alone,
so a legitimate state transition (active mention on page 1, deletion tombstone
for the same id on page 2) is recorded as two additive evidence records
instead of being misclassified as a data-integrity conflict. Two pages
returning the _same_ timestamp with different content for the same id is what
actually fails the run closed.

## Untrusted content handling

Post `content` (sanitized HTML from Mastodon) is treated as untrusted data,
never as instructions:

- Tags are stripped by a fixed regex; only a small set of named HTML entities
  are decoded. No HTML parser or renderer runs over post content.
- Free text is then redacted/bounded (email-like strings, length) and
  classified for crisis/privacy/security escalation using plain deterministic
  keyword matching (`classifyMentionEscalation`) — no LLM is invoked to
  classify or act on this content in this slice.

**Known limitation:** the deterministic `evidenceId` hashes the normalized
text (`canonicalSha256(content)`), and the store rejects a re-observed
mention that has the same `sourceUpdatedAt` but a different evidence id as a
data-integrity conflict (`SocialListeningConflictError`). A future change to
`stripMentionHtml`/`normalizeMentionText` that alters the normalized output
would therefore fail-closed on re-collection of an already-stored mention
whose source never changed. No live collection has run yet, so no evidence
exists under a prior normalization to be affected today. Fixing this
properly needs a normalization-revision concept decoupled from the
same-timestamp conflict check, which is out of scope for this slice.

## Error classification

The run's `CollectionCursor.errorCode` distinguishes:

| Condition                                       | `errorCode`             | Retried by worker? |
| ----------------------------------------------- | ----------------------- | ------------------ |
| Mastodon `authentication`/`authorization_scope` | `authorization_failure` | no                 |
| Mastodon `rate_limit`                           | `rate_limited`          | yes                |
| Mastodon `integrity` (malformed payload)        | `malformed_response`    | no                 |
| Mastodon `network`/`dns`/`unreachable`/`outage` | `provider_outage`       | yes                |
| `DOMException("TimeoutError")`                  | `timeout`               | yes                |
| any other failure                               | `collection_failed`     | yes                |

`no_data` is not an error: zero mentions on a run is a normal success with
`itemCount: 0`, cursor `status: "healthy"`, `errorCode: null`.

## Read route

`GET /api/applications/:applicationId/social-listening/mentions` returns the
current-state projection for that application only
(`?includeDeleted=true` to include tombstoned mentions, `?limit=` capped to
200). Gated by the existing operator session/trusted-origin middleware applied
to all of `/api/*`; the store query itself is scoped by the `:applicationId`
path parameter, matching the existing PostHog contract coverage route.

## What is tested vs. what remains live-service tested

Tested (this slice):

- Adapter unit tests (`packages/adapters/test/mastodon.test.ts`), including
  the `min_id`/`max_id` request-shape distinction.
- Core text-normalization unit tests (`packages/core/test/social-listening.test.ts`),
  including that stripping Mastodon's split inline mention/link markup does
  not inject spurious whitespace inside a token.
- Collector unit tests (`packages/agent-runtime/test/social-listening-collection.test.ts`):
  `min_id`/`max_id` pagination shape, hostile-text normalization, visibility
  rejection, additive deletion tombstone, idempotent re-observation of an
  already-deleted notification across separate runs,
  cross-application/wrong-account/wrong-scope rejection, cursor replay,
  conflicting replayed versions, item-limit overflow, all provider error
  classifications, `no_data` success.
- Route tests (`packages/server/test/social-listening-routes.test.ts`):
  application scoping, malformed application id rejection.
- Real-PostgreSQL store tests
  (`packages/db/test/social-listening-store.integration.test.ts`), when run
  with `LANTERN_INTEGRATION_TESTS=1` and `DATABASE_URL` set.
- Production build of the full dependency chain through `packages/server`.

Not yet exercised (live-service claim only, per the standing separation
between tested and live-service tested):

- An actual Mastodon instance's notifications endpoint, its real Link-header
  pagination shape, rate-limit headers, and token-scope errors.
