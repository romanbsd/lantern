# M10-S02a implementation plan: attribution confidence evaluator

Status: **implemented and locally verified 2026-09-19**. Contract/core/service
tests and the real-PostgreSQL isolation, idempotency, concurrency, and
supersession suite pass. Real-provider attribution observations and production
VPS exercise remain later integration work; this slice does not claim them.

## Outcome

Add a provider-neutral deterministic service that answers a deliberately
narrow question:

> Is the observed outcome sufficiently attributable to this action for a human
> decision, a learning candidate, or a future autonomy decision?

The evaluator grades evidence quality. It does not calculate experimental lift,
replace GrowthBook, invent missing observations, or authorize spend and
autonomy by itself.

## Why this slice is next

M09-S03a now provides precommitted holdout plans, aggregate provider results,
sample-ratio checks, immutable measurement evidence, and deterministic
experiment decisions. Lantern still lacks the reusable seam that compares an
action, its exposure, its outcome, conflicting sources, coverage, contamination,
and freshness before downstream learning or autonomy consumes the result.

M10-S02a closes that seam without waiting for the M10-S01 GrowthBook/PostHog
adapters. Later provider adapters produce additional evidence for the same
evaluator rather than changing its policy model.

## Scope and ownership

Own these new modules:

- `packages/contracts/src/attribution-confidence.ts`
- `packages/core/src/attribution-confidence.ts`
- `packages/db/migrations/0042_attribution_confidence_assessments.sql`
- `packages/db/src/attribution-confidence-store.ts`
- `packages/server/src/attribution-confidence-service.ts`
- `packages/server/src/routes/attribution-confidence.ts`
- focused unit, contract, route, and PostgreSQL integration tests

The integration pass may update shared barrels, schema registration, route
composition, database grants, and the milestone plan. Do not modify M09
measurement semantics, lifecycle delivery, provider adapters, budgets, Mnemon,
or autonomy policy in this slice.

## Domain contract

### Assessment subject

Every request binds exactly one company, application, subject type, and subject
ID. Initially supported subjects are:

- lifecycle journey revision;
- external action;
- experiment decision;
- release-train transition;
- campaign publication.

Unknown subject types fail closed. A subject must rehydrate inside the same
application before evaluation.

### Evidence inputs

The request cites immutable Lantern evidence IDs, grouped by declared role:

- action intent and execution;
- exposure or assignment;
- baseline or control;
- outcome;
- guardrail;
- provider methodology;
- competing intervention or contamination claim.

Evidence references are IDs only. The service hydrates canonical records,
checks company/application scope and policy authorization, verifies the subject
link, and derives timestamps and source metadata from stored evidence. Request
payloads must not contain raw user/device identifiers or copied provider data.

Preserve conflicting claims as separate inputs. Do not collapse `no_data`,
`observed_zero`, unsupported joins, missing coverage, stale data, or provider
errors into one state.

### Evaluation dimensions

Use explicit deterministic dimensions rather than an opaque weighted score:

1. **design strength** — randomized holdout, quasi-experimental comparison,
   observational baseline, or none;
2. **temporal alignment** — action, exposure, attribution window, outcome, and
   freshness agree;
3. **identity/assignment coverage** — aggregate coverage is declared and above
   policy thresholds without storing raw identities;
4. **measurement coverage** — metric population and missingness are known;
5. **contamination** — cross-arm leakage and competing interventions are
   absent, bounded, or material;
6. **baseline comparability** — control/baseline definition and period are
   compatible with the outcome;
7. **source agreement** — material provider claims agree, conflict, or cannot
   be reconciled;
8. **methodology quality** — provider method and version are known and allowed.

Each dimension returns a level and machine-readable reasons. The overall grade
is `unusable`, `weak`, `moderate`, or `strong`. Critical failures cap the grade;
strong dimensions must never compensate for missing or invalid evidence.

### Authorized uses

The assessment derives a closed list of maximum uses:

| Grade      | Maximum use in this slice                                            |
| ---------- | -------------------------------------------------------------------- |
| `unusable` | audit and recollection only                                          |
| `weak`     | human diagnostic context                                             |
| `moderate` | human decision and learning candidate                                |
| `strong`   | human decision, learning candidate, and bounded-scale recommendation |

