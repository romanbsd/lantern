# Delivery and operational readiness

Reconciled 2026-10-16 through W02l integration source `8af70a5`
and the scoped review-tooling integration; the fixed
delivery wave still derives from baseline `9edd240` and M13-S03a.
The former **83% overall completion estimate is withdrawn**: it had no fixed
denominator, mixed future company scope with current marketing delivery, and
did not distinguish code from an operationally proven loop. Do not reuse it.

## Read this before deciding to run autonomously

The 2026-10-21 SaaS scope adds a separate release track:
[private customer workspaces and accounted managed-model usage](saas-mvp-plan.md).
The existing multi-application operator platform is not proof of multi-customer
authorization. Public registration, customer execution, token attribution and
aggregate workspace spending limits require that track's explicit acceptance;
billing and guided onboarding are deferred. The lifecycle measures below retain
their original denominators and must not be presented as SaaS completion.

Lantern has extensive locally tested infrastructure and adapters. The signed-in
Mycologist first-use pilot was closed locally; the full live marketing loop and
autonomous company are **not certified**. More schema fields, refusal cases, or
review fixes do not independently close a business outcome or release gate.

Use three separate views, never average them into a percentage:

| Measure                  | Current evidence                                             | Meaning                                                                                                                    |
| ------------------------ | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| First-use pilot          | L00-S02b locally closed; historical 2026-09-29 evidence      | Operator login, bounded research, evidence, opportunity, hypothesis and defer decision; not a fresh deployment attestation |
| Next delivery wave v1    | 1 of 8 targets closed: W01 at `ff691a3`                      | Equal-count delivery targets, **not** effort-weighted or whole-project completion                                          |
| Production release gates | 0 of 6 have a closure certificate in this reconciled roadmap | **Unverified**, not six observed failures; local fixtures and code availability do not certify live operation              |

