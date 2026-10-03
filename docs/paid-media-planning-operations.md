# Paid-media planning operations

Lantern can now bind an application to an ad account, collect read-only daily
reports, and preview or save a local spend-limited draft. This does **not**
create ads, reserve money, activate delivery, or change a provider account.
Open **Applications → your application → Paid media** for an operator view of
bindings, each account's latest provider report, reconciliation findings, and
current local draft revisions. Missing reports are unknown, not zero. Use the
authenticated dashboard to create bindings and queue read-only collection.
The dashboard can preview, create, revise, and withdraw local drafts. It cannot
activate delivery or reserve spend.

## Prepare the worker and preview server

Install the reviewed adport CLI version `0.6.1` on the worker and, to use
provider shell previews, on the HTTP server at one of
`/opt/lantern/adport/node_modules/.bin/adport`, `/usr/local/bin/adport`, or
`/usr/bin/adport`. Both processes reject any other executable path and adapter
version. Set `LANTERN_ADPORT_EXECUTABLE` to that absolute path and optionally
`LANTERN_ADPORT_TIMEOUT_MS` (default `30000`). The current Docker worker image
does not bundle adport; collection in Docker requires a separate image/install
step. Without the CLI, bindings and local drafts remain available but a
collection run or provider preview fails closed.

Give the worker and preview server an application-specific credential secret through their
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

In **Paid media → Local drafts**, expand **Build from application records**.
Choose the bound account, Lantern campaign, approved creative, primary metric,
conversion event, and allowed destination host. Enter aggregate targeting,
local start/end times, exact daily and maximum spend in currency units,
tracking slugs, and a falsifiable assumption. **Fill editable draft spec**
generates JSON but does not preview, save, or contact adport. The browser
converts the entered local times to UTC; check the resulting JSON before
continuing. The catalog is limited to the first 200 campaigns, creatives, and
metrics per application; if truncated, use the JSON editor for records not shown.
The service still revalidates every reference at preview and save.

Alternatively, paste a complete JSON spec matching the
[draft contract](../packages/contracts/src/paid-media-drafts.ts). Select
**Create a new local draft**, or select an existing draft to revise it while
keeping its binding and campaign. Choose **Preview locally** first. The result
shows deterministic eligibility reasons and worst-case spend; **Save eligible
draft** is enabled only for that unchanged, eligible JSON. Saving rechecks
current authority, reconciliation, and budget independently of the preview.
Use **Withdraw selected local draft** with a reason to close a revision chain
without deleting its history. If the network fails after a save or withdrawal,
retry in the same page; it retains the operation's request ID. Refreshing the
page before resolving an uncertain result may lose that retry key, so inspect
the draft list/history first.

The JSON editor is an advanced operator surface, not an audience importer:
targeting contains aggregate countries, languages, platforms, ages, and
estimated sizes only. It rejects recipient identifiers and customer lists.
Use a campaign UUID, approved creative asset UUID and content SHA-256,
configured conversion event and metric-series UUID, and the selected binding
UUID. Money fields are canonical integer-micros **strings** (for example,
`"1000000"` is one currency unit); `spendSemanticsRevision` must match the
binding's provider. The [M12-S02a contract](parallel-slice-m12-s02a-paid-media-draft-simulation.md)
explains the conservative worst-case formula and rejection reasons.

For automation, the application API remains available:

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

## Interpret the provider handoff assessment

The local preview also reports `providerDraftReadiness`. This is a deterministic
comparison with the pinned adport `0.6.1` campaign-create tools, not a provider
call or a second approval. `completeDraftRepresentable` is currently always
`false`: none of those single create tools can atomically carry Lantern's
approved creative, audience, destination, tracking, conversion, dates, and
bidding contract. Do not manually apply a campaign-shell preview as though it
were the complete draft.

| Provider  | Paused shell tool           | Safe shell fields                                        | Additional restriction                                                                                                             |
| --------- | --------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Google    | `google_create_campaign`    | account, name, daily budget, Search channel              | Web-conversion/web-platform drafts only; budget must fit a safe integer number of micros.                                          |
| Apple     | `apple_create_campaign`     | account, name, app ID, countries, daily budget, currency | App-install/iOS drafts only; configured numeric App Store ID and whole-currency-unit budget required.                              |
| Microsoft | `microsoft_create_campaign` | None emitted yet                                         | The tool expects a Bing timezone name; Lantern has only an IANA reporting timezone, so no unverified timezone default is accepted. |

