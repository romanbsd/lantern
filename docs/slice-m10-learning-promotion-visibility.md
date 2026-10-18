# M10-S03a — Canonical learning promotion visibility

## Outcome and authority

Operators inspecting an application's Learning page can see the latest recorded
learning promotion decisions, their applicability and evidence lineage, and their
validity/invalidation/supersession metadata. This is a read-only supporting slice
for task58, not automatic contradiction detection or proof that a promoted memory
is currently recallable. The full parent outcome remains open.

Reuse the existing authenticated production Learning page, `ApplicationLearning`,
and `PostgresLearningPromotionStore.list(applicationId)`. The existing list is
application-scoped, parses canonical `LearningPromotionSchema`, and deterministically
returns at most100 records ordered by created_at DESC, id DESC. No new API, SQL
schema, provider dependency, memory authority, mutation command or evaluator.

## Contract and production path

Add required `learningPromotions: readonly LearningPromotion[]` to
`ApplicationLearning`. Inside `PostgresDashboardStore.applicationLearning`, reuse
one `PostgresLearningPromotionStore.list(applicationId)` in the existing parallel
batch after the existing application identity check. Return its records without
rewriting lifecycle or deriving current memory validity. Preserve list errors;
never silently substitute an empty list. Unknown app remains null and dispatches
no promotion read. Existing authenticated Next page already consumes this object;
keep that path, with no browser fetch or per-promotion reads.

Render a standalone `LearningPromotionsSection` from `OperatorLearning`, using the
existing Card/EmptyState/StatusPill patterns. Heading: Learning promotions. State
that this is at most100 recent recorded decisions, and recorded promotion status
does not establish current memory availability. Render each promotion's learning
(or explicit unavailable), recorded status, applicability, confidence (unknown
separate from0), created/decided times, validUntil (No expiry recorded when null),
rejection and invalidation reason codes, invalidatedAt when present, experimentId,
memoryId and supersedesMemoryId when present, and supporting evidence IDs.
Use semantic time elements with ISO datetime attributes and visible deterministic
ISO/UTC text; no client-clock expiry classification. Do not put source text into
HTML, URLs, Markdown, prompts or tool instructions. Escape normally through React.
No forms/actions/buttons suggesting a mutation or automatic supersession.

## Ownership

Worker owns this spec's final clarification, packages/db/src/dashboard-store.ts,
packages/db/test/dashboard-store.test.ts and its .integration.test.ts,
apps/cms/src/components/LearningPromotionsSection.tsx (new), the small call/import
in OperatorLearning.tsx, apps/cms/test/operator-learning.test.tsx, a focused new
section DOM test if clearer, and only mechanical `learningPromotions: []` fixture
updates required by the new ApplicationLearning property. Ask Sol before any other
production path. Other sessions own workflow helpers; do not touch them, lockfiles
or package manifests. Separate worktree/base6426c14, no shared node_modules/dist.

## Adverse matrix and independent assertions

- Unknown/blank application keeps existing null/refusal semantics and never runs
  a promotion query. Requested app with no promotions returns[] and a useful empty
  state; query/parse failure rejects instead of displaying no data.
- Real PostgreSQL fixtures contain promotions in two applications. Production
  dashboard requested-app read returns only that application's exact canonical
  records; include promoted/rejected/pending/invalidation_pending/invalidated,
  deterministic tied timestamps/order and bounded100 read control (store's existing
  bound may be independently tested in its existing suite, avoid redundant heavy
  fixture expansion). No writes or memory hydration are introduced by dashboard.
- DOM covers all recorded statuses, reason codes, evidence IDs, supersession,
  expired timestamp displayed without falsely relabelling recorded status, null
  fields, zero versus unknown confidence, escaped injection-like learning text,
  empty data, accessible section and the existing authenticated page wiring.
- Negative fixtures satisfy every unrelated FK/schema precondition. Assertions
  check actual returned records and rendered values, not only query strings/mocks.

## Validation and integration exit

Install frozen offline dependencies in this checkout only. Build workspace exports
in topological order (`pnpm --filter @lantern/db... run build`; CMS's actual package
name from its manifest). Run focused dashboard unit + CMS DOM/page tests, scoped
ESLint/Prettier/diffcheck. The pinned Mnemon Git package may need its exact pinned
local TypeScript dist bootstrap; ask Sol rather than changing dependencies or
sharing mutable outputs. Coordinate a disposable DB with Sol before any SQL test;
parent currently owns55442, foreign55446 must not be used. No network/provider
call is needed for implementation tests.

Sol reviews source/excluded tests, commits scoped changes, runs configured exact
committed-range OCR plus any fix-range reviews and the canonical serialized full
build/PostgreSQL/quality acceptance. Keep the branch stable for review, integrate
accepted work serially. Task126 cannot close on unit tests alone; task58 remains
open for its separate evidence-backed contradiction-candidate workflow.
