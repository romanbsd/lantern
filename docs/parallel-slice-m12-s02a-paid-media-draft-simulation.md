# M12-S02a — Paid-media drafts and deterministic spend simulation

Claim level: **locally/PostgreSQL-tested paid-media drafting and
spend-simulation foundation**. Nothing here contacts an advertising provider,
creates a remote draft, reserves money, creates an `ExternalAction`, or
activates a campaign.

## Scope

- Application-scoped, provider-neutral draft workspace referencing the
  canonical campaign (and optional campaign experiment), approved creatives,
  and one M12-S01 `paid_media_bindings` row.
- Immutable, append-only revisions. Each persisted revision owns exactly one
  eligible simulation snapshot and the non-reserving budget quote it was
  evaluated against.
- Pure simulator (`packages/core/src/paid-media-draft-simulation.ts`),
  readiness hydration, digest-bound preview, and an unmounted router factory.

## Contract

- Money is canonical integer-micros strings (`^(0|[1-9]\d{0,18})$`, ≤ i64
  max) stored as `bigint`. Floats and JSON numbers are rejected.
- The spec declares `currency`; it must equal the binding currency.
- Audience is an aggregate targeting description (countries, languages,
  platforms, age range, estimated size). The schema is `strict`: recipient
  identities, device IDs, emails, advertising IDs, customer lists, and
  audience membership are rejected at the boundary.
- Landing URL: normalized HTTPS without credentials, port, query, or
  fragment; tracking is a closed UTM set that rejects secret-like values.

## Revision semantics

- `requestId` + `expectedCurrentRevision`. An identical replay returns the
  stored result (`200`, no re-evaluation, no re-quote, no new audit event). Reusing a `requestId` with a different canonical request digest is
  `409 PaidMediaDraftConflict`.
- Stale `expectedCurrentRevision` is `409 PaidMediaDraftStaleRevision` with
  `expectedRevision` / `currentRevision`.
- Concurrency: a transaction-scoped advisory lock on the request key, then on
  the draft, serializes appends; unique
  `(application_id, draft_id, revision)` and a partial unique successor index make "one next revision" a
  database invariant too.
- Binding and campaign are fixed per draft (conflict to change them).
- Withdrawal is an additive event (`paid_media_draft_events`, one per draft)
  and terminal: a trigger refuses any successor of a withdrawn draft and any
  withdrawal of a superseded revision. All six tables reject `UPDATE` and
  `DELETE`.
- Rejected simulations are never persisted (service guard, store guard, and
  `decision = 'eligible'` CHECK). A rejection logs
  `paid_media.draft_rejected` (warn) with reason codes and digest.
- Composite foreign keys scope every reference to the application: binding,
  campaign, campaign experiment, creative assets, metric series, and the
  revision's own simulation digest. The copied binding authority (provider,
  account, currency, timezone) is a composite FK to the binding row, and
  `spec.currency` must equal it.

## Simulator

All arithmetic is `BigInt`; any value beyond i64 max yields
`arithmetic_overflow`.

- `scheduledDays` = local calendar days in the **binding reporting timezone**
  touched by `[startsAt, endsAt)` (DST days count once; partial days count
  as full days). Must be 1..366 and `endsAt > now`.
- `scheduledExposure = daily × scheduledDays`.
- `providerWorstCase = ceil(scheduledExposure × overspendBasisPoints / 10000)`.
  Versioned `PAID_MEDIA_SPEND_SEMANTICS` (`google|microsoft|apple@2026-09-conservative`)
  assume 20 000 bps (2×) daily overdelivery; lifetime budgets are advisory
  (not hard ceilings) so they do not reduce the worst case.
- `effectiveWorstCase = min(providerWorstCase, lifetime)` only when the
  semantics declare lifetime a hard ceiling.
- `projectedMonth = monthToDateSpend + effectiveWorstCase` must not exceed
  the binding monthly ceiling; `effectiveWorstCase` must not exceed
  `maxAuthorizedSpendMicros`. Equality passes; one micro over fails.
