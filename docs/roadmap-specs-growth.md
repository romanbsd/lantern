# Roadmap implementation specs: paid media, autonomy, product, and store release

Use the [shared slice rules](roadmap-specs-market.md) and the authoritative
service/store path in [development seams](development-seams.md). These cards
remain backlog until their dependencies and review gates are satisfied. A
provider preview is not write permission, and an approval is not a bypass of
current policy, scope, limits or a kill switch.

## Task 64 — Build an approved non-delivering paid draft

- **Existing state:** The [paid-media operator flow](paid-media-planning-operations.md)
  has a local [draft service](../packages/server/src/paid-media-draft-service.ts),
  [store](../packages/db/src/paid-media-draft-store.ts) and adport 0.6.1
  validation-only shell preview. Its provider mapping explicitly lacks enough
  fields for a complete campaign; never apply the current shell as a full draft.
- **First implementation contract:** Select one provider/account with a
  documented, pinned operation sequence that can represent the complete
  Lantern revision: creative, aggregate audience, destination, tracking,
  conversion, dates, bid and spend. Add a provider-neutral exact remote-draft
  request/diff and immutable revision digest. The service rehydrates active
  campaign, approved creative, measurement baseline, connection/grants and
  current complete spend snapshot before proposing an `ExternalAction`.
  Reserve worst-case exposure transactionally before write admission. The
  adapter creates only paused/non-delivering state, then reads every required
  field back. Persist remote identity and evidence before success.
- **Adverse cases:** Unsupported field, provider default that could deliver,
  changed creative/revision, stale preview, over-cap concurrent reservation,
  partial create, lost response, missing usage and foreign account refuse;
  an uncertain create enters reconciliation without another create.
- **Exit:** A recorded provider contract and real SQL/action/worker tests prove
  complete exact readback and zero delivery. A later approved canary proves
  provider behavior; this card does not activate spend.

## Task 65 — Activate a paid canary with reconciliation

- **Dependency:** Task 64 must demonstrate one complete, verified, paused
  remote draft. Use the current paid-media binding and reconciliation store,
  `ExternalAction` lifecycle and application budget ledger. Do not invent a
  second ad account or campaign authority.
- **Action contract:** Separate activation, budget change and pause into
  distinct digests and risk approvals. Bind the exact provider account,
  remote campaign revision, time window, allowed creative/destination and
  maximum exposure. At claim time lock/recheck current scope, provider state,
  monthly/portfolio caps, controls, approval and reservation. The adapter
  reads before and after each mutation and retains request/response/result
  evidence; only verified paused-to-active transition counts as activation.
- **Adverse cases:** Remote drift, already active campaign, lower cap,
  provider timeout after acceptance, delayed spend rows, mixed currency,
  app kill, revised draft and concurrent activate requests cannot bypass the
  original approval or replay a write. Unknown spend remains held, not zero.
- **Exit:** Fixture plus disposable provider canary demonstrate one activation
  and readback, account isolation, duplicate suppression, ambiguous read
  reconciliation and actual-spend reservation accounting. Task 66 separately
  proves automatic stop; no production spending authority is implied.

## Task 67 — Complete policy admission for action kinds

Bounded registration/inventory prerequisite:
[enabled action admission coverage](slice-m13-action-admission-coverage.md).
It distinguishes existing approval-only execution from Mastodon's transactional
profile; the other action families still need their own atomic admission work.

- **Boundary:** Extend the existing [capability policy](../packages/contracts/src/capability-autonomy.ts),
  [deterministic evaluator](../packages/core/src/capability-autonomy.ts) and
  [PostgreSQL store](../packages/db/src/capability-autonomy-store.ts). UnifAPI
  billed reads and Mastodon dispatch have bounded admissions; broad policy
  fields alone do not guard other external effects.
- **Sequence:** Inventory every registered external action and billed tool at
  worker claim. For each next action kind, define a versioned immutable risk
  profile derived from the canonical saved request, required evidence IDs,
  spend class and rollback semantics. Add one shared transactional admission
  interface that reads current policy, kill/control state, exact approval,
  ledger exposure and canonical evidence at one database clock. Persist
  allow/refuse receipts bound to attempt and policy revision before provider
  dispatch. Wire one action family per slice; unsupported kinds always refuse
  when autonomy policy is required.
- **Adverse cases:** Changed attempt/request, expired policy, foreign evidence,
  unknown historical cost, concurrent kill/cap change, replay of old allow,
  no current profile and callback from an unregistered adapter refuse. A
  shutdown-safe pause has an explicit separate profile.
- **Exit:** A registry-to-admission coverage test lists every enabled kind and
  its status. Real transaction races and worker tests prove refusal before
  provider I/O; operator diagnostics show why without granting replay authority.

## Task 68 — Govern portfolio allocation beyond preview

- **Existing seam:** The [read-only capped preview](slice-m13-s03a-portfolio-budget-planning.md)
  and [core allocator](../packages/core/src/portfolio-budget-planning.ts)
  give lossless arithmetic, not expected-value ranking or reserved funds.
