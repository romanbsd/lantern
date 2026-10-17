# Roadmap implementation specs: engineering, support, and company operation

Follow the [shared slice rules](roadmap-specs-market.md). These slices consume
existing canonical applications, evidence, approval, budgets, audit and
PostgreSQL stores. Repo content, CI output, support text, provider bodies and
agent proposals are untrusted data. No agent may expand its own permission,
change evaluation criteria or publish a release from a generated artifact.

## Task 78 — Govern repository issue and PR mutations

- **Existing seam:** Reuse [operator repository bindings](parallel-slice-m15-s01b-operator-repository-bindings.md),
  read-only [CI evidence](../packages/db/src/repository-ci-evidence-store.ts)
  and [roadmap decisions](../packages/server/src/product-roadmap-decision-service.ts).
  First support issue creation from a committed roadmap item; PR creation
  follows only after that exact path passes.
- **Mutation:** A domain service validates current app/repository binding,
  allowed owner/repo/branch, source roadmap decision and evidence. Propose an
  `ExternalAction` containing title/body digest and stable external marker.
  Human approval precedes one GitHub write; a fresh read matches marker and
  repo identity before success. For a PR, bind the reviewed patch artifact,
  source/base commit, head branch, required checks and exact diff digest;
  branch push authority is separate from opening a PR.
- **Adverse cases:** Transferred repo, disabled binding, deleted roadmap item,
  default-branch change, duplicate marker, stale patch, foreign installation,
  GitHub 5xx after acceptance and conflicting title must not create another
  issue/PR. Provider readback ambiguity stays reconciling.
- **Exit:** Recorded GitHub contract, SQL/service/authenticated relay tests and
  a disposable repo canary prove least privilege, idempotency, one remote
  artifact and no code write from issue creation.

## Task 79 — Connect Eve coding roles to real isolated jobs

- **Current seam:** [Daytona job plan](parallel-slice-m15-s02a-daytona-coding-sandbox.md),
  [service](../packages/server/src/coding-sandbox-job-service.ts),
  [runtime](../packages/agent-runtime/src/coding-sandbox-runtime.ts) and
  [adapter](../packages/adapters/src/daytona-coding-sandbox.ts) already create
  patch/transcript/manifest artifacts in a synthetic SDK replay. They neither
  invoke Eve planner/reviewer roles nor contact real Daytona.
- **Sequence:** Pin/review the current Daytona SDK and record a sanitized
  contract against a disposable workspace. Add one scoped Eve tool façade
  that requests a canonical job; the service, not the agent prompt, selects
  repository binding, exact base commit and sandbox policy. Keep planner and
  reviewer roles read-only; only an authorized implementer may change files.
  Reviewer receives immutable patch and test artifacts after the sandbox is
  destroyed. Preserve existing no-push/no-PR boundary until task 78 supplies
  a separate approved action.
- **Adverse cases:** Sandbox escape, network allowlist bypass, token in
  transcript/diff, untrusted repo instruction, command ambiguity, worker death,
  cancellation, cleanup failure and policy revision change remain fail-closed
  and auditable; never repeat an ambiguous command.
- **Exit:** Real SDK recording and one deployed-worker disposable canary prove
  isolation, policy enforcement, exact artifact digests, cleanup and independent
  reviewer disposition. Synthetic replay alone is insufficient.

## Task 80 — Prove independent CI and security review

- **Source:** Extend [M15-S03a CI/security evidence gates](parallel-slice-m15-s03a-ci-security-evidence-gates.md)
  and the current repository evidence store. Pin one GitHub repository and CI
  workflow; enumerate required build, test, coverage, dependency, static
  analysis and mobile-device/artifact checks before evaluating a patch.
- **Decision:** Ingest each check conclusion, source run/commit, artifact hash,
  tool/version, coverage basis and expiry as immutable scoped evidence. A
  deterministic gate validates required set, exact commit/artifact match,
  branch protection and no skipped/neutral/unknown result disguised as pass.
  Reviewer agent critique is supplemental; it cannot waive Semgrep/CodeQL/OSV,
  testing or a human finding. Classify flaky infrastructure separately and
  require a new run with retained original failure.
- **Adverse cases:** Stale green commit, missing security tool, partial test
  matrix, forged webhook, force push, failed artifact download, altered
  checksum, false coverage denominator and reused review across apps block.
