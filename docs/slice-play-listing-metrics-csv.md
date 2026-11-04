# Current Play listing metrics from official CSV exports

Task 311 adds a usable, application-scoped import path for current Google Play
listing-intent metrics. The existing Mycologist acquisition experiment remains
unchanged. This is a local data-import feature, not an autonomous browser service.

## Source decision and verified boundary

Checked November 4, 2026:

- [Google's listing report guide](https://support.google.com/googleplay/android-developer/answer/9859173?hl=en)
  distinguishes intent clicks from completed acquisitions. Its Cloud Storage
  statements conflict, so they do not establish a new automated export schema.
- [Monthly export reference](https://support.google.com/googleplay/android-developer/answer/6135870?hl=en)
  describes acquisition-based `store_performance` files. The live Mycologist
  country export, generation `1793769704344234`, has those headers and ends
  October 28. There are no experiment-period rows in that object.
- The [public Reporting API](https://developers.google.com/play/developer/reporting/reference/rest)
  exposes vitals/error resources, not the listing-click report inspected here.
- Signed-in Console Statistics supplies **Export time series (CSV)**. Three
  actual exports verify the formats below, including observations on October
  30, October 31 and November 1. Raw samples stay in ignored local artifacts;
  committed fixtures preserve shape with synthetic values and no release notes.
- [Statistics documentation](https://support.google.com/googleplay/android-developer/answer/139628?hl=en)
  specifies Pacific time for installation statistics. Preserve that reporting
  timezone and its daylight-saving boundaries, never reinterpret a source day
  as an already-qualified UTC experiment day.

Use the existing `csv-parse` dependency and Node 26's native Temporal support,
verified locally and in the deployed server. TypeScript 6 supplies
`ESNext.Temporal`; prefer a file-local lib reference over a global config change.
No dependency, schema migration, service credential or new external API is needed.

## Metric and format contract

Accept bounded UTF-8 English Console time-series CSVs, maximum 128 KiB and 366
distinct daily rows. Require `Date`, one or more recognized **All countries /
regions** columns, and optionally `Notes` plus recognized country breakdown
columns. Persist only overall columns: never sum overall and country buckets.

Verified column labels and distinct canonical metrics:

| Overall column prefix                               | Metric                                     | Unit  |
| --------------------------------------------------- | ------------------------------------------ | ----- |
| `Visitors (installs) (Per interval, Daily):`        | `store_listing_install_intent_visitors`    | count |
| `Unique user install clicks (Per interval, Daily):` | `store_listing_unique_user_install_clicks` | count |
| `Install click-through rate (Daily):`               | `store_listing_install_click_through_rate` | ratio |

Counts are exact unsigned decimal integers, not floating point. CTR cells use
percent syntax, normalized exactly to a ratio in [0,1]. Explicit zero is a real
observation; blank/dash cells and absent dates remain missing. Accept the verified
English date format and strict ISO dates; reject invalid/future/not-closed days,
duplicate headers/dates, missing overall columns, unsupported granularity,
unknown metric columns, mixed legacy metrics, signed/fractional counts and
out-of-range ratios. Do not execute formulas, render notes as HTML, or send CSV
content to models. Preserve the immutable original CSV as an internal artifact.

Use a new provider/stream namespace, profile revision, and dimensions recording
`America/Los_Angeles`, all-country population, and operator-attested CSV origin.
No alias to acquisition, legacy visitors or conversion metrics is permitted.
Day windows use local midnight through the next local midnight: November 1,
2026 spans 25 hours, not 24. Do not derive unique period users by summing daily
unique-user counts or claim causal improvement from the imported observations.

## Application service and persistence

One `PlayListingMetricsService` owns preview/import, exposed through existing
signed operator commands. Reuse current application/tenant authorization; no new
public upload endpoint, arbitrary URL fetching or filesystem paths are accepted.
Load the current application's company and Google Play package from its product
configuration. Reject missing scope, another application's package, inactive
applications and stale configuration/preview digests before persistence.

The CSV contains **no package identity or filter metadata**. Preview must say
this plainly and show the configured application/package, date range, timezone,
metric definitions, counts and limitations. Import requires explicit confirmation
that this is the selected app's unfiltered report. Record this as an operator
attestation, not independently verified provider identity. Do not guess a package
from the filename or fabricate a cryptographic source guarantee.

Bind import to a stable client-generated request ID and preview digest covering
the complete CSV/scope/profile. Derive an application-scoped artifact identity
from the logical request. Replaying that request returns the committed receipt;
reusing it with changed content/scope is a conflict. Concurrent same-request
imports must not duplicate observations or audit. Reconcile a known rolled-back
race by reading the exact committed artifact; never swallow unrelated failures
or retry an ambiguous mutation. Different imports are additive snapshots of the
same stable metric series; the existing chart read model chooses latest evidence
per period instead of summing revisions.

Reuse `PostgresMeasurementStore.ingest` for atomic artifact/series/observations/
cursor persistence and its transaction callback for durable audit. No new tables
or parallel truth store. Retain canonical immutable provenance, actor, raw digest,
profile and attestation. Audit/log IDs, metrics and counts, never raw CSV, notes or
secrets. Missing source identity/attribution stays explicitly uncertain.

## Operator flow (Operate mode)

Extend the existing Measurement page using incumbent Card/form/button styles:
choose file → preview → scope confirmation → import receipt. Keep the primary
action and errors obvious, inputs disabled while submitting, and logical request
identity stable across ambiguous retries. Replacing the file or changing the
preview clears confirmation and starts a new logical operation. Show the latest
committed import after refresh through existing collection metadata/read model,
and expose the separate canonical series. No design-system replacement.

Explain that this is an operator-supplied report, not scheduled API collection,
and that it does not complete the acquisition experiment. The agent can perform
the initial authorized Console download/import using the normal staff UI.

## Frozen ownership and evidence

Owned production seams: new contracts/adapter/service/component; contracts and
adapters barrels; operator command union/dispatcher and server composition;
Measurement component and its existing dashboard read model. Inspect the signed
command/body-size/auth paths before dispatch; add a necessary scoped guard only
after recording the exact path, never broaden global write or auth policy.

Tests cover exact CSV fixtures, zero versus missing, unsupported/mixed headers,
numeric/date attacks (including leading `+`), DST, missing attestation, stale
configuration/digest, foreign-application refusal, replay/changed-request conflict,
concurrent import, audit-failure rollback, retained retry identity and accessible
preview/confirmation UI. Real PostgreSQL assertions inspect canonical state and
prove new click metrics do not advance the legacy experiment/readout.

Build workspace exports, run focused checks **and workspace-wide ESLint after
artifacts exist**, then commit and obtain independent current-range Luna review.
Run one stable canonical build/serial-PostgreSQL/quality acceptance before release.
Exercise the deployed normal staff UI and verify stored observations/receipt and
unchanged legacy readout. Keep provider-read findings separate from software proof.