The pilot evidence includes earlier failed/incomplete attempts followed by the
[rebuilt-CMS completion](pilot-evidence/l00-s02-supervised-mycologist-pilot.md#rebuilt-cms-completion--2026-09-29).
Use the latest section rather than its historical opening warning.

## Fixed next delivery wave v1

W07 now has an application Economics workspace, a selected-advertising comparison,
and [Google earnings source-snapshot audit](slice-w07c1-earnings-source-audit.md).
The audit detects source/ledger mismatches and obsolete partition residue. It
verifies collected snapshots only; W07 remains open for provider-backed revenue
coverage/finality, subscription authority and the remaining business costs.

W04a [measurement queue replay](slice-w04a-measurement-queue-replay.md) hardens
GA4/GSC logical request admission and in-session ambiguous UI retries. Task #26
tracks local acceptance; it neither collects live data nor closes W04.

W03d [mutation receipt inspection](slice-w03d-mutation-receipt-inspection.md)
adds read-only scoped provider-write visibility in the operator workspace. Task
#24 tracks local acceptance; it does not close W03's independent live drill.

W03c [confirmed mutation receipts](slice-w03c-mutation-receipts.md) retains known
provider effects even when delivery fails. Task #23 tracks local acceptance;
receipts neither imply publication success nor close the independent live drill.

W03b [confirmed public-removal enforcement](slice-w03b-confirm-public-removal.md)
aligns the publishing adapter with W03a's persisted evidence checks. Local Kanban
task #22 tracks acceptance; this does not close W03's independent live drill.

W03a [persisted public-delivery checks](slice-w03a-public-delivery-proof.md) are
implemented. Acceptance evidence is tracked on local Kanban task #21. They
strengthen the existing read-only proof, not the delivery
denominator: W03 still requires approved live publication, independent public
verification and compensation. W02l's [actual deployed-worker bootstrap](slice-w02l-deployed-worker-bootstrap.md#current-local-delivery--2026-10-16)
is locally exercised, including original-job recovery and consumed canonical
results. Kanban tasks #16/#19/#20 retain review and integration evidence; this
does not close W02's independent operational exit.

This is an explicitly bounded planning denominator. Adding a micro-slice does
not add a new target. Change the denominator only through a named version and
record the old and new scope. A target closes only at its stated exit; preserve
the accepted commit and sanitized evidence. A full build/test report is required
for slice acceptance separately from a focused-test implementation claim.

| ID  | Operator outcome / acceptance boundary                                                                | Current status                                                      | Next blocker                                                                                                 |
| --- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| W01 | Enter a planning pot and priorities; obtain a lossless, capped, app-scoped preview without a write    | Closed: M13-S03a, accepted source `ff691a3`                         | No spend authority; goal/evidence-based allocation remains future M13 work                                   |
| W02 | Recover an in-flight Eve turn across a native-host/RunWisp restart without duplicate external effects | Open; W02l actual deployed bootstrap locally exercised at `8af70a5` | Explicitly authorized live-provider and systemd proof; no production persistence enablement yet              |
| W03 | Approve exact owned content, publish, independently verify its public result, then compensate         | Open; fixture-tested publishing path                                | Explicitly approved credentialed publish/compensate drill                                                    |
| W04 | Collect real GA4/GSC measurement into the canonical ledger for the same loop                          | Open; collectors implemented                                        | Scoped credentials and linked run/artifact/observation evidence                                              |
| W05 | Safely resolve a missing-result Mastodon publication without another POST                             | Partial; diagnostic reads/attribution/local settlement exist        | Separately verified terminal-writer proof, fresh GET and atomic acceptance; settlement alone is insufficient |
| W06 | Activate and automatically stop a tiny approved paid-acquisition canary                               | Partial; read/draft/preview work exists                             | Official provider execution/readback, reconciled spend and stop proof                                        |
| W07 | Explain app-level revenue, acquisition cost and unit economics from authoritative sources             | Open                                                                | Bounded finance source/contracts and reconciliation; no private cross-app fact leakage                       |
| W08 | Independently review/test a sandboxed patch, then govern its real release and rollback                | Partial; sandbox/artifacts/CI gates/release state machine exist     | Governed repository/PR and provider release execution connected end-to-end                                   |

W02–W04 close the immediate G2 operational gap; they should take precedence over
another series of diagnostic micro-slices when authority and credentials exist.
This task does not authorize live writes or billable drills. If those prerequisites
are missing, report the external blocker and pick a coherent remaining code outcome.

[W02f evidence](slice-w02f-authenticated-role-restart.md#verification-status)
proves original-session recovery with an uninterrupted peer and one effect per
role on one Ubuntu container. It is not native fleet/application authorization
or accounting evidence. Its full test report and clean OCR were verified against
identical source fingerprints separately; the test wrapper itself has no attached
review and does not claim a combined acceptance certificate. W02 remains open.

[W02g](slice-w02g-canonical-recovery-ledger.md#accepted-local-evidence) preserves
result/message/error at the cursor checkpoint and proves continuation, settlement
retry, late cancellation, scope refusal and ambiguity against real canonical
PostgreSQL stores and the worker/audit path. Its combined acceptance report is
green; its queue/Eve stream are deterministic ports, not a native interruption.
Neither this report nor W02f closes W02 or permits production enablement.

[W02h](slice-w02h-runwisp-canonical-recovery.md#accepted-local-evidence) adds real
RunWisp process replacement through the exact production launcher on one Ubuntu
host with PostgreSQL. Original session/output, one checkpoint effect, one settled
reservation, one result and scoped audit were independently verified. Its combined
acceptance is green. The queue remains a deterministic delivery port and model
usage is synthetic zero; no production queue redelivery, billable provider,
systemd deployment or native cancellation/ambiguous-mutation certificate follows.
[W02i](slice-w02i-real-queue-recovery.md#accepted-evidence) replaces that
deterministic delivery port with actual atomic pg-boss admission, kills a separate
worker and observes one redelivery to a distinct replacement. Original job/session,
one effect/result/settlement, positive synthetic accounting and pre-dispatch
cancellation were verified on the same Ubuntu host. Its complete configured review
and stable build/PostgreSQL/quality certificate passed. This is a fixture-specific
capability using production runtime adapters, not the complete deployed bootstrap
or a live-provider/systemd certificate.

[W02j](slice-w02j-native-cancellation.md#accepted-evidence) locally closes the
native late-result cancellation and budget-refusal cases at `ce7b999`. The original
cancelled run/job retains completed output, one result/settlement and scoped audit;
a separate zero-budget application is refused in one attempt without new native
Workflow IDs or effects. Typed budget denials no longer retry into misleading
unbound-session ambiguity. Complete configured review and full stable acceptance
passed, with no live spending or production enablement.

[W02k](slice-w02k-native-ambiguity.md#accepted-evidence) locally proves accepted
native creation with response loss, exactly one backend session/effect, one
original-job retry and terminal ambiguous refusal. Unknown cost stays reserved,
not settled as zero or released. A separately seeded application's get/cancel
are refused through the authoritative coordinator without altering the original
state. Full configured review and stable acceptance passed at `c14a14b`. W02
remains open; the next bounded code outcome is
[W02l deployed-worker bootstrap](slice-w02k-native-ambiguity.md#next-slice--w02l-deployed-worker-bootstrap).

## Engineering map, not a percentage

These are the original 16 milestone groups, not 16 equal-sized tasks. “Locally
tested core” means a bounded production caller and local regression evidence,
not that every provider, UI path or entire milestone exit has passed live.

| Milestone               | Delivered core / source seam                                                                                                                                                  | Important remaining boundary                                                                           |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| M01 memory              | Scoped canonical memory and derived Mnemon projection: [memory package](../packages/memory/src)                                                                               | Current-deployment embedding, rebuild and isolation proof                                              |
| M02 operations          | Native systemd deployment, backup/recovery and push deployment: [VPS guide](VPS_DEPLOYMENT.md)                                                                                | Credentialed operational certification, restore and in-flight restart                                  |
| M03 portfolio           | Dynamic apps, profiles and connections: [application store](../packages/db/src/application-store.ts)                                                                          | Fresh third-app operator proof; production Paperclip organization workspace                            |
| M04 measurement         | Shared ledger and collectors: [measurement store](../packages/db/src/measurement-store.ts)                                                                                    | Credentialed sensor proof, particularly the G2 measurement                                             |
| M05 intake              | Schedules, voice/market evidence and ranked opportunities: [planning store](../packages/db/src/opportunity-planning-store.ts)                                                 | Repeated live decision cadence and measured benefit                                                    |
| M06 marketing team      | Eight Eve roles, RunWisp, bounded tools and review: [Eve host](../packages/agent-runtime/src/eve-host.ts)                                                                     | Coordinated live campaign work and durable in-flight recovery                                          |
| M07 owned content       | Draft/preview, approval, publication and variants: [publishing package](../packages/publishing/src)                                                                           | W03 live publication/compensation and attributable result                                              |
| M08 stores/releases     | Official read/write, exact approval and release lifecycle adapters: [milestone detail](autonomous-mobile-app-company-milestone-plan.md#m08--aso-stores-and-release-promotion) | Live store certification and operator sign-off; implemented does not mean enabled                      |
| M09 lifecycle           | Consent, journey delivery and holdout measurement: [lifecycle store](../packages/db/src/lifecycle-store.ts)                                                                   | Credentialed delivery, suppression and outcome proof                                                   |
| M10 learning            | Provider statistics, decisions, attribution and learning promotion: [learning promotion](../packages/db/src/learning-promotion-store.ts)                                      | A measured real intervention feeding the next decision                                                 |
| M11 social              | Official canary, listening and bounded recovery: [dispatch recorder](../packages/agent-runtime/src/mastodon-dispatch.ts)                                                      | W05 safe gap resolution and provider canary proof                                                      |
| M12 paid                | Read reconciliation, local drafts and provider preview: [draft store](../packages/db/src/paid-media-draft-store.ts)                                                           | W06 activation, spend reconciliation and automatic stop                                                |
| M13 autonomy/allocation | Limited capability profiles, reliability and [planning preview](slice-m13-s03a-portfolio-budget-planning.md)                                                                  | Expected-value/evidence-backed allocator, durable proposals, ledger admission and earned live autonomy |
| M14 product             | Goals, roadmap, PostHog aggregates and GrowthBook actions: [goal service](../packages/server/src/product-goal-commitment-service.ts)                                          | Credentialed product experiments and attributable product change                                       |
| M15 engineering         | Repository/CI evidence, sandbox patch artifacts, independent gates and release state                                                                                          | W08 governed real patch-to-release loop, not only artifact creation                                    |
| M16 company             | Scoped Chatwoot/support evidence and human-assist workflow                                                                                                                    | W07 finance; incidents and governed self-improvement; never self-rewritten authority                   |

## Release-gate evidence

G1–G6 remain the authority progression in the [milestone plan](autonomous-mobile-app-company-milestone-plan.md#milestone-release-gates).
Their prerequisites are cumulative. The [G2 verifier](../scripts/g2-production-proof.mjs)
checks named application-scoped references; a healthy container or test count
is not a substitute. No verified report supplied here closes G2, and later
gates must not be inferred from later-numbered slices existing in the codebase.
Gate requirements are operational prerequisites, not a claim that all current
write entry points automatically consult a gate certificate.

## Report after each slice

Report: accepted commit and validation; the W-ID whose exit changed (or “no
delivery target closed”); live gate status and exact blocker; current claim level.
Use `implemented → tested → real-service tested → end-to-end exercised → production proven`.
Do not count queued jobs, agent turns, new fields, fixture volume or test totals
as additional business outcomes. Reconcile source/roadmap after merges and
invalidate live evidence when deployment, provider bindings or relevant policy changes.