- **Exit:** Inject seeded defect and failing checks into a disposable repo;
  promotion refuses until independently passing current evidence exists.
  Exercise actual CI collector, SQL projection, authenticated API and release
  gate; retain credentialed source IDs separately from fixtures.

## Task 81 — Execute staged release and rollback

- **Current seam:** [release-train state machine](parallel-slice-m15-s04a-release-rollback-state-machine.md),
  [command service](../packages/server/src/release-train-command-service.ts),
  verified release artifacts and M08 store submission are implemented locally.
  Add one provider actuator for a reversible staged rollout only after tasks
  78–80 and the relevant store certification.
- **Action path:** Pin environment, app, artifact checksum, platform release
  identity, initial fraction, guardrail metrics/window, rollback owner and
  expiry in an approved train. A worker checks current gate evidence, policy,
  app/provider state and approval immediately before one provider change.
  Fresh readback creates additive transition evidence. Pause and rollback are
  distinct exact actions; if a platform cannot revert a binary, define the
  actual safe fallback (halt rollout or approved replacement) and display it.
- **Adverse cases:** Regression during rollout, stale CI, provider lag,
  contradictory release state, ambiguous promote/pause, overlapping trains,
  app kill and missing guardrail measurement block progression; a restart
  resumes observation, not blind mutation.
- **Exit:** A disposable release drill traverses ready → staged → observed →
  pause/rollback with exact artifacts, one provider effect per approved step,
  independent status and complete audit timeline. Production release needs
  separate approval and operator sign-off.

## Task 83 — Add approval-gated customer-visible replies

- **Boundary:** Existing [Chatwoot human-assist service](../packages/server/src/support-human-assist-command-service.ts)
  and [adapter](../packages/adapters/src/chatwoot-support-actions.ts) handle
  non-customer-visible notes, labels and assignments. Add a distinct public
  reply risk class; passive webhook subscription never grants reply authority.
- **Contract:** Exact application/account/inbox/conversation binding,
  customer-visible text digest, source evidence IDs, current provider-state
  digest, consent/channel restrictions and trusted human actor. The domain
  service proposes `ExternalAction`; human approval is exact. At dispatch,
  re-read conversation/inbox, current state, controls and approval. Persist
  intent and provider checkpoint before/after one message call; reconcile
  uncertain outcomes via bounded official readback of the exact conversation
  and a stable correlation marker where provider support is verified.
- **Adverse cases:** Closed/transferred conversation, wrong inbox, deletion,
  duplicate webhook, changed text, sensitive complaint, stale approval,
  network loss after send and human takeover cannot duplicate a public reply.
  Unknown visibility remains blocked, not treated as private.
- **Exit:** Real SQL/action/worker/HTTP tests assert one visible effect,
  immutable evidence, scoped audit and refusal paths. A supervised Chatwoot
  canary is separate; no autonomous reply is granted here.

## Task 84 — Bound AgentBot to evaluated support classes

- **Precondition:** Task 83's exact public-reply and human takeover paths
  must be proven. Version per-application/inbox allowlist of low-risk FAQ and
  documented troubleshooting classes, source knowledge, max turns, response
  window, frequency and kill control. Keep all provider recipient identities
  and raw conversation text out of Mnemon.
- **Decision chain:** An evaluator cites a current product-pack answer and
  policy-authorized conversation excerpt, proposes class and text, and records
  confidence/uncertainty. Deterministic policy rejects refunds, commitments,
  abuse/anger, privacy/security/health issues, repeated failure, missing
  citation or non-allowlisted inbox. Approved low-risk automation still uses
  task 83 exact intent/admission/reconciliation; all other cases hand off.
- **Adverse cases:** Prompt injection in user message, mid-thread human
  takeover, changed FAQ, duplicate webhook, bot loop, timeout, provider loss
  and kill-switch activation must stop a reply and preserve handoff context.
- **Exit:** Labeled evaluation reports false autonomous passes by class;
  production-path tests prove mandatory handoff and no duplicate message.
  Enable only in an explicitly approved, supervised inbox canary.

## Task 85 — Close support-to-product outcome loop

- **Current seam:** [support-product signal ledger](../packages/db/src/support-product-signal-store.ts)
  accepts validated redacted signals; [roadmap decisions](../packages/server/src/product-roadmap-decision-service.ts)
  and product feedback are separate. Add a versioned extraction proposal,
  never direct autonomous product fact or cross-project memory.
