# Reporting gaps in the live growth mission

Task 309 follows a live Mycologist incident: the approved listing publication is
verified, but the observation window has zero covered days. The mission still
reports ordinary observation because its worker discards reporting coverage and
the dashboard collapses every non-safety request during observation.

## Verified source boundary

On November 3, direct authorized read-only GCS metadata matched the retained
October export generation, last updated October 30. Its original CSV ends on
October 24; no November country export exists. The current collector request ends
October 31 with a three-day reporting lag. This rules out a stale local artifact
and an old fixed request window. On November 3, signed-in Play Console showed
the exact Legacy Store listing conversion-rate metric unavailable for November
1–2. The broader October 7–November 2 acquisition/conversion table's latest day
was October 26, while the GCS country export ends October 24. This confirms the
visible source boundary; it does not establish why data stops or permit metric
substitution. GA4 separately contains nine new Android users and thirteen
sessions for October 30–November 2; those metrics cannot substitute for the
precommitted Play conversion metric or establish causal lift.

## Required fix

Carry the existing canonical `StoreConversionReportingCoverage` from the readout
store into deterministic mission tracking. Generate a current, typed reporting
request, distinct from preparation diagnostics, when an active readout needs
reporting data. Give the missing day, latest available source day and last check
when known. Describe unavailable provider data as waiting for reporting; describe
available raw data missing canonical observations as system attention. Unknown
coverage stays explicitly unverified. Publication/safety failures keep precedence.

Reuse the existing request/status transport and add one reporting-specific key
if needed. Do not turn an expected wait into an agent execution failure. Clear
the reporting request automatically when coverage recovers on a subsequent tick;
do not create duplicate requests, exceed the ten-request bound or start another
research/model loop to compensate for absent metrics. Keep collector cadence,
budgets and approvals in their existing authoritative services.

Render current reporting requests in the primary mission view while observation
is active. Keep obsolete research/preparation requests in their existing collapsed
diagnostics. Headings, owner and next action must agree with the visible request
set; filtering a request list must not retain an unrelated historical attention
kind. The primary status must distinguish waiting for data from measured progress.

## Refusals and tests

Never manufacture zero observations, move the observation window, change minimum
sample, redefine success or replace Play conversion with GA4 activity. Do not
re-publish or replay a failed/ambiguous action. Preserve explicit application scope.

Test unavailable source with no covered days, raw/canonical processing mismatch,
unknown/missing coverage, normal covered progress, recovery on the next tick,
mixed current/obsolete requests and real safety/failure precedence. Exercise the
production registration mapping so a fake handler-only field cannot conceal a
dropped coverage property. Include existing growth-mission and attention UI suites,
not only new tests. Run affected builds/lints and focused checks before one
independent committed-range review and the required canonical release gates.

Deploy the reviewed worker, API and CMS together, then verify an automatically
scheduled mission receipt and the deployed read model. Do not claim the upstream
measurement gap is fixed until actual experiment-period source data is available
and admitted.
