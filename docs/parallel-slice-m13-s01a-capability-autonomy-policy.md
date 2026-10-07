# Parallel implementation plan: M13-S01a capability-autonomy policy

Status: **implemented and PostgreSQL-tested policy infrastructure; not
end-to-end autonomous execution**. No dispatch path consults it yet.

## Outcome and ownership

Give each application a versioned, immutable, audited policy per exact
`(application, capability, actionType)` tuple that says how much autonomy that
action has earned, and a pure evaluator that turns a proposed action plus the
active policy into one disposition. Implemented as migration
`0053_capability_autonomy.sql`.

Owned files:

- `packages/contracts/src/capability-autonomy.ts` — levels, policy body,
  revision/kill records, command inputs, proposal, evaluation, reason codes.
- `packages/core/src/capability-autonomy.ts` — `evaluateCapabilityAutonomy`
  and `capabilityAutonomyAuthorityIncreases`.
- `packages/db/migrations/0053_capability_autonomy.sql` and
  `packages/db/src/capability-autonomy-store.ts`.
- `packages/agent-runtime/src/capability-autonomy-service.ts` — the single
  mutation and preview seam (moved from `packages/server` in M13-S02a so the
  worker's safety projector shares it; the server path re-exports it).
- `packages/server/src/routes/capability-autonomy.ts` — mounted in M13-S01c for
  `/api/applications/:applicationId/capability-autonomy`.

Out of scope and untouched: `external-action-runtime.ts`, worker claim and
dispatch, `app.ts` route registration, Payload, paid-media, readiness.

## Policy model

Levels, in increasing authority: `observe`, `propose`, `draft`,
`low_risk_execute`, `bounded_spend`. A revision carries the level, maximum
risk class (0–4), reversible-only flag, permitted audience classes, optional
maximum audience size, optional local-time windows (IANA zone, no overnight
wrap), per-action spend ceiling in integer micros, optional rolling ceiling
(evaluated fail-closed by M13-S01g; production spend-history sourcing remains
unfinished), evidence minimum count and
maximum age, and a mandatory `[effectiveFrom, expiresAt)` range.

Contract validation rejects wildcards (capability and action type are dotted
lower-case identifiers), execution levels without `reversibleOnly`, spend on
any level except `bounded_spend`, and `bounded_spend` without positive spend.

## Evaluator

`evaluateCapabilityAutonomy` is pure and deterministic. It returns
`authorize_without_approval`, `require_approval`, or `deny`; every reason code
that applies, in catalog order; the revision ID and SHA-256 digest; and the
evaluated constraints. It never reserves money or creates approvals.

- Deny: platform emergency stop (caller-supplied input, no global row),
  application `externalActionsEnabled = false`, capability kill, missing,
  ambiguous, out-of-scope, inactive, not-yet-effective or expired policy, and
  any non-read action at `observe`.
- Require approval: level/impact mismatch above `observe`, risk class, an
  irreversible action, excess or unpermitted spend, spend left undeclared at
  an execution level, audience class or
  size, time window, insufficient or stale evidence.
- Authorize: no reasons, reported as `within_policy`. The evaluation schema
  refuses authorization with any other reason, and `within_policy` with any
  other disposition.

## Lifecycle and persistence

- Revisions are immutable (update and delete triggers; only the
  application's own cascade deletion removes them; kill rows are guarded the
  same way, since deleting one would silently re-enable a capability; a
  trigger also refuses a non-human re-enable, and the command ledger is
  append-only). Only
  `draft → active → retired` and `draft → retired` are allowed, and a partial
  unique index keeps at most one active revision per tuple. Supersession is
  written only by the draft → active transition. A table check mirrors the
  contract's level rules (execution levels reversible-only; spend only and
  always at `bounded_spend`). Composite foreign keys scope
  supersession and command rows to the application; self-supersession and
  inverted effective ranges are rejected by constraints.
