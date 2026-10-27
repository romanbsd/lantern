# Automatic mission follow-through

Publishing, experiment launch, releases, messaging and ads remain separate,
approval-gated actions. A prepared experiment is a draft, not a live test or
evidence of improvement.

## Supply missing inputs

Open an application's Operate page. The mission lists each missing input with
its reason and a link to Setup, Measurement, the listing proposal or the run.
The portfolio attention list also surfaces outstanding mission requests.

In Setup, save the numeric GA4 property ID and one verified product claim per
line. Saving claims confirms those facts for future proposals; do not copy
unverified model suggestions. A property ID alone does not grant access: the
configured service account also needs that property's Viewer permission.

Each mission check re-evaluates prerequisites, including while waiting for the
next research cycle. Existing enabled, application-scoped connections can collect
the exact Google Play listing, GA4 activity and Play acquisition exports. Missing
or ambiguous connections produce a question instead of an arbitrary selection.
An in-flight or completed collection is not blindly replayed. Failed child runs
require inspection rather than automatic provider retries.

## Review the saved work

After research and the ASO draft complete, the mission can save a listing
proposal using confirmed wording verbatim for the default-locale short
description. All other listing fields are preserved. The combined wording must
fit Google's 80-character limit and differ from the current listing. The base
snapshot must be fresh and contain the exact current short description.

A draft experiment additionally requires a canonical research hypothesis and a
fresh, unambiguous, unsegmented Play listing conversion observation. GA4 activity
is not a substitute for Play conversion. Without that baseline, the listing
proposal remains available and the mission asks for measurement coverage.

The initial experiment is explicitly exploratory pre/post measurement, not a
randomized causal claim: 28 days, at least 100 visitors, and a proposed 10%
relative conversion improvement (one percentage point when the baseline is zero).
These are proposed assumptions for review, not a power calculation or guaranteed
result. Concurrent changes and insufficient traffic make the result inconclusive.
An existing experiment's criteria are never silently retargeted or restarted.

The Operate page links the saved proposal and experiment. Review the exact diff
and assumptions before using the separate approval/publication workflow. No
publication or experiment launch occurs during preparation.

## Import an existing local Google credential

`scripts/pilot-google-credential.mjs` copies an explicitly selected service-account
file reference into a private pilot environment file without printing its value.
Run it without `--apply` first. Pass `--source-env`, `--source-ref`, `--env-file`
and `--target-ref`; append `--apply` only after the preview reports readiness.
The target must be an existing owner-private regular `.env.*` file. Keep it
Git-ignored. Only Lantern's GA4, Play and Play-export credential references are
accepted; conflicting credentials, unsafe encoding and concurrent edits are
refused. Recreate the relevant runtime containers to load changed environment
values. Importing a credential does not enable a connection or authorize calls.

## Evidence and debugging

The production seams are `growth-mission.ts` (orchestration),
`growth-mission-readiness.ts` (deterministic prerequisite planning) and
`growth-mission-experiment.ts` (canonical draft preparation). The run output
persists requests and saved artifact IDs; canonical stores own proposals and
experiments. Runtime events `growth_mission.listing_proposal_ready` and
`growth_mission.experiment_prepared` expose preparation without provider bodies
or secrets. Inspect those records and the linked collection run when a request
does not clear; a healthy container alone does not prove measurement coverage.
