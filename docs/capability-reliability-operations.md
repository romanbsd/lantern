# Operate capability reliability

Open an application in Payload and choose **Reliability**. The view lists up to
50 active `(capability, action type)` reliability configurations for that
application, their latest scorecard for the active configuration, and any
recorded capability kill. If more configurations exist, the page marks its
list incomplete. It does not show another application's data.

## Read a scorecard

Check the scorecard window end before using its recommendation. Each dimension
shows `measured`, `insufficient_data`, or `not_applicable`; a measured dimension
also shows whether it passed. An empty scorecard slot means no result was
computed for the active configuration. Neither an empty slot nor an
`insufficient_data` dimension means zero failures or a healthy capability.

`promote`, `hold`, and `downgrade` are recommendations, not grants of authority.
The overview cannot create policies, approve actions, re-enable kills, or
dispatch external actions. A capability kill is displayed separately from a
scorecard recommendation; an absent kill record does not prove that global or
application controls allow execution.

Evidence sufficiency is measurable for Chatwoot human-assist actions, Apple
and Google Play listing publications, Mastodon publications, Google Play draft
release submissions, and Google Play open-testing promotions. Listing and
social actions use evidence IDs pinned in their proposal or package revision;
release actions use the artifact attestation and test-result evidence IDs pinned
in the exact artifact verification. This measures whether the release's
verification evidence resolves, not whether its market hypothesis is sound.
Only evidence in the same application and observed before the scorecard cutoff
counts as resolved. An empty, foreign, future, or missing link does not pass
coverage. Cost predictability remains unmeasured; treat it as incomplete, not
healthy.

## Record a human decision

For a computed scorecard, the page shows the latest recorded human decision,
if any. Select **Accept recommendation** or **Decline recommendation**, enter
an audit reason, review the exact scorecard and effect, then confirm. Decisions
are append-only: recording another decision does not erase the earlier one.
Accepting `promote` or `hold` records judgment but never raises autonomy or
approves an external action.

For an accepted `downgrade`, the separate **Also kill this capability** checkbox
is available and starts unchecked. Confirming with it checked applies the
capability kill through the autonomy safety service; resolving an incident or
recording another decision does not automatically re-enable it. A failed or
unconfirmed command may have recorded the decision before the kill completed.
Use **Retry identical decision** to converge on the same request ID, or inspect
the refreshed decision and kill state before dismissing the retry. A definite
validation refusal has no retry prompt.

A committed capability kill prevents new claims for that application's
capability. Previously approved actions remain approved and can be claimed
after a human re-enables it; no approval is manufactured or erased. The
separate shutdown-safe lifecycle pause capability remains claimable so an
already running provider journey can be stopped. A kill does not retract an
action already claimed or undo an external effect, so operators must still
inspect in-flight actions and reconcile uncertain outcomes.

## Configure and recompute

The **Operator controls** card can create a configuration for a new exact
`(capability, action type)` tuple or revise an existing one. For a revision,
select the existing configuration first; this fills its versioned JSON and
binds the save to the active revision. Edit thresholds, enter an audit reason,
and review the current and proposed configuration before confirming. A
concurrent change is refused rather than overwritten. The JSON
is validated against the strict reliability configuration contract. The starter
numbers are an editable example, not a portfolio policy; choose thresholds
appropriate to the application and action before saving.

**Recompute** evaluates the current active configuration at the click's UTC
cutoff. If the command result is uncertain, **Retry identical operation**
resends the same configuration request ID or recompute cutoff. If you dismiss
an uncertain retry, first inspect the refreshed authoritative state; the
original command may already have completed. A successful
recompute adds an immutable scorecard and refreshes the overview, but never
authorizes execution or removes a kill. An incomplete overview lists only its
first 50 tuples, so use the API for a tuple not shown here.

## What remains outside this view

Configuration, recompute, and decision writes use Lantern's audited operator
commands; critical-alert kills use the worker safety projector. Dispatch-time autonomy
policy enforcement beyond the capability-kill and
[platform emergency-stop](platform-emergency-stop-operations.md) claim guards,
rolling spend ceilings, and automatic promotion are not part of this
slice. Do not treat a favorable scorecard as permission to skip existing
approvals, budgets, or kill switches.