- Every command (`create_draft`, `activate`, `retire`, `set_kill`) runs in one
  transaction behind a request-ID advisory lock. An identical retry replays
  the stored result; a reused ID with different content or command conflicts.
- Activation takes the tuple lock, checks `expectedActiveRevisionId`
  (optimistic concurrency), refuses non-draft and expired drafts, and computes
  authority increases against the current active revision. Any increase —
  or activating the first revision — requires a human actor. Activating a
  non-increasing draft (downgrade), retirement, and kill take effect at once
  for any authenticated actor. Re-enabling a killed capability requires a
  human; it is refused as an authority increase (`capability_enabled`).
- All commands are audited via `AuditRecorder`; kills log at `warn` and keep
  their reason, since the kill row is updated in place.
- A missing `application_controls` row evaluates as external actions
  disabled (deny), not as a missing application.
- Controls, kill row and active revisions are read in one repeatable-read
  snapshot; `current` returns that same kill row.
- Authority comparison is conservative: a policy whose time windows equal the
  union of several adjacent current windows still counts as an increase and
  needs a human, and so does a different timezone.

Preview evaluates at the server clock; its input
(`CapabilityActionPreviewSchema`) has no `requestedAt`, so a caller-supplied
time is refused rather than ignored. M13-S01s replaces preview/simulation evidence
with UUID-only inputs and scoped canonical-public hydration. The internal pure
evaluator still consumes server-hydrated timestamps; dispatch integration derives
them from authoritative records. Previews are not persisted.

The HTTP route always acts as the authenticated operator (human). Domain
rejections use the shared HTTP classifier (404/409/422/403) and log
`capability_autonomy.request_rejected` at `warn`; anything else propagates to
the app error handler. Agents and
services reach the same service seam only after a later integration gives
them an authenticated actor.

## Verification

- Core unit tests: hard stops, scope, lifecycle boundaries, level/impact
  mapping, spend precision, audience, DST and weekday time windows, evidence
  freshness, deterministic reason ordering, authority comparison.
- PostgreSQL store tests: versioning, replay/conflict, immutability, isolation,
  database-level constraints, human-only increases, immediate downgrade and
  retirement, stale expectations, concurrent activation (exactly one active),
  kill isolation and re-enable authority.
- Service unit tests with a mocked store: request digests, parse-before-store
  refusal, audit metadata and levels, replay propagation, server-clock
  preview, emergency-stop failure, missing application, history limits.
- PostgreSQL service tests and route tests: end-to-end service seam, audit
  events, emergency-stop failure propagation, HTTP error mapping, actor
  injection and wildcard refusal.

## Follow-on integration (not done here)

1. Call the evaluator from external-action claim/dispatch before any provider
   call, persisting the evaluation (revision ID, digest, reasons) with the
   action; route `require_approval` into existing approvals and keep budget
   reservation, kill switches, and reconciliation authoritative.
2. Source `rollingSpendCeiling` accounting from canonical ledger/action links
   and recheck it atomically at dispatch. M13-S01g implements deterministic
   snapshot validation and settled + reserved + proposed comparison, with a
   missing-data denial in production previews; it does not yet supply the
   authoritative snapshots or claim dispatch enforcement.
3. Delivered in M13-S01c: mount the router in `app.ts` with the PostgreSQL-backed
   emergency-stop source and a shared service for API and Payload commands.
4. Delivered in M13-S01c: Payload current-policy/history view and reviewed
   pause/resume relay. Resume compare-and-set prevents clearing a newer incident
   pause. M13-S01d adds guided draft recording and read-only current-policy
   previews through the canonical relay. M13-S01e adds reviewed activation and
   active-policy retirement with stale-state checks and stable recovery. M13-S01f
   adds pinned saved-draft simulation against current rules, with no state/money
   changes and explicit advisory limits. Full dispatch enforcement and OpenSoul remain follow-ons. See
   [operator guidance](capability-autonomy-operations.md).
5. Derive proposal evidence and autonomy promotions from M13-S02 scorecards.