No grade directly authorizes an external action, budget change, learning
promotion, or autonomy increase. Future consumers must combine the assessment
with their own deterministic policy and approval requirements.

## Persistence model

Create an immutable `attribution_confidence_assessments` table containing:

- assessment ID, company ID, application ID;
- subject type and subject ID;
- evaluator name and semantic version;
- canonical request digest;
- grade, dimension results, reasons, and authorized uses;
- cited evidence IDs and resolved evidence digests;
- evaluated-at timestamp;
- optional supersedes-assessment ID;
- actor/audit attribution.

Requirements:

- foreign keys and row-level scope mirror existing application-owned stores;
- the same idempotency key and canonical request returns the original row;
- the same key with changed input conflicts;
- concurrent equivalent evaluations create one logical result;
- changed evidence creates an additive assessment and explicit supersession;
- history is never updated in place or deleted by supersession;
- no evidence payload, secret, or customer identifier is copied into the table.

## Service and HTTP seam

`AttributionConfidenceService` is the only mutation entry point. It must:

1. validate the application and actor authority;
2. resolve the subject inside that application;
3. hydrate every cited evidence record through the canonical evidence store;
4. reject missing, cross-application, disallowed, malformed, or unrelated
   citations;
5. construct the normalized evaluator input from authoritative records;
6. evaluate and persist atomically with idempotency and supersession checks;
7. append an audit event without sensitive payloads;
8. return the persisted assessment.

Expose application-scoped endpoints to evaluate, get one assessment, and list
assessments for one subject. Route handlers perform transport validation and
delegate; they do not duplicate policy or persistence logic.

The first UI integration is read-only and may follow separately. This slice
does not add an approval button or automatic consumer.

## Deterministic policy

Put thresholds in a versioned policy object, not environment-specific branches.
Golden fixtures must pin the policy version. At minimum, fail or cap grades for:

- missing action, exposure, or outcome evidence;
- evidence outside the application or unrelated to the subject;
- outcome before exposure or outside the declared attribution window;
- unknown or materially low coverage;
- material sample-ratio mismatch;
- overlapping interventions that cannot be separated;
- stale outcome windows;
- materially contradictory provider claims;
- unsupported attribution methodology;
- post-hoc success criteria.

The evaluator may reuse normalized facts from M09-S03a, but it must not rerun
or subtly redefine that slice's statistical decision.

## Tests and acceptance evidence

### Contract and core tests

- clean randomized holdout produces `strong` when all required evidence agrees;
- low or unknown identity coverage caps the result;
- sample-ratio mismatch and post-hoc windows are unusable;
- overlapping campaigns and competing releases reduce confidence;
- delayed outcomes and stale provider exports cannot silently pass;
- contradictory sources remain visible and cap the grade;
- `no_data`, `observed_zero`, provider error, and unsupported are distinct;
- reordering equivalent citations produces the same canonical digest;
- raw identifier-shaped fields and unexpected payload content are rejected.

### PostgreSQL tests

- company and application isolation for create/get/list;
- canonical evidence hydration and policy authorization;
- idempotent replay and changed-request conflict;
- concurrent equivalent evaluations;
- additive supersession without destroying history;
- subject/evidence scope mismatch refusal;
- audit attribution and absence of sensitive content.

### Route and service tests

- authorization and transport validation;
- service owns all mutation policy;
- failures are logged and returned without leaking provider payloads;
- no weak or unusable assessment claims promotion authority.

## Validation order

1. Contract schemas and golden evaluator fixtures.
2. Core evaluator unit/property tests.
3. Store migration and serialized PostgreSQL integration suite.
4. Service and route tests.
5. `./scripts/quality.sh`.
6. Production build.
7. Relevant real-PostgreSQL suites run serially.

## Exit criterion

Given immutable application-scoped evidence for an action and outcome, Lantern
can produce a repeatable, explainable, versioned confidence assessment that
preserves disagreement and missingness. Weak evidence cannot masquerade as a
causal win, while later learning and autonomy slices receive a stable policy
input without Lantern becoming a statistics engine.
