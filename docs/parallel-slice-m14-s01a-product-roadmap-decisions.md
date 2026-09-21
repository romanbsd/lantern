# Parallel implementation plan: M14-S01a product roadmap decision ledger

Status: **ready for parallel implementation**.

## Outcome and ownership

Let an operator register an application-scoped roadmap item citing the
evidence it originates from, then request a propose/commit/reject decision
on that item citing evidence, optionally superseding a prior decision. The
full decision history — including
supersession chains — must be readable in order. Own new
`product-roadmap-decisions` contracts, migration
`0048_product_roadmap_decision_ledger.sql`, store, service, routes, and
tests.

Do not model goals, problems, dependencies, or success metrics as separate
entities. Do not link feedback clusters, priority proposals, or
Paperclip/OpenSoul tasks. Those remain later M14-S01 sub-slices, mirroring how
M15-S01a deferred delivery-gate integration to M15-S03.

## Implement the slice

1. Contracts (`packages/contracts/src/product-roadmap-decisions.ts`): a
   `RoadmapItemCreateInputSchema` (`requestId`, bounded `title`, bounded
   `problem` statement, `originEvidenceId`) and persisted `RoadmapItemSchema`;
   a `RoadmapDecisionRequestSchema` (`requestId`, action enum
   `propose`/`commit`/`reject`, `citedEvidenceId`, nullable
   `supersedesDecisionId`, bounded rationale) and a persisted
   `RoadmapDecisionSchema` carrying `verdict` (`accepted`/`refused`) and
   reason codes. Follow the shape of
   `ExperimentDecisionRequestSchema`/`ExperimentDecisionRecordSchema` in
   `packages/contracts/src/experiment-decisions.ts`.
2. Migration `0048_product_roadmap_decision_ledger.sql`:
   - `product_roadmap_items`: composite `(application_id, id)` primary key,
     composite foreign key to `evidence_records(application_id, id)` for
     `origin_evidence_id`, unique `request_id` per application.
   - `product_roadmap_decisions`: composite primary key, composite foreign
     key to `product_roadmap_items`, composite foreign key to
     `evidence_records` for `cited_evidence_id`, a nullable
     self-referencing composite foreign key
     `(application_id, supersedes_decision_id)` so a supersedes target must
     be an application-local decision, unique `request_id` per application, a
     document-identity `CHECK` against the stored `specification` jsonb (see
     `experiment_decisions_document_identity_check` in
     `packages/db/migrations/0046_experiment_decision_ledger.sql` for the
     pattern), and an index on
     `(application_id, roadmap_item_id, created_at DESC, id DESC)` for
     ordered history reads.
3. Store (`packages/db/src/product-roadmap-decision-store.ts`):
   `pg_advisory_xact_lock(hashtextextended(...))` keyed by
   `applicationId:request` and `applicationId:entity` (see `bind()` in
   `packages/db/src/experiment-decision-store.ts`) to serialize competing
   writes before constraints are reached. Idempotent replay by
   `(applicationId, requestId)` comparing `requestSha256`; a reused
   `requestId` with different content is a typed conflict, not a silent
   overwrite. Enforce before insert that a supersedes target belongs to the
   same roadmap item and application, and that a decision cannot supersede
   itself or a decision outside its own chain. Every write returns
   `{ record, replayed }`. Provide
   `listDecisions(applicationId, roadmapItemId)` returning the full ordered
   history.
4. Service (`packages/server/src/product-roadmap-decision-service.ts`):
   `canonicalSha256(...)` request digests, deterministic policy evaluated
   before persistence — refuse rather than throw for policy-level rejections;
   only not-found/conflict conditions throw. Structured `logger.info` with
   identifiers, action, verdict, and replay state only — no free-text
   rationale.
5. Routes (`packages/server/src/routes/product-roadmap-decisions.ts`):
   - `POST /api/applications/:applicationId/product/roadmap-items`
   - `POST /api/applications/:applicationId/product/roadmap-items/:roadmapItemId/decisions`
   - `GET /api/applications/:applicationId/product/roadmap-items/:roadmapItemId/decisions`

## Integration edits (coordinate before merging)

Shared barrels and route registration are the only expected integration
edits — coordinate these before merging:

- `packages/contracts/src/index.ts` and `packages/db/src/index.ts` barrel
  exports.
- Router registration in `packages/server/src/app.ts`.

## Acceptance evidence

- Cross-application isolation: a roadmap item, cited evidence, or supersedes
  target from another application is rejected, never silently scoped into
  the caller's application.
- Invalid or foreign evidence-link refusal: a nonexistent or
  wrong-application `originEvidenceId`/`citedEvidenceId` fails closed.
- Idempotent decisions: replaying the same `requestId` returns the original
  record; a `requestId` reused with different content is a conflict.
- Readable supersession history: creating an item, deciding on it, then
  superseding that decision produces an ordered, fully traceable chain via
  the list route — never an ambiguous or unordered set.
- PostgreSQL tests prove application isolation, idempotent replay, and
  supersession ordering; unit tests cover service policy and route
  validation.

Run focused tests, serialized PostgreSQL tests, production build, and
`./scripts/quality.sh`. Then run
`ocr review --from <base> --to HEAD --audience agent --format json --effort medium --concurrency 3 --timeout 4`,
inspect findings against source, and fix actionable issues before merging.