- **Proposed slice:** Version the portfolio goal, app goal/priority, evidence
  window, baseline metric, expected-value range, uncertainty, cost bound,
  reserve and exploration quota. Produce an explainable ranking with a
  declared objective and failure condition; unsupported or cross-app-private
  inputs must be excluded. Persist immutable proposal/digest and an operator
  decision. Accepted allocation calls the one authoritative budget service
  under an application/portfolio lock, rechecking current ceilings, reserved
  exposure and app status. The proposal cannot directly authorize an external
  action; execution still passes task 67 policy/admission.
- **Adverse cases:** Missing metric denominator, conflicting evidence,
  revised app budget, stale plan, double acceptance, concurrent allocations,
  currency mismatch and foreign-app details fail closed without a partial
  reservation. Rejection and supersession remain auditable.
- **Exit:** Pure ranking fixtures explain every choice; real SQL races never
  exceed app or portfolio caps; authenticated Payload shows proposed and
  resulting budgets plus uncertainty, with no spend induced by preview.

## Task 70 — Connect feedback to roadmap commitment

Bounded implementation: [Feedback-backed roadmap proposals](slice-m14-s01-feedback-roadmap-bridge.md).
Reuse existing explicit clusters and the governed goal-commitment API; the MVP
proposal/commit workflow is human-operated, with later agent submission and
Paperclip projection kept separate.

- **Current authority:** [Feedback intake](../packages/db/src/product-feedback-store.ts),
  [support signals](../packages/db/src/support-product-signal-store.ts),
  [roadmap decisions](../packages/server/src/product-roadmap-decision-service.ts)
  and goal commitments already exist. This slice connects them through one
  canonical, application-scoped service, not through label-count inference.
- **Flow:** Cluster only redacted, policy-authorized evidence by versioned
  issue/theme criteria. Persist cluster revision, member evidence IDs,
  extractor provenance and uncertainty. Propose one roadmap priority and
  acceptance metric against a current goal/problem, with alternatives and
  falsifiable prediction. A human commits/rejects through existing decision
  authority. Optional Paperclip task sync is an outbound projection after
  commit, never the source of roadmap state.
- **Adverse cases:** Duplicate support messages, source correction/deletion,
  conflicting product packs, foreign app, tiny sample, same requester across
  channels, stale goal revision and rejected proposal do not create a committed
  item or claim customer demand as measured effect.
- **Exit:** Real SQL and authenticated Roadmap/Learning tests trace source to
  proposal, decision, goal and next measurement. Correction/supersession keeps
  old evidence visible and updates only current projection.

## Task 88 — Add Apple release submission and state readback

- **Provider research:** Apple's [Builds documentation](https://developer.apple.com/documentation/appstoreconnectapi/builds)
  distinguishes upload/processing from review submission. The older
  [app store version submission resource](https://developer.apple.com/documentation/appstoreconnectapi/app-store-version-submissions)
  is deprecated; the implementation must pin the current
  [Review submissions](https://developer.apple.com/documentation/appstoreconnectapi/review-submissions)
  contract. A phased release is available only for an update, and a manual
  release request is separate from approval by App Review. Pin API revision
  and supported operations before coding.
- **Bounded path:** Use existing [release artifact](../packages/db/src/release-artifact-store.ts)
  and readiness services. Select a pre-uploaded processed Apple build by
  exact app/platform/version/build identity, or add a separately reviewed
  byte-upload adapter if its current API supports digest verification; never
  treat a registered IPA URL as an uploaded build. Stage a risk-class-3
  `ExternalAction` binding artifact checksum, CI attestation, version, build,
  review metadata and target. Recheck current app controls, official build
  association, grants and review readiness at dispatch. Submit once, persist
  response, then poll official review/version state as additive evidence.
- **Adverse cases:** Processing incomplete, wrong bundle/platform, existing
  live review, missing review detail, stale artifact, app rejection, 429,
  ambiguous submit and changed state refuse/reconcile without resubmission.
  Release-to-customers and rollback remain separate governed actions.
- **Exit:** Recorded contract tests and real action/store/worker tests cover
  exact approval, no duplicate submission and independent state readback. A
  disposable TestFlight/review target requires separate operator approval.

## Task 89 — Certify attribution inputs and decision limits

- **Current seam:** [Attribution confidence](parallel-slice-m10-s02a-attribution-confidence-evaluator.md)
  evaluates normalized observations; it does not create provider data or
  causal authority. Add one bounded adapter path for action exposure and
  downstream aggregate outcome with app, cohort/window, source, coverage and
  correction identity. Prefer configured existing GA4/PostHog/store reports.
- **Policy:** Pin attribution model, lookback, lag, identity coverage,
  contamination assumptions and declared intervention before collecting.
  Preserve conflicting reports as separate evidence; compute only the
  evaluator's allowed grade and explain its maximum permitted use. A weak or
  unusable grade may inform planning but cannot raise autonomy or spend.
- **Adverse cases:** Missing exposure, cross-device gaps, platform privacy
  thresholds, partial day, mismatched currency/region, organic overlap,
  changed attribution model, late provider correction and foreign app are
  graded down or refused, never silently imputed as zero.
- **Exit:** Fixture and real-PostgreSQL collector/evaluator tests reproduce
  grades from cited immutable inputs and preserve supersession. A credentialed
  canary compares at least two plausible models and displays uncertainty;
  it does not claim causal lift without experimental design.