The local preview lists mapped and missing fields. A shell mapping is
informational and always paused; local preview never invokes adport.
Missing or unrepresentable shell fields yield no shell at all. The full local
draft can still be saved when its independent readiness and spend simulation
are eligible. Remote creation requires a later exact provider preview/diff,
explicit approval, `ExternalAction`, additive remote ID binding, and ambiguous
result reconciliation. The pinned tool descriptions are in the
[adport repository](https://github.com/ynnickw/adport); the adapter keeps its
own exact version pin.

### Validate a saved shell with the provider

In **Applications → your application → Paid media → Local drafts**, select a
saved current draft and choose **Preview saved shell with adport**. This uses
the saved revision even if the JSON editor contains unsaved changes. The
dashboard labels provider-server validation separately from a client-side
preview and keeps the missing full-draft fields visible. There is no apply
button.

For scripted use, an authenticated operator can `POST
/api/applications/{applicationId}/paid-media/drafts/{draftId}/provider-preview`
with `{ "expectedRevisionId": "<current revision UUID>" }`. Use the revision
ID from `GET /{draftId}` or the current draft summary. The server rechecks the
saved revision, application, binding, creative, measurement, reconciliation,
budget quote, pinned connection, and exact account identity before invoking
adport's **first validation step only**. Revised, withdrawn, locally rejected,
or under-scoped drafts are refused before provider contact. The response
includes the paused-shell diff, `serverValidated`, unmapped fields, and a
digest; it never includes adport's apply token. Google validates through its
provider's validate-only request. Other providers may return a client-side
preview (`serverValidated: false`); do not treat that as remote acceptance.
The disposable adport home and pending operation are removed after the call.

Each successful preview response includes `evidenceId`. Lantern records the
sanitized validation result as immutable, application-scoped evidence before
returning success. The response also includes `draftStateAtResponse` with
`currentRevisionId`, `withdrawn`, and `revisionStillCurrent`. A concurrent
revision or withdrawal during adport validation does not discard the observed
response, but `revisionStillCurrent: false` makes it historical only. Payload
hides that result from the current-preview panel and asks the operator to
refresh. This state is a response-time snapshot, not a lock on future changes.
To inspect the latest 20 observations for that draft, use
`GET /api/applications/{applicationId}/paid-media/drafts/{draftId}/provider-previews`.
In Payload, select a current local draft or **Inspect withdrawn** campaign and
choose **Load saved preview history**. A withdrawn draft is read-only: local
preview, save, provider validation, and withdrawal controls are unavailable.
This reads the same application-scoped evidence through Lantern's authenticated
command relay, labels provider-server versus client-side validation, and marks
previews of superseded revisions as historical only. An empty list means
validation is unknown, not successful. Even a preview of the current saved
revision is a past observation, not a current readiness verdict or approval.
The history response includes `currentRevisionId` and `withdrawn` from a fresh
Lantern draft read alongside `evidence`. Payload warns if its open page shows
an older revision; refresh before another provider preview.
Each record preserves the exact `revisionId`, local simulation and campaign
shell digests, provider validation status, timestamp, and preview digest. An
older observation remains historical evidence, not approval for a newer draft
revision. The endpoint returns 404 for a draft outside the application. If
evidence persistence fails, the preview request fails instead of reporting an
unrecorded success; a retry may contact the provider again for validation.

This is not an approval or a complete remote draft: there is no API or UI path
to apply the shell, no spend reservation, and no delivery. Preview failures
return `409` for a revised or withdrawn draft, `422` for local or connection
refusal, or `502` with a bounded adport
error kind for upstream failure. No credential or provider error text is
returned. The Payload relay allows up to 125 seconds for this command while
ordinary commands retain their 10-second timeout; ensure the front proxy
allows the same duration if configured to time out sooner.

## Failure boundaries and next work

Binding mismatches return `422`; conflicting bindings or stale draft revisions
return `409`; missing application-scoped records return `404`. The worker
records collection failure and does not advance the cursor on provider or
reconciliation ambiguity. Local draft commands are available in the dashboard.
Next are approval-gated complete remote draft creation (once the missing
creative/targeting/tracking fields can be mapped safely), then activation with
spend reservation.
