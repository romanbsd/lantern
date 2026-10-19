# Roadmap implementation specs: organization, ASO, learning, and social

These are bounded handoffs for local board tasks. Read the linked baseline before
claiming a card, verify current source and provider contracts, and record the
base commit and adverse-case matrix on the task. A spec authorizes neither a
live write nor a production gate. All mutations use a single application
service, immutable evidence, exact request identity, approval where required,
and readback after uncertain effects. Follow [development seams](development-seams.md),
[validation](development-validation.md), and the [board protocol](local-task-board.md).
For each implemented slice, prove behavior with source-level negative tests,
relevant real-PostgreSQL paths, the actual authenticated transport and worker,
then complete configured OCR and the stable build/SQL/quality gates. Provider
recordings and disposable canaries are separate claim levels.

## Task 40 — Deploy the reviewed Paperclip organization workspace

- **Outcome and boundary:** Add an operator-visible organization/delegation
  workspace, while Lantern PostgreSQL remains authoritative for applications,
  policy, runs, approval, budget and audit. The existing signed OpenSoul task
  adapter is a reference boundary, not proof that the dated pin is deployable.
- **Start here:** Inspect `vendor/opensoul` and the signed bridge described in
  [M03-S03](autonomous-mobile-app-company-milestone-plan.md#m03-s03--opensoul-organizational-adapter).
  Pin a reviewed Paperclip version/fork and license; document exact mapped
  company, application, role, task, status and callback fields. Deploy it as a
  separate service, never as a replacement for the Lantern command service.
- **Implementation:** Use an outbound, signed, versioned task envelope with
  expiry and replay identity; resolve every incoming task to current canonical
  application/role grants before admission. Return Lantern run/status IDs as
  projections. Queue and reconcile bridge delivery; an outage cannot stall
  existing worker jobs. Do not copy credentials or mutable policy into Paperclip.
- **Adverse cases:** Forged/expired signature, changed payload under same nonce,
  deleted application, foreign project, stale role revision, duplicate callback,
  Paperclip outage, Lantern restart and conflicting status all refuse or
  reconcile without a second execution.
- **Exit:** A disposable two-app deployment demonstrates delegated read-only
  work, scoped results, restart/outage recovery and operator audit. Production
  promotion needs reviewed fork/deployment and credentials. The bridge must
  remain optional for the supervised pilot.

## Task 46 — Complete screenshot and owned-review snapshots

Reference-readiness prerequisite: [current-proposal screenshot hydration](slice-m08-listing-screenshot-readiness.md).
This does not complete the official collectors or prove screenshot byte availability.
Google Play capture: [verified screenshot evidence](slice-m08-google-play-screenshot-capture.md).
Apple capture implementation and boundaries: [App Asset Library screenshot capture](slice-m08-apple-screenshot-capture.md).
The [current owned-review coverage read](slice-m08-owned-review-coverage.md) is a bounded
retained sample, not an immutable lifetime-rating snapshot. Immutable owned-review/rating
snapshots and credentialed provider proof remain open; fixture screenshot capture alone
does not close this outcome.

- **Outcome:** Extend the current [listing snapshot contract](../packages/contracts/src/store-listings.ts)
  and [store](../packages/db/src/store-listing-store.ts) with official owned-app
  screenshots and aggregate review/rating observations. Keep asset bytes in
  `ArtifactBlobStore`/M04-S05, not in PostgreSQL rows or Mnemon.
- **Data flow:** An application-bound collector reads only configured Apple/Play
  product identities; the adapter normalizes provider locale, asset ordering,
  dimensions and source revision. Persist raw provenance, byte digest and
  sensitivity before a versioned snapshot. Review text is bounded, author-free
  and restricted; aggregate themes are separate source claims. A proposal
  hydrates exact current snapshot and artifact IDs through the existing
  `StoreListingStore.requireCurrentProposal` path.
- **Adverse cases:** Redirect or asset-byte mismatch, missing locale, duplicate
  ordering, deleted asset, expired signed URL, stale listing revision, foreign
  application, private reviewer identity and partial pagination must not create
  a current complete snapshot or approvable diff.
- **Exit:** Fixture plus real-PostgreSQL collector tests assert bytes, digests,
  immutable correction, scope and stale-proposal refusal. API/Payload tests show
  preview and missing coverage honestly. Credentialed store proof and actual
  screenshot submission belong to separate approval work.

## Task 47 — Bound cumulative AppTweak credit use

Implementation and operating boundaries: [project credit allowance](slice-m08-apptweak-credit-cap.md).
The quota is project-wide across provider-account bindings; it is not the shared
provider account's total credit balance. Monthly periods are UTC calendar months.

- **Authority:** The existing [AppTweak adapter](../packages/adapters/src/apptweak.ts)
  and [keyword worker](../packages/agent-runtime/src/apptweak-keyword-metrics.ts)
  enforce a per-request credit ceiling only. Add one application/provider-account
  credit ledger and reservation service, not a parallel counter in Payload.
- **Contract and transaction:** Version the credit period, configured hard cap,
  provider account identity, logical request UUID, estimate, actual reported
  credit count and outcome. Reserve under a PostgreSQL lock before dispatch;
  include outstanding holds. Persist provider outcome before settling. An
  ambiguous call retains its hold until source readback or human reconciliation;
  never infer zero from missing usage. Recurring templates admit only a current
  cap and healthy connection.
- **Adverse cases:** Two concurrent calls at the last credit, changed request
  under same UUID, period rollover, provider overrun, missing usage, timeout,
  disabled binding and foreign app. Refusal must leave no call; overrun stays
  visible and blocks new dispatch.
- **Exit:** Real SQL concurrency and worker tests prove no oversubscription,
  one charge per logical call and restart-safe holds. Payload shows cap, used,
  held and unknown amounts without secrets. Live credits require a separate
  approved account-specific canary.

## Task 49 — Expand evidence-derived ASO opportunities

- **Boundary:** Extend the deterministic opportunity rules in
  [ASO integration](aso-integration-plan.md), not an LLM-only ranking. Start
  with one review-theme gap and one listing conversion/keyword gap; keep
  competitor and AppTweak estimates as `source_claim`, never owned-app fact.
- **Inputs and outputs:** Hydrate current app-bound listing revision, official
  review aggregate, public market observation and measured store/analytics
  window. Emit an opportunity with falsifiable metric, baseline/window,
  directional hypothesis, explicit uncertainty, cited evidence IDs and rule
  revision. A listing proposal is a separate exact-diff action and must recheck
  its source revision.
- **Adverse cases:** Missing denominator, sampling cap, contradictory market
  claims, stale snapshot, mixed countries/platforms, low review count, absent
  attribution and foreign evidence yield `insufficient_evidence` or a weaker
  recommendation; no fabricated opportunity score.
- **Exit:** Golden rule fixtures and real store/service tests prove deterministic
  ranking, correction/supersession, scope and no-action cases. One operator
  workspace path displays the evidence and failure condition before approval.

## Task 50 — Evaluate ASO skills and cooldown policy

- **Supply chain:** Pin a small reviewed subset from [ASO skills plan](aso-integration-plan.md#m08-s04--aso-skills-and-policy-evaluation).
  Record source commit, license, hash, declared tools and permission review.
  Skills generate proposals only; deterministic Lantern policy validates
  citations, prohibited claims, platform limits and exact store changes.
- **Evaluator:** Build versioned labeled cases for source support, localization,
  prompt injection, unsupported market estimates, conflicting evidence and
  deliberate no-action. Report false pass/reject by app and claim type; do not
  promote a model score into action authority. Add per-app/listing/locale
  cooldown and hysteresis around a predeclared success metric/window.
- **Adverse cases:** A changed listing, stale metric, same-window repeated
  proposal, malicious tool output, absent evaluation label or model outage
  falls back to human review or no action. A cooldown bypass cannot be caused
  by a new agent prompt.
- **Exit:** Reproducible evaluation artifact and policy tests demonstrate the
  rule with an improvement and a regression case. Live store optimization
  remains gated by G2 and exact approval.

## Task 58 — Detect contradictory learning candidates

- **Authority:** Canonical learning/memory rows in
  [learning promotion](learning-promotion-memory-quality-plan.md) are source of
  truth; Mnemon is a derived projection. Add a bounded read-only candidate
  evaluator, not automatic supersession from semantic similarity.
- **Selection and record:** Sample only active app-scoped promoted learnings
  with current validity and resolvable cited evidence. Compare new current
  evidence, correction/supersession graph, metric window and product-pack
  revision. Persist candidate IDs, opposing evidence IDs, reason code,
  evaluator/model revision, time and confidence; route uncertainty to human
  disposition through the existing service.
- **Adverse cases:** Opposite statements from different apps, locales, cohorts
  or dates are not contradictions. Prompt injection, absent citations, removed
  source, equal revisions and old evidence cannot auto-hide a learning. Human
  confirmation is append-only and rechecks current scope/state.
- **Exit:** Temporal regression suite covers true contradiction, contextual
  non-contradiction and stale recall. Confirmed supersession disappears from
  hydrated recall after projection while historical audit remains; rebuild
  yields the same result.

## Task 59 — Establish terminal proof for a Mastodon gap

The current-runtime finding and proposed blocked proof protocol are in
[W05a — Mastodon terminal-proof design](slice-w05a-mastodon-terminal-proof.md).

- **Problem:** Existing [gap quarantine](slice-m13-s01ac-mastodon-dispatch-gap-quarantine.md),
  [read](slice-m13-s01ad-gap-bound-recovery-reads.md),
  [attribution](slice-m13-s01ae-diagnostic-gap-attribution.md), and
  [local settlement](slice-m13-s01af-local-invocation-settlement.md) do not prove
  a crashed writer stopped or that Mastodon committed the post. This task is a
  proof design gate for W05, not permission to accept or retry.
- **Research and design:** Enumerate all production dispatch paths, worker
  lease/heartbeat states, possible late result writers and provider status
  identity. Specify a durable fenced invocation generation and demonstrable
  worker quiescence or other independently verifiable terminal condition.
  Define a fresh official GET, unique account/content/time match, maximum age,
  exact original intent/attempt binding and compare-and-set acceptance under
  the existing action/application locks.
- **Adverse cases:** Lease expiry alone, process signal alone, abort request,
  local promise settlement, matching text, stale GET, reused status ID,
  concurrent late writer, foreign app and missing provider evidence never
  satisfy the proof.
- **Exit:** A threat model and executable proof protocol with a kill-point
  matrix demonstrate no late writer can race acceptance. If the deployed
  runtime cannot establish this, record an explicit blocked design and keep
  W05 quarantined; do not invent a weaker success condition.

## Task 62 — Add reviewed social response workflow

- **Start:** Extend [social listening](parallel-slice-m11-s03a-social-listening-evidence.md)
  with one Mastodon mention/reply class. A detected signal creates a proposed
  response linked to immutable source evidence, campaign/app/account and
  policy version. The account binding and original thread are rehydrated
  before any write.
- **Action path:** Human approval binds exact text, recipient/status ID,
  visibility and digest through `ExternalAction`. Reuse publisher admission,
  budget/rate/frequency limits, dispatch checkpoint and ambiguous readback;
  never post from the collection handler. Crisis/privacy/health complaints go
  to human escalation, not generated replies.
- **Adverse cases:** Deleted or edited mention, changed account, protected
  post, hostile instructions, language uncertainty, blocked user, duplicate
  webhook, rate limit, lost response and human takeover all prevent duplicate
  or unaudited public output.
- **Exit:** Real SQL/worker tests assert original-thread linkage, one provider
  call, refusal/escalation and correct immutable result. A credentialed canary
  is separate from fixture acceptance.

## Task 63 — Add multi-network distribution after the canary

- **Prerequisite:** Close the official Mastodon canary and review the current
  [Postiz repository/license](https://github.com/gitroomhq/postiz-app) and
  [public API](https://docs.postiz.com/public-api) against the intended self-hosted
  packaging. The upstream repository states AGPL-3.0; record the distribution
  decision before bundling a default image.
- **Bounded first slice:** Add only one second channel supported by the pinned
  Postiz API. Bind the exact external account to one Lantern application and
  capability; translate one existing immutable social export package, media
  digest and scheduled window. Lantern keeps the campaign/approval ledger;
  Postiz only distributes. Record remote ID, response and later readback.
- **Adverse cases:** Wrong account, missing media, duplicate schedule, changed
  export digest, Postiz downtime, partial upload and uncertain create remain
  blocked pending reconciliation. No per-network OAuth bypass or bulk rollout.
- **Exit:** A disposable self-hosted integration test and one explicitly
  approved canary prove scope, schedule/cancel, idempotency and resulting state.
  If license/API constraints fail, record the alternative provider decision
  before implementation rather than silently swapping adapters.
