# Approval-only pilot workflow

The default application Overview should answer: what Lantern recommends, why,
what evidence supports it, what approval permits, and what runs next. Manual
listing, measurement, and diagnostic tools remain available as advanced views.

## One reviewed stage

For the first Google Play listing stage, show the exact saved before/after copy,
research/hypothesis rationale and scoped source evidence, and the predeclared
observational measurement plan. One **Approve listing stage** command binds that
exact plan, proposes the exact publication, and approves its existing external
action. The external-action worker publishes; the mission collects and evaluates
outcomes through its existing readout path. No extra manual launch is claimed.

`ApplicationConfiguration.growthMission.requireStageApproval` defaults to `true`.
When false, the mission may invoke the same stage application service using a
service actor, only after its research and draft have completed. This is not an
override for publishing controls, platform stops, budgets, connection scopes,
content validation, stale evidence, or uncertain external outcomes. The coding
agent must not approve or publish live pilot work while implementing this feature.

## Authority and retries

The command carries a server-derived stage digest, never trusted proposal bodies.
Reload scoped canonical proposal, experiment, plan and evidence before mutation.
Refuse changed targets/plans/policy, missing or stale evidence, ambiguous matching
drafts, foreign records and unavailable publishing permission. Use stable receipt
identities for binding and publication; reconcile completed internal preparation
on retries. Never replay an executing, failed or ambiguous provider action.
Persist service versus human attribution honestly. Approval must not imply causal
lift: measure exported populations only and preserve inconclusive outcomes.

## Implementation boundary and verification

Contracts/config and scoped read model live in contracts/db; one stage service in
agent-runtime is called by the operator relay and mission. Existing Google Play
proposal logic is shared, not copied into the worker. CMS renders an evidence-first
stage review and retains advanced tools. Fix the mission proposal receipt identity
when unchanged listing revisions acquire new evidence, without redefining an
existing experiment. Test approval modes, exact-stage drift, scope refusal, pause/
kill/publish gates, stable retries and partial progress, failed provider outcomes,
source hydration, and the actual command/UI path. Independent committed-range
review and release validation precede deployment. Live publishing stays disabled
until an operator separately authorizes it through the reviewed UI and controls.