- Budget: `evaluateBudgetReservation` against the quote for
  `agentId = "paid-media"`, `toolId = "paid_media.<provider>"`, experiment
  when present. The quote must be present, unexpired, and include an enabled
  application limit. Campaign-scope limits do not apply (budget dimensions
  have no campaign scope).
- Zero daily budget is valid and non-delivering (`delivering = false`,
  explicit assumption recorded; budget evaluation skipped).
- Output carries operands, formulas, assumptions, generated kill conditions,
  stable-order reason codes, and `digest = canonicalSha256(result)`.

### Readiness

Stable-order reason codes live in `PAID_MEDIA_DRAFT_REASON_CODES` (core).

- Creatives: asset `approved|published`, latest approval `approved`, and
  `contentSha256` equal to the stored asset digest.
- Destination host ∈ application configuration `hosts`; conversion event ∈
  the PostHog event contract.
- Baseline: the primary metric's latest observation is fresh
  (`fresh_until ≥ now`, normalized within 72 h).
- Reconciliation (M12-S01 latest-valid projection, binding timezone): data
  from month start (and the previous day for first-of-month freshness);
  collected within 36 h; every earlier day of the month closed with a spend
  value or explicit no-data; today's partial snapshot counts toward MTD
  (conservative). Policy revision `paid-media-draft-policy@1`.

## Preview

`POST …/preview` returns `{spec, authority, budgetQuote, simulation,
evaluatedAt, previewSha256}` and persists nothing. The quote is a
repeatable-read snapshot (`PostgresBudgetStore.quote`) that writes no rows and
expires after 900 s; it is evidence for review, not an authorization.
**Activation (M12-S03) must re-hydrate, re-simulate, and reserve under the
budget lock; a stored quote never authorizes spend.**

## HTTP (unmounted)

`createPaidMediaDraftRouter(service)` with `mergeParams`, intended mount
`/api/applications/:applicationId/paid-media/drafts`:

`POST /preview` (200); `POST /`, `POST /:draftId/revisions`, `POST
/:draftId/withdraw` (201, 200 on replay); `GET /:draftId` (current +
withdrawal); `GET /:draftId/revisions` (history + withdrawal).

Errors: 404 `PaidMediaDraftNotFound` (including cross-application), 409
stale/conflict, 422 `PaidMediaDraftRejected` with reason codes and the
simulation; zod errors flow to the shared handler (400).

## Audit and logging

`paid_media.draft_created`, `paid_media.draft_revised`,
`paid_media.draft_withdrawn` via `AuditRecorder` (ids, digests, worst case —
no spec content, no secrets), written only when the store did not replay. Rejections: logger warn
`paid_media.draft_rejected`.

## Integration edits left for the main agent

1. Barrel exports (kept local, not committed):
   - `packages/contracts/src/index.ts`: `export * from "./paid-media-drafts.js";`
   - `packages/core/src/index.ts`: `export * from "./paid-media-draft-simulation.js";`
   - `packages/db/src/index.ts`: `export * from "./paid-media-draft-store.js";`
2. Mount in `packages/server/src/app.ts` (authenticated operator routes):

   ```ts
   app.use(
     "/api/applications/:applicationId/paid-media/drafts",
     createPaidMediaDraftRouter(
       new PaidMediaDraftService({
         drafts: new PostgresPaidMediaDraftStore(sql),
         bindings: new PostgresPaidMediaReconciliationStore(sql),
         budgets: budgetStore,
         audit,
         logger,
       }),
     ),
   );
   ```

3. Draft store is PostgreSQL-suite only; no coverage exclusion needed.

## Follow-ons

- **S02b (remote drafts):** provider adapter creating a paused remote draft
  from a persisted eligible revision through intent → preview/diff →
  approval → ExternalAction; bind remote IDs additively; never replay an
  ambiguous create; provider-specific spend semantics revisions measured
  against reconciliation.
- **S03 (activation/spend):** re-simulate and reserve the worst case under
  the budget lock at activation; settle from reconciliation; release on
  withdrawal/end; kill switches from generated kill conditions.
