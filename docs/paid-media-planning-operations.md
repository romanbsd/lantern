# Paid-media planning operations

Lantern can now bind an application to an ad account, collect read-only daily
reports, and preview or save a local spend-limited draft. This does **not**
create ads, reserve money, activate delivery, or change a provider account.
Open **Applications → your application → Paid media** for a read-only view of
bindings, each account's latest provider report, reconciliation findings, and
current local draft revisions. Missing reports are unknown, not zero. Use the
authenticated dashboard to create bindings and queue read-only collection.
Draft changes still require the application API; the dashboard cannot activate
delivery or reserve spend.

## Prepare the worker

Install the reviewed adport CLI version `0.6.1` at one of
`/opt/lantern/adport/node_modules/.bin/adport`, `/usr/local/bin/adport`, or
`/usr/bin/adport`. The worker rejects any other executable path and adapter
version. Set `LANTERN_ADPORT_EXECUTABLE` to that absolute path and optionally
`LANTERN_ADPORT_TIMEOUT_MS` (default `30000`). The current Docker worker image
does not bundle adport; collection in Docker requires a separate image/install
step. Without the CLI, bindings and local drafts remain available but a
collection run fails closed.

Give the worker an application-specific credential secret through its
environment or the corresponding `_FILE` variable. The connection stores only
the secret's environment-variable name. The secret's JSON shape is defined by
the selected adport provider; do not put it in the API request or audit log.

## Bind and collect an account

For interactive use, open **Setup → Connections**, choose `adport`, and enter
the exact `adport://<provider>/accounts/<account-id>` identity and a secret
environment reference. Then open **Paid media**, choose that connection, enter
the reporting fields, allowed campaign IDs, and monthly warning ceiling in
currency units, and create the binding. Queue read-only reconciliation from the
same page with a 1–14-day lookback. Refresh later to inspect the latest report
and findings; a queued run is not a successful collection. The dashboard
retains a request UUID for ambiguous retries, and the server derives the
worker's account identity, currency, and timezone from the saved binding.

For scripted use, the application API remains available:

All requests require a logged-in operator session and a trusted `Origin` for
writes. The base path is
`/api/applications/{applicationId}/paid-media`. Create an application-scoped
integration connection first using
`POST /api/applications/{applicationId}/integration-connections` with:

```json
{
  "scope": "application",
  "provider": "adport",
  "displayName": "Google Ads read-only",
  "capabilities": ["measurement.collect.paid_media"],
  "secretRef": "MYCOLOGIST_ADPORT_CREDENTIAL",
  "grantedScopes": ["paid_media:read"],
  "accountIdentity": "adport://google/accounts/1234567890",
  "manifestRevision": "adport@0.6.1+lantern.1"
}
```

Then `POST /bindings` with the returned `connection.id`, the same provider
and account, reporting currency/timezone, attribution description, an explicit
allowed campaign-ID list, and a positive monthly ceiling in currency micros:

```json
{
  "connectionId": "<connection.id>",
  "upstreamProvider": "google",
  "providerAccountId": "1234567890",
  "currency": "USD",
  "reportingTimezone": "America/New_York",
  "attributionModel": "data_driven",
  "attributionWindow": "30d_click_1d_view",
  "allowedCampaignIds": ["123456789"],
  "monthlySpendCeilingMicros": 100000000,
  "ceilingWarningPercent": 80,
  "enabled": true
}
```

Inspect `GET /bindings` and choose the returned `binding.id`. Queue the
read-only worker via `POST /api/applications/{applicationId}/runs` with role
`paid-media-reconciler`, capability `measurement.collect.paid_media`, recipient
`worker`, a new UUID as `idempotencyKey`, and input:

```json
{
  "provider": "adport",
  "bindingId": "<binding.id>",
  "expectedAccountIdentity": "adport://google/accounts/1234567890",
  "expectedCurrency": "USD",
  "expectedReportingTimezone": "America/New_York",
  "lookbackDays": 3,
  "includePartialDay": true,
  "rowLimit": 500,
  "freshnessHours": 36
}
```

Keep the same idempotency key if retrying an ambiguous enqueue. Read the run
at `GET /api/applications/{applicationId}/runs/{runId}`. Review
`GET /bindings/{bindingId}/reports?from=YYYY-MM-DD&to=YYYY-MM-DD` and
`GET /findings?bindingId={bindingId}` before using any report. Provider
conversions/revenue are provider claims, not causal outcomes; incomplete,
unbound, stale, or mismatched reports must not be treated as healthy zero.

## Preview and save a local draft

The draft endpoint is
`/api/applications/{applicationId}/paid-media/drafts`:

| Operation                   | Request                                          | Result                                      |
| --------------------------- | ------------------------------------------------ | ------------------------------------------- |
| `GET /?limit=50`            | None                                             | Latest local draft summaries, up to 100     |
| `POST /preview`             | `{ "spec": ... }`                                | Simulation and readiness reasons; no write  |
| `POST /`                    | `{ "requestId": UUID, "spec": ... }`             | Persisted local revision; idempotent replay |
| `POST /{draftId}/revisions` | `requestId`, `expectedCurrentRevision`, `spec`   | New local revision                          |
| `POST /{draftId}/withdraw`  | `requestId`, `expectedCurrentRevision`, `reason` | Additive withdrawal                         |
| `GET /{draftId}`            | None                                             | Current draft                               |
| `GET /{draftId}/revisions`  | None                                             | Revision history                            |

The [draft contract](../packages/contracts/src/paid-media-drafts.ts) defines
the complete `spec`. Preview requires a bound account, active application and
campaign, approved creatives, a measurable conversion event and baseline,
recent complete spend reconciliation, and budget headroom. A rejected create
returns `422 PaidMediaDraftRejected` with reason codes and the simulation.
Resolve those reasons before saving; do not bypass them with a provider tool.
Even a saved draft is **local only** and cannot deliver ads.

## Failure boundaries and next work

Binding mismatches return `422`; conflicting bindings or stale draft revisions
return `409`; missing application-scoped records return `404`. The worker
records collection failure and does not advance the cursor on provider or
reconciliation ambiguity. The dashboard is for inspection only. Next are
operator actions through Lantern's existing command boundary, preview-only
remote drafting, and then approval-gated activation with spend reservation.