- **Flow:** Aggregate repeated, consent/policy-authorized themes with source
  evidence, extractor identity, confidence, period and distinct-case count.
  Human validation links one signal to an opportunity, falsifiable roadmap
  hypothesis, release/intervention and predeclared outcome metric. The same
  causal chain records an observed post-change window and an explicit
  uncertainty assessment. Promote only validated abstract learning through
  the canonical memory service; raw conversations stay restricted.
- **Adverse cases:** Duplicate events, bot-generated messages, stale/edited
  conversation, two apps sharing an inbox, small sample, unlinked release,
  regression during rollout and correlation without exposure cannot become
  a claim of improvement.
- **Exit:** Actual webhook → redaction → signal → roadmap decision → release
  link → outcome → learning path is tested against PostgreSQL and the
  authenticated operator UI with negative privacy/isolation cases.

## Task 86 — Exercise cross-department incident response

- **Spec boundary:** Introduce a canonical application-scoped incident
  record only if existing release/approval and support records cannot express
  owner, severity, evidence, affected release, containment action and closure.
  Do not create a second ticket authority or let Chatwoot labels serve as
  incident state.
- **Flow:** An official support or release signal proposes an incident with
  source evidence and explicit confidence. A human or deterministic threshold
  confirms severity and assigns an owner. The incident can propose an exact
  capability pause, release hold/rollback, communication draft and follow-up
  measurement through their existing services. Every action retains its own
  approval and resulting-state readback. Closure requires observed containment
  and an owner-reviewed learning.
- **Adverse cases:** Cross-app webhook, duplicate signal, false alarm, stale
  release, unavailable provider, conflicting owners, delayed metrics,
  customer PII and process restart must not silently close or broaden an
  incident. A safety stop may occur without waiting for a model.
- **Exit:** A supervised seeded regression drill traces support/release
  evidence through escalation, pause, readback, customer-safe handoff and
  measured recovery; audit and privacy checks pass.

## Task 87 — Govern company self-improvement

- **Authority:** Agents may propose versioned role instructions, tool grants,
  evaluation datasets or policy candidates, but may not write live versions.
  Keep production authorization, budgets, gates and evaluation criteria under
  operator-controlled deterministic services.
- **Candidate lifecycle:** Persist source evidence, exact old/new digest,
  scope, affected roles/capabilities, predicted metric, failure threshold and
  rollback plan. Evaluate against fixed historical cases including hostile
  evidence and cross-app isolation. An independent reviewer and deterministic
  test gate attest results. Human approval is mandatory for any permission or
  spend increase. Deploy a bounded canary, compare declared metrics, then
  promote or roll back as an audited immutable transition.
- **Adverse cases:** Agent-authored evaluation tampering, dataset leakage,
  self-approval, prompt injection, stale baseline, partial canary, correlated
  vanity metric and ambiguous deploy must refuse promotion. A kill switch
  remains outside candidate control.
- **Exit:** A harmless role-text canary traverses propose → evaluate → approve
  → deploy → rollback/promotion with reproducible evidence, while all attempts
  at self-granted authority fail in production-path tests.

## Task 90 — Decide whether a remote Eve peer bridge is needed

- **Trigger:** This is contingent, not a build-ready task. Record a concrete
  cross-host actor/discovery or recovery need that the local RunWisp fleet and
  signed Paperclip bridge cannot meet. If no need exists, retain the deferral.
- **If triggered:** Define a transport-neutral Eve capability export with
  current application scope, agent/service identity, method grants, expiry,
  replay ID and canonical run binding. Review the pinned XMPP Agent Gateway
  bridge as one transport; business services cannot depend on XMPP stanza
  syntax. Authenticate and authorize at Lantern before a run/tool dispatch;
  PostgreSQL remains run/action authority. Bound remote failure and recovery
  through the existing queue and audit path.
- **Adverse cases:** Forged peer, replayed stanza, stale role, wrong app,
  network partition, duplicate delivery, lost acknowledgment and peer outage
  cannot create extra external effects or lose settled cost/output.
- **Exit:** A written need and reviewed threat model precede implementation.
  If approved, a two-host disposable test demonstrates scoped read-only
  delegation and failure recovery; any write capability needs a separate
  action-kind policy and approval slice.
