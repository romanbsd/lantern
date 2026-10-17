# Feedback-backed roadmap proposals

## Outcome and boundary

An operator can select current canonical feedback and an existing acceptance
metric, propose a priority and falsifiable change, then explicitly commit or
reject it. Reuse the existing explicit support clusters, roadmap command,
decision ledger and goal commitments. This is a human planning workflow, not
automatic clustering, customer-demand measurement or release authorization.

Base: `0d20f0f`. Source-withdrawal prerequisite #93 is accepted. The optional
Paperclip projection and agent-authored submissions are not part of this slice.
Goal-commitment creation continues through its existing governed API; this
slice selects and displays those targets rather than adding another goal editor.

## Using the workflow

Create a goal target through
`POST /api/applications/:applicationId/product/goal-commitments` (or the existing
`product_goal_commitment.create` operator command). It binds a configured goal
slug to an exact metric-series id, direction, decimal target, evaluation days
and cited evidence; missing baseline stays explicitly unknown. The existing
goal API validates this setup and handles supersession.

On the application's Roadmap page, select canonical feedback, select that
stored target, and enter the problem, priority, prediction, alternatives and
uncertainty. Registering creates an advisory `propose` decision, not a commit.
Open the item to make a separate human `commit` or `reject` decision. The
feedback citation is preselected; the decision must supersede the active
decision, as in the existing workflow. Retry an ambiguous request with the
same identity; a new decision is a separate logical operation with a new id.

Goal freshness uses the existing commitment's whole normalized configuration
hash, conservatively including unrelated configuration edits. Such edits need
a fresh goal commitment and a new proposal; this slice does not invent a second
goal-specific revision scheme. Stored choices can be historical; authoritative
freshness is checked on submit, not inferred from a dropdown label.
Choices are bounded to the latest 500 feedback records and 500 stored goal
targets; the UI explains that older targets may be omitted without duplicating
the server's numeric limit. Exact
goal history remains available through the existing API. This MVP reuses the
batched canonical feedback read, including its privacy/availability hydration;
filtered pagination is future work, not an unbounded listing added here.

## Review decisions

The committed-range review's request-id bypass concern was not reproduced:
`knownError` includes the refusal message, and each fresh create request reruns
canonical admission before insertion. A new request id cannot make stale facts
valid. Keep the existing 409 policy response rather than adding another error
hierarchy. The decision ledger still retains new commit refusals separately.

Migration 0090 deliberately accepts proposal version 1.0.0 only. A contract
version change requires a new migration extending that constraint; never edit an
already-applied migration. Malformed stored targets refuse goal admission rather
than being treated as current targets. Source persistence corruption elsewhere
still propagates through the normal error/logging path.

## Implementation

1. Extend the existing roadmap input/item with a versioned `feedbackProposal`:
   feedback id/version, goal commitment id, proposed priority, prediction,
   alternatives and uncertainty. The existing origin evidence id pins the exact
   feedback evidence. Store the context immutably in an additive JSONB column.
2. Keep `ProductRoadmapDecisionService` as the mutation entry point for HTTP and
   Payload commands. Hash the context with the request; audit ids, never text.
3. In one store transaction, validate canonical feedback and goal, create the
   item, record its goal link and an advisory `propose` decision. Share the
   existing link insertion and decision policy; do not build a transaction
   framework or duplicate transport policy. Replays return the original item
   before current-state checks and never create another decision or link.
4. New human `commit` decisions rehydrate source availability and the pinned
   feedback revision. Refuse missing/withdrawn/corrected/dismissed feedback,
   mismatched citations, superseded goals, changed configuration or changed
   metric definitions. Record deterministic refusals in the existing ledger.
   Rejecting a proposal remains possible after source withdrawal. Historical
   accepted decisions are not silently rewritten or retrospectively revoked.
5. The Roadmap dashboard batches feedback and goal choices. Its existing form
   offers a feedback-backed mode and displays the proposal/acceptance target.
   Retain request identities on ambiguous retries; disable duplicate submits.
   Proposal text is operator intent, not an automatically copied support body.

Generic roadmap drafts remain supported. A canonical feedback citation cannot
bypass the feedback-backed admission checks by omitting the proposal context.
Source locks and fresh hydration are scoped to the application and exact source
set; no recursive lineage engine or global application lock is introduced.

## Adverse cases and acceptance

- Real PostgreSQL: atomic item/link/propose creation, replay and payload conflict;
  foreign feedback/goal/evidence, missing metric, stale feedback/version, source
  expiry/privacy/correction, goal supersession/configuration/series changes.
- Failed creation leaves no item, link or decision. Duplicate source volume
  never changes priority automatically. A proposal/rejection is not a commit.
- A fixture-only insert fault verifies rollback after the item was inserted.
  A configuration writer holds the application row while admission waits;
  the resulting decision must use the new configuration, not a stale snapshot.
- A new commit fails closed after withdrawal, while rejection and immutable
  history remain available. Supersession must still target the active decision.
- Authenticated HTTP/command tests exercise the shared service. Payload tests
  verify submitted scope/context, visible targets, refusal handling and stable
  idempotency on ambiguous retries. Render untrusted text as text, never HTML.
- Run focused checks, committed-range OCR (and correction review), then stable
  build, serialized real-PostgreSQL suites and quality gates. Inspect tests/docs
  excluded by OCR. Local acceptance is not live-provider or production proof.

The two SQL-only transaction primitives use the same conditional coverage
boundary as their stores: included when integration is enabled, verified by
the mandatory real-PostgreSQL gate, not replaced with SQL-tag mocks. Pure
supersession/admission-result composition remains in the unit-covered core.

## Existing seams

Contracts: `packages/contracts/src/product-roadmap-decisions.ts` and
`product-goal-commitments.ts`. Stores: `packages/db/src/product-feedback-store.ts`,
`product-roadmap-decision-store.ts`, `product-goal-commitment-store.ts`.
Service: `packages/server/src/product-roadmap-decision-service.ts`.
Dashboard: `packages/db/src/dashboard-store.ts` and
`apps/cms/src/components/OperatorRoadmap.tsx`.
