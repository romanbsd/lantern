# Inspect capability reliability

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

## What remains outside this view

Configuration and scorecard writes use Lantern's audited operator commands and
worker safety projector. The Payload page is read-only. Dispatch-time autonomy
enforcement, rolling spend ceilings, and automatic promotion are not part of
this slice. Do not treat a favorable scorecard as permission to skip existing
approvals, budgets, or kill switches.
