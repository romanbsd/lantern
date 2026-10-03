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

Configuration and recompute writes use Lantern's audited operator commands;
critical-alert kills use the worker safety projector. Recording a human
recommendation decision remains outside this view. Dispatch-time autonomy
enforcement, rolling spend ceilings, and automatic promotion are not part of
this slice. Do not treat a favorable scorecard as permission to skip existing
approvals, budgets, or kill switches.
