# Prospective Play intent execution

Task 330 follows the locally prepared, immutable draft from task 327. Build a
separate `median_daily_ratio` intent plan and service-owned readout. Preserve the
original acquisition experiment and all publication authorization and uncertainty
handling. No deployment, provider mutation, publication, spend, or live launch is
authorized by this development task.

## Contract and authoritative seam

Store `listingIntentPlan` and `listingIntentReadout` on the canonical experiment.
The plan is service-owned and immutable once prepared: application/company/package,
preparation evidence and protocol, frozen experiment fingerprint, exact canonical
Google Play proposal and content digest, baseline/target, 100 visitor-day minimum,
28 complete Pacific reporting days, next complete Pacific day after verified
publication, seven reporting-grace days, and source revision/attestation policy.
Preparing is local; binding is an explicit operator command with the reviewed plan
fingerprint and exact listing target. Binding grants no publication approval.
Canonical exact publication approval must occur after binding. Reuse canonical
publication proof verification, including private/public evidence, approved request,
read-back snapshot and ambiguity reconciliation; do not weaken acquisition proof.

Daily observations use the existing attested CSV canonical validation (all three
metrics, unfiltered population, same app/company/package, complete Pacific day,
counts/rate consistency). Add a historical daily reader to that service rather
than reproducing source normalization. Sum visitors only as visitor-days; compare
median daily ratios, never a pooled period-unique rate. Missing/zero-denominator
or ambiguous days remain missing. Before 28 days close, readout is collecting;
after closure wait only through fixed grace. Missing days, fewer than 100
visitor-days, or conflicting listing changes give an explicit inconclusive result.
Freeze completed readout against late reports. Retain all observation/artifact IDs,
publication/approval/snapshot/evidence links and bounded learning. No power,
confidence or causal acquisition claims. Lifecycle outcomes remain separately
controlled; service progress cannot silently approve, launch or scale experiments.

## Publication and concurrency

A local intent draft may coexist with acquisition work. At authoritative publication
admission/dispatch, serialize same-application decisions and refuse any different
listing target while another bound measurement window is active or its publication
outcome/window is unresolved. Conservatively require the prior readout completed or
explicit canonical retirement. Do not invent an implicit confounding override.
Check again at execution, so a previously approved action cannot evade the guard.
Existing executing/reconciling external actions are never replayed automatically.
Bind/prepare locks and durable request receipts must refuse changed retry payloads,
changed criteria, foreign scope and concurrent retargeting.

## Owned paths and delivery

Shared/service slice: packages/contracts/src/listing-intent.ts,
packages/contracts/src/experiments.ts, packages/contracts/src/index.ts,
packages/contracts/test/listing-intent.test.ts,
packages/db/src/listing-intent-store.ts, packages/db/src/index.ts,
packages/db/src/play-listing-observation-plan-store.ts,
packages/db/src/play-listing-prospective-store.ts,
packages/db/src/store-conversion-readout-store.ts, packages/db/src/lifecycle-store.ts,
packages/db/src/experiment-decision-store.ts,
packages/db/test/listing-intent-store.integration.test.ts.
Operator/runtime integration: packages/contracts/src/operator.ts,
packages/server/src/lifecycle-record-command-service.ts,
packages/server/src/operator-command-service.ts, packages/server/src/app.ts,
packages/server/test/lifecycle-record-command-service.test.ts,
packages/agent-runtime/src/growth-mission.ts,
packages/db/src/external-action-store.ts,
packages/db/test/google-play-publication-recovery.integration.test.ts,
apps/cms/src/components/OperatorLearning.tsx,
apps/cms/src/components/ListingIntentPlanReview.tsx,
apps/cms/test/listing-intent-plan-review.test.tsx,
apps/cms/src/components/PlayListingObservationPlan.tsx,
apps/cms/test/play-listing-observation-plan.test.tsx,
apps/cms/test/operator-learning.test.tsx,
packages/agent-runtime/test/growth-mission.test.ts,
packages/db/src/listing-publication-guard.ts,
packages/db/src/store-conversion-plan-store.ts,
packages/db/test/store-conversion-plan-store.integration.test.ts,
packages/db/test/store-conversion-readout-store.integration.test.ts,
packages/db/test/listing-publication-guard.integration.test.ts,
packages/server/src/http-errors.ts, this document.

Use existing postgres, Temporal and Zod dependencies; no new runtime/dependency or
parallel control plane. One cohesive card; shared contracts/service precede UI.
Choose primary independent Luna review once. This affects policy/execution and
requires canonical build, serial real PostgreSQL and quality acceptance after
focused/static checks and exact committed-range review. Before freezing review,
verify retained 312/328/329 patch identities and merge only their ancestry using
Git without changing accepted source. Delete those original refs normally only
after accepted integration. Preserve unrelated checkout edits.

## Adverse-case matrix

- Foreign app/company/package, changed source hash or attestation: refuse, no write.
- Edited criteria/variant, stale proposal or wrong plan digest: refuse, no retarget.
- Same request and same payload: return original receipt; changed payload: refuse.
- Concurrent bind/edit/publication: one serialized accepted target, no hidden launch.
- Approval before binding, failed/ambiguous publication: blocked, no observation window.
- Active acquisition window: hold intent publication; original criteria unchanged.
- Pacific DST boundary: 28 calendar days, no fixed 24-hour approximation.
- Missing/late report, zero visitors or under 100 visitor-days: no false success.
- Complete 28-day sample: independent median expected value and source links.
- Terminal readout: replay stable, late data cannot redefine prior outcome.
- Operator UI: exact variant/criteria visible; stable retry identity and double-submit
  guard; binding distinct from existing exact publication approval. Preparation
  evidence is labeled historical; approved/running intent readouts remain visible
  and verified publication is never labeled an unlaunched draft.

## Accepted integration prerequisite

The canonical branch also contains accepted task334 at
`ce0a4e4cfef6b7ea62acad58ed54b3a6c9edfbe8`. Its workflow package/profile is
consumed unchanged. The final integration manifest includes those exact paths
only so full-range review and canonical validation from the shared batch
baseline cover the current combined source; this grants no authority to edit
that task's implementation. Task330's product ownership remains the paths above.

## SQL coverage lane

The intent preparation/execution stores and publication guard follow the existing
real-PostgreSQL coverage lane: unit-only coverage excludes these SQL modules when
integration tests are disabled, and includes them when explicitly enabled. The
coverage thresholds remain unchanged. Canonical acceptance still requires the
serialized real-PostgreSQL suite plus unit coverage and all other quality checks.
The integration manifest also owns `vitest.config.ts` for that conditional list.
