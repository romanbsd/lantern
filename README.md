# Lantern

Lantern is a multi-application autonomous growth lab. It starts with Spore and Mycologist, while the control plane supports adding further applications as disabled drafts with their own configuration and monthly spending ceiling.

The customer portal is `/account`, separate from Payload's staff dashboard.
Public registration is closed by default. See [SaaS operations](docs/saas-operations.md)
for verified email, recovery, explicit activation/funding and the manual retention
boundary, and [the SaaS plan](docs/saas-mvp-plan.md) for scope. Billing and teams
are deferred; a local rehearsal is not public-production acceptance.

## Development progress

The shared local development board is managed with `kanban-md`:

```sh
kanban-md tui --dir /Users/roman/projects/lantern/kanban
```

Agents use that same directory from every worktree. See the
[task-board protocol](docs/local-task-board.md) for claims, handoffs, backups and
evidence-based closure. This is a local development tracker, not Lantern's runtime
control plane or a production-readiness certificate.

## Run locally with Docker

Requirements: Docker with Compose v2.

For the private real-app pilot on this Mac (USD 20 per app, execution paused
until approved), use the [local pilot runbook](docs/local-real-app-pilot.md).
The gateway binds only to loopback. Signed-in staff can monitor local service
health at `/operations`, alongside portfolio attention and fleet views.

For a staged first-use checklist, safe Mycologist pilot, and production
promotion criteria, follow the
[operational pilot launch plan](docs/operational-pilot-launch-plan.md).

```sh
./scripts/docker-local.sh
```

On the first run, the script creates `.env.compose` from `.env.compose.example`, builds the images, starts the databases and services, waits for health checks, and serves the operator shell at <http://localhost:8080/>. Unauthenticated visits go to Payload login at `/admin`. Payload asks you to create the first operator on an empty database.

The generated file has independent random DB/auth secrets and imports only an
explicitly approved existing `OPENAI_API_KEY` from the invoking environment.
Run `./scripts/docker-local.sh doctor` for offline configuration checks and
`./scripts/docker-local.sh check` for local service/schema/fleet checks. Review
the nominal example model prices before enabling any model actions. Routine work
defaults to `gpt-6-luna`; strategy and quality default to `gpt-6.1-sol`. Both are
overridable. Each Eve role host reads the key from its environment; the Lantern
HTTP server and worker never receive it. Passing health is not permission to run
or evidence of live-provider success.

The worker also owns durable application schedules. Configure polling, leases,
and bounded batch size with `LANTERN_SCHEDULER_POLL_MS`,
`LANTERN_SCHEDULER_LEASE_MS`, and `LANTERN_SCHEDULER_BATCH_SIZE`. Operators can
create schedules through `/api/applications/:applicationId/schedules` or the
Payload command boundary, then pause/resume or run them immediately from the
dashboard. Scheduled work always becomes an ordinary audited, budgeted Lantern
run; the HTTP process never invokes agent work inline.

Raw artifacts up to 512 KiB stay inline in PostgreSQL. To retain larger store
exports, screenshots, or media without changing the `RawArtifact` contract, set
`LANTERN_ARTIFACT_S3_URI=s3://bucket/prefix` in the worker environment. Garage
and hosted S3-compatible services are supported through optional endpoint,
region, and path-style settings. The default large-object ceiling is 64 MiB and
is configurable with `LANTERN_MAX_OBJECT_ARTIFACT_BYTES`. PostgreSQL remains
authoritative for scope, digest, sensitivity, and provenance; reads fail if the
object is missing or does not match its recorded size and SHA-256. Supply AWS
credentials through the standard variables or private `_FILE` counterparts.
Run `pnpm smoke:artifact-s3` as documented in
[`docs/artifact-s3-live-smoke.md`](docs/artifact-s3-live-smoke.md) before
enabling the large-object path.

Credentialed Google Play review, first-party feedback/support, and Chatwoot
support-theme sensor checks use `pnpm smoke:customer-voice`; see
[`docs/customer-voice-live-smoke.md`](docs/customer-voice-live-smoke.md). The
report intentionally omits feedback content and credentials. A successful
sensor smoke is real-service evidence for that adapter, not proof of the full
scheduled ingestion path.

Website-chat automatic acknowledgements are a separate, default-off capability.
To opt in, trusted application configuration must explicitly select an enabled
Chatwoot endpoint and daily ceiling, and its healthy application-scoped
connection must separately grant `support.chatwoot.acknowledge` with
`chatwoot.conversations.acknowledge` (in addition to the required webhook
read authority). For example:

```json
{
  "supportAutomation": {
    "enabled": true,
    "endpointIds": ["<approved-endpoint-uuid>"],
    "maxAcknowledgementsPerDay": 20
  }
}
```

Leave Chatwoot's native greeting, working-hours response, and email-continuity
features disabled for this inbox; Lantern refuses to acknowledge when those
features are enabled. The worker sends only the fixed acknowledgement, once per
conversation, after current policy checks and its auditable approval lifecycle.
This implementation is not live-provider or production validation; do not
enable it on a production inbox based on local tests alone.

The authenticated API exposes the read-side store lifecycle workspace at
`/api/applications/:applicationId/store-listings`. Snapshot records are
immutable and evidence-linked; proposals contain exact deterministic diffs and
become stale as soon as a newer provider revision is recorded. The Payload
dashboard renders both. These routes record normalized state only—they do not
write to Apple or Google storefronts, and no store mutation is enabled before
the G2 production-proofing gate. Its read-only database lineage verifier and
live-drill instructions are in
[`docs/g2-production-proofing.md`](docs/g2-production-proofing.md); having the
verifier does not mean the live gate has passed. On a native Linux deployment,
run `pnpm preflight:g2` before the live drill to check local systemd, readiness,
fleet endpoints, and loopback listeners; this is preparation, not G2 proof.
For a disposable single-host Ubuntu rehearsal (PostgreSQL, pgvector, systemd,
and all Lantern units on one host), run `bash scripts/vps-e2e.sh`; see the
[G2 drill guide](docs/g2-production-proofing.md) for its limits.
For a real native VPS, see the [Git-push deployment guide](docs/git-push-deployment.md).
For the global claim stop and recovery procedure, see
[platform emergency-stop operations](docs/platform-emergency-stop-operations.md).

Payload also provides an in-house product-feedback intake and triage workflow.
Submissions are application-scoped and deliberately accept no customer identity
fields. Lantern deterministically redacts direct identifiers and sensitive
health terms before storing immutable customer-voice evidence; mutable status,
priority, and redacted triage reasons are kept in a versioned audit trail.
Operators can apply the existing customer-voice redact/delete command using the
displayed evidence ID, which immediately replaces operational reads with a
content-free tombstone and invalidates linked derived memory.

Every runtime secret accepts either `NAME` or `NAME_FILE`, never both. File
references are intended for systemd credentials, Docker secrets, or another
mounted secret store and must point to a private regular file. Compose uses
distinct migration, API, worker, Payload, and dashboard database logins. Run
`./scripts/provision-database-roles.sh` with the migrator URL and the three
runtime password variables after migrations when deploying without Compose.

To enable authoritative web-performance collection, set the optional
worker-only `LANTERN_PAGESPEED_API_KEY`. Runs with capability
`evidence.collect.pagespeed` measure the application configuration's
`publicHost`, persist normalized evidence, and never expose the provider key to
the HTTP server or Payload. `LANTERN_PAGESPEED_TIMEOUT_MS` defaults to 30000.

GA4 collection uses an application-scoped `google-analytics-data` connection.
Set its account identity to the exact `properties/<numeric-id>` resource, grant
only `https://www.googleapis.com/auth/analytics.readonly`, and point `secretRef`
at an environment variable containing Google service-account JSON. The worker
also accepts the corresponding `_FILE` variable, which is preferred on a VPS.
The service account must have read access to that GA4 property. Payload can then
queue bounded traffic or conversion reports; each run records selected stream
IDs, conversion names, coverage, attribution confidence, and explicit consent
caveats. `LANTERN_GA4_TIMEOUT_MS` defaults to 30000. No GA4 credential is sent
to the server or Payload process.

Search Console collection uses an application-scoped
`google-search-console` connection. Its account identity, the product pack's
`analytics.searchConsoleSiteUrl`, and a configured application host must all
identify the same exact URL-prefix or `sc-domain:` property. Grant only
`https://www.googleapis.com/auth/webmasters.readonly` and point `secretRef` at
a worker-only service-account JSON environment variable (or its `_FILE`
counterpart). Payload can queue bounded landing-page or confidential query
reports. The worker verifies live property access before each query, reads only
finalized Pacific-date data with a delayed overlap, and records explicit
coverage/cardinality caveats. `LANTERN_SEARCH_CONSOLE_TIMEOUT_MS` defaults to 30000.

Apple store collection uses an application-scoped `apple-app-store-connect`
connection whose account identity is
`apps/<apple-app-id>/analyticsReportRequests/<request-id>`. The request must be
an existing ongoing Analytics Report Request created in App Store Connect;
Lantern does not create one. Point `secretRef` at worker-only JSON containing
`issuerId`, `keyId`, and the ES256 `privateKey`, and grant only
`appstoreconnect.analytics.read`. Payload can queue bounded downloads,
discovery, or purchases reports. The worker verifies the exact app/request
binding, checks segment size and MD5, retains the original gzip bytes, and
normalizes rows by column name. `LANTERN_APP_STORE_CONNECT_TIMEOUT_MS` defaults
to 30000. Live App Store Connect recording is deferred until Spore has an App
Store record, an API key with Analytics Reports access, and an ongoing Analytics
Report Request.

Google Play collection uses an application-scoped `google-play-console`
connection whose account identity is `applications/<android-package-name>` and
must exactly match the product pack's `stores.googlePlayPackage`. Point
`secretRef` at worker-only Google service-account JSON, grant
`https://www.googleapis.com/auth/playdeveloperreporting` and
`https://www.googleapis.com/auth/androidpublisher`, and enable the Play
Developer Reporting and Android Publisher APIs. Payload can queue bounded
Android-vitals quality or ratings-from-reviews collection. Review responses are
confidential raw evidence; only daily star-count buckets are normalized.
`LANTERN_GOOGLE_PLAY_TIMEOUT_MS` defaults to 30000.

Application reviews also use the separate
`evidence.collect.customer_voice` capability. Grant that capability and the
Android Publisher scope on the same application-scoped connection, then invoke
it as a normal run or durable schedule. Page and item limits bound collection;
author identity is discarded, while common PII/health terms and configured
product-sensitive terms are redacted before persistence. Corrections remain
immutable, but only the current active version is supplied to models. Missing
Google reviews are not treated as deletions because the API provides no
trustworthy tombstone. Raw review response bodies are deliberately not retained;
the evidence provenance keeps a response digest without preserving customer PII.

First-party feedback and support systems can use the same capability through a
`customer-voice-feed` connection. Set its application-scoped `accountIdentity`
to the exact HTTPS feed endpoint, grant only `customer_voice.feed.read`, set
`secretRef` to a worker-only bearer token environment variable (or its `_FILE`
form), and add the endpoint's exact hostname to
`LANTERN_CUSTOMER_VOICE_FEED_ALLOWED_HOSTS`. Redirects, wildcard hosts, IP
literals, localhost, embedded credentials, and endpoint aliases are rejected.
The collection input must select `feedback` or `support_summary` and cite a
credential-free HTTPS terms/policy URL.

The endpoint receives bounded `limit` and optional opaque `cursor` query
parameters and returns `application/vnd.lantern.customer-voice.v1+json`:

```json
{
  "schemaVersion": "1.0.0",
  "items": [
    {
      "externalId": "feedback-123",
      "occurredAt": "2026-09-05T09:00:00Z",
      "updatedAt": "2026-09-05T09:00:00Z",
      "deleted": false,
      "rating": 4,
      "locale": "en",
      "text": "Sanitized source text"
    }
  ],
  "nextCursor": null
}
```

The feed must provide stable identifiers, source timestamps for corrections,
and explicit tombstones for deletions; absence is never interpreted as
deletion. Lantern streams at most 512 KiB per page, accepts at most 100 items,
redacts before persistence, and retains only sanitized immutable evidence plus
a response digest. `LANTERN_CUSTOMER_VOICE_FEED_TIMEOUT_MS` defaults to 30000.

The application dashboard also accepts competitor source claims without an
integration credential. Each submission requires a clean public HTTPS URL
without query parameters or fragments, an observation timestamp, confidence,
and freshness period. Lantern queues `evidence.record.market_claim`, records
immutable evidence explicitly marked as an untrusted source claim, and links it
to an expiring lifecycle observation. It stores the submitted reference only;
this capability does not fetch or independently verify the source page.

Google Play monthly exports use a separate application-scoped
`google-play-cloud-storage` connection with identity
`buckets/<pubsite_prod_rev_bucket>/applications/<android-package-name>` and
only `https://www.googleapis.com/auth/devstorage.read_only`. Payload can queue
installs, store acquisition, ratings history, and earnings. The worker pins
downloads to an exact object generation, verifies size plus available MD5 and
CRC32C checksums, decodes UTF-16 CSVs, bounds ZIP expansion, and filters the
account-wide earnings report to the bound package. It re-reads the current and
previous report month so corrected generations become new immutable evidence;
missing files remain unknown, never zero. Set
`LANTERN_GOOGLE_PLAY_EXPORT_TIMEOUT_MS` to override the 30000 ms default. Live
Google Play API and export verification remain pending.

The in-house Google Play MCP is pinned as `vendor/mcp-factory` and supplies the
read side of the Google Play listing workspace. Initialize submodules, run
`./scripts/build-mcp-factory.sh`, and set
`LANTERN_GOOGLE_PLAY_MCP_COMMAND` to the printed binary path. Docker builds the
same three binaries (Play, Google Analytics and App Store Connect) into the worker
image with one shared Cargo build. The build installs executables, then removes
its temporary target directory, including on failure. The older
`build-google-play-mcp.sh` command remains an alias. See
[provider MCP operation](docs/mcp-factory-providers.md) for credentials,
transport boundaries and the remaining Apple write migration.
Configure an application-scoped
`google-play-mcp` connection with capability
`store_listing.collect.google_play`, account identity
`applications/<android-package-name>`, the Android Publisher OAuth scope,
`secretRef` pointing at worker-only service-account JSON, and manifest revision
`mcp-factory-google-play@d26c72c69d22f404665e39bfff0296b30d9463db`.

That revision also generates Google's streaming media methods, including
`edits_bundles_upload`. They fail closed unless the MCP child receives an
isolated `MCP_FACTORY_MEDIA_ROOT`, and accept only relative files that pass
canonical-path, size, and MIME checks. Lantern's approval-gated release path
materializes an exact verified AAB, independently rechecks its checksum and
size, uploads it into a draft internal-track release, commits without submitting
for review, and reconciles the resulting bundle/track state.

For gated open testing, configure
`stores.googlePlayOpenTestingTrack` (normally `beta`) and grant the same
connection capability `release.promote.google_play.open_testing` plus
`googleplay.edits.tracks.write` and `googleplay.edits.commit`. After a successful
reconciled draft submission, Payload can propose a separate risk-class-3 action
whose approval binds the exact version code, track, localized release notes, and
in-review conflict behavior. A successful edit commit is recorded as
`IN_REVIEW`; Lantern does not claim that testers can see the release until a
later provider observation proves it.

Grant `release.lifecycle.collect.google_play` on the same connection to observe
that transition. Payload exposes **Observe lifecycle** after a reconciled
promotion and queues a bounded call to the official
`applications_tracks_releases_list` method for the exact package, track, and
version. Only `PUBLISHED` is tester-visible; missing or delayed results remain
explicit `no_data`. Existing durable application schedules can poll the same
capability without introducing another control plane.

The same connection can enable approval-gated text publication with capability
`store_listing.publish.google_play` and both
`googleplay.edits.listings.write` and `googleplay.edits.commit` grants. Payload
stages the current proposal's exact diff for approval; the worker revalidates
scope, controls, revision, credentials, and package identity before opening one
Google Play edit. It patches or creates locales, validates, commits with changes
held from review submission, performs a fresh-edit readback, then stores
immutable evidence and a new canonical listing snapshot. Commit/readback
uncertainty enters reconciliation and is not retried automatically. This action
does not upload screenshots, submit a release, or send changes for review.

Public Apple market intelligence uses the pinned `vendor/app-market-mcp`
submodule without credentials. Initialize submodules and run:

```sh
./scripts/build-app-market-mcp.sh
./scripts/app-market-smoke.mjs
```

The build helper compiles the pinned source against Lantern's owned, overridden
dependency graph and prints the local `LANTERN_APP_MARKET_MCP_COMMAND`; Docker
installs the same executable at `/app/vendor/app-market-mcp/dist/index.js`. Configure
an application-scoped `app-market-mcp` connection with account identity
`apple-public-market`, capability `aso.market.collect.app_market`, scope
`app_market.public.read`, no `secretRef`, and manifest revision
`app-market-mcp@1ba0b15b2177228d0c86d1a330653316f2b1b50c`. The smoke test
runs one harmless public market-map query and prints only a response digest.

ASO Connect is pinned as the separate AGPL-3.0 `vendor/aso-connect` subprocess.
Lantern exposes only reviewed read/validation and existing-localization update
tools; upstream SQLite history is not a Lantern authority. Read-only setups use
an application-scoped `aso-connect` connection with account identity
`bundleIds/<ios bundle id>`, capability `aso.listing.inspect.aso_connect`,
validation scope `aso_connect.metadata.validate`, and manifest revision
`aso-connect@7ecb8d977694e71e9cbd548415e78cf89307a946`. Validation needs no
secret. Add `appstoreconnect.app_metadata.read` and a worker-only API-key JSON
secret reference only when current-metadata reads are needed.

For approval-gated publishing, also grant capability
`aso.listing.publish.aso_connect` and scope
`appstoreconnect.app_metadata.write`. The listing dashboard stages the exact
current proposal and diff in the external-action ledger; the approvals inbox
binds approval to its SHA-256 digest. The worker preflights every locale before
the first write, skips fields already at the approved value, and records
readback evidence plus a new canonical listing snapshot. Missing locales use
the exact official-API writer described below. Metadata clearing, screenshots,
and submission for review remain disabled until their exact provider behavior
has a separate bounded adapter.

The pinned upstream revision still locks `better-sqlite3` 12.9.0, whose engine
range stops at Node 25. Lantern's build helper replaces only that native package
with pinned `better-sqlite3` 13.0.3, which supports Node 22 and newer. The
adapter therefore runs on Lantern's normal Node 26 runtime in Docker and native
Linux; no second Node installation is required.
Run `./scripts/aso-connect-smoke.mjs` to exercise the credential-free validation
tool. The script prints only the normalized result kind, validity, and digest.
The metadata collector permits only `edits_insert`, `edits_details_get`,
`edits_listings_list`, and `edits_delete`: it creates an expiring read session,
normalizes textual localizations, deletes the edit without validating or
committing it, then atomically records evidence and the versioned snapshot.
Opt-in `includeScreenshots` adds only `edits_images_list`, verifies bounded
PNG/JPEG bytes against the provider hash, and stores images plus source receipts
through the shared object backend before recording a snapshot. See
[screenshot capture](docs/slice-m08-google-play-screenshot-capture.md) for limits
and the separate live-proof requirement. Native reads
remain the parity oracle, and Cloud Storage exports remain separate. Apple
textual snapshots reuse the official JWT boundary through a separate
application-scoped `apple-app-store-connect` connection with capability
`store_listing.collect.apple`, grant `appstoreconnect.app_metadata.read`, and
identity `apps/<apple-app-id>`. The worker merges localized app-level and
selected-version text. Collection connections remain read-only; existing metadata
publication uses separate exact-digest external actions, approval, audit, and
resulting-state reconciliation. Screenshot writes are not enabled by capture.
Apple's optional `includeScreenshots` reads current App Asset Library placements,
captures rendered PNG/JPEG bytes from the Apple CDN, and stores image artifacts
and a source receipt before the listing snapshot. Metadata-only remains the
default. This verifies observed bytes and dimensions, not an original-upload
checksum; see [Apple screenshot capture](docs/slice-m08-apple-screenshot-capture.md)
for bounds, refusal cases and the separate live-account proof requirement.
The listing workspace can queue native iOS refreshes with retained request IDs;
see [Apple refresh controls](docs/slice-m08-apple-listing-collection-controls.md)
for retry behavior and the renewed-proposal workflow after source drift.

AppTweak keyword intelligence uses an application-scoped `apptweak`
connection with capability `aso.keyword_metrics.collect.apptweak`, grant
`apptweak.keyword_metrics.read`, identity `accounts/<operator-label>`, and a
worker-only `LANTERN_APPTWEAK_API_KEY` secret reference. Payload requires an
explicit per-request provider-credit ceiling before queueing. The worker calls
only the official current keyword-metrics endpoint, preserves unavailable
values as `no_data`, and stores the estimates as expiring, untrusted
`source_claim` evidence with linked Observations. It never turns them directly
into store facts or mutations. `LANTERN_APPTWEAK_TIMEOUT_MS` defaults to 30000.
This first seam enforces a per-request credit ceiling; cumulative
per-application credit accounting is still required before enabling scheduled
autonomous collection.

After `pnpm build`, run the bounded read-only export smoke test without printing
credentials or raw financial rows:

```sh
LANTERN_GOOGLE_PLAY_EXPORT_ACCOUNT_IDENTITY=buckets/pubsite_prod_rev_0123456789/applications/com.example.spore \
LANTERN_GOOGLE_PLAY_EXPORT_REPORT_KIND=downloads \
LANTERN_GOOGLE_PLAY_EXPORT_START_DATE=2026-08-01 \
LANTERN_GOOGLE_PLAY_EXPORT_END_DATE=2026-08-31 \
LANTERN_GOOGLE_PLAY_EXPORT_SERVICE_ACCOUNT_JSON_FILE=/etc/lantern/credentials/spore-google-play-export.json \
pnpm smoke:google-play-export
```

The command prints only object identities/checksums and aggregate counts. Save
that output as deployment evidence before upgrading the capability claim from
fixture-tested to real-service tested.

Common operations:

```sh
./scripts/docker-local.sh status
./scripts/docker-local.sh logs
./scripts/docker-local.sh logs server
./scripts/docker-local.sh logs worker
./scripts/docker-local.sh restart
./scripts/docker-local.sh down
```

`down` preserves the PostgreSQL volumes. To use a different environment file or Compose project name, set `LANTERN_COMPOSE_ENV_FILE` or `LANTERN_COMPOSE_PROJECT`.

All services emit one-line JSON logs to stdout/stderr. Compose uses Docker's
rotating `local` log driver (20 MiB and five files per container by default).
Override those bounds with `LANTERN_LOG_MAX_SIZE` and
`LANTERN_LOG_MAX_FILES`; use `LANTERN_LOG_LEVEL` for Lantern, Payload, and
adapter verbosity, and `OPENAI_LOG` for the OpenAI SDK (default `warn`).

High-value actions are also stored in PostgreSQL as redacted audit events with
full-text and scoped search. Operator/API search is available at
`GET /api/audit-events`; command-line operations are:

```sh
DATABASE_URL=postgresql://... ./scripts/audit-search.sh "publication failed" 50
DATABASE_URL=postgresql://... LANTERN_AUDIT_RETENTION_DAYS=180 ./scripts/audit-retention.sh
```

Runtime diagnostics and audit events are intentionally separate: a PostgreSQL
outage must still be visible in Docker or journald logs, without recursively
trying to write the database error back to PostgreSQL.

The API and worker also expose Prometheus metrics on private listeners
(`127.0.0.1:9464/metrics` and `127.0.0.1:9465/metrics` by default). Set
`OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` to send traces to any OTLP/HTTP collector;
set `OTEL_SDK_DISABLED=true` only for a deliberately uninstrumented runtime.
Repeated terminal failures are deduplicated in PostgreSQL by fingerprint and
shown as open operational alerts on the operator home. Audit events remain the immutable
history; alerts represent current operator work.

The operator shell is the human dashboard, but not the operational source of
truth. It reads application status, controls, budgets, runs, approvals, external
actions, evidence, lifecycle opportunities/hypotheses/experiments/learnings,
memory, open operational alerts, and recent audit activity from Lantern
PostgreSQL through `LANTERN_DATABASE_URL`; Payload PostgreSQL stores its users
and authored content. The supplied Compose topology provisions this as the
SELECT-only `lantern_dashboard` role.
Application workspaces show campaign plans and each web, store, lifecycle, or
social deliverable's independently derived readiness. Campaign state never
replaces asset review, approval, run, or external-action state; it projects
those authoritative records and marks an exact asset-revision link as drifted
when the asset changes.
The same projection shows campaign due/distribution dates, exact template
provenance, company-shared structural templates, and application-private
templates. Shared templates contain typed parameter references and channel
structure only; private default values never enter shared storage.
Payload draft preparation is available at
`/api/applications/:applicationId/content-drafts`. `POST /actions` accepts a
typed create, update, or archive mutation and creates a risk-class-1 external
action pending approval. Lantern derives the application/document identity,
content digest, and exact old/new diff; callers cannot supply those control
fields. The dashboard shows that exact diff before approval and, after worker
execution, the Payload remote revision, authenticated preview link, and
immutable preview-evidence ID. Configure a dedicated Payload API key only in
the worker with `PAYLOAD_API_KEY`; leave it unset to keep the adapter disabled.
The worker accepts only a loopback `PAYLOAD_SERVER_URL` because Payload and
Lantern share the supported VPS host. Media in this slice means bounded
references to existing Payload `media` records; binary upload remains an
authenticated Payload operator operation.
Publication history is available at `GET /publications` below the same route,
and `POST /publication-actions` proposes typed publish, unpublish, or restore
work. Every request includes the last observed Payload revision and creates a
risk-class-2 approval; an optional `scheduledFor` delays worker eligibility,
and `compensatesActionId` makes corrective unpublish/restore work explicit.
Set `PAYLOAD_PUBLIC_URL` to the browser-visible Payload origin used to derive
canonical `/learn/:slug` URLs. After mutation the worker verifies delivery and
canonical/robots indexability, records immutable evidence, and includes a
PageSpeed observation when `LANTERN_PAGESPEED_API_KEY` is configured.
Evidence-backed agent research is materialized into the same lifecycle view as
deterministic observation, opportunity, and hypothesis records; agents cannot
create experiments or declare outcomes.
Opportunity planning is available at
`/api/applications/:applicationId/opportunity-planning`. Ranking policies are
versioned per application; evaluations cite their exact observations and
evidence, preserve the weights and derived dimensions used for the score, and
use caller request IDs for safe replay. Operator accept/reject/defer decisions
are appended with the authenticated actor and a mandatory reason. These APIs
are the authoritative planning boundary; weekly agent proposals, Mnemon recall,
and recalled-pattern provenance are not wired yet. The operator Learning page
shows each application's ranked opportunities, evidence citations, and current
decision. Its controls configure the versioned weights, submit normalized
impact/effort/fit assessments, and record accept/reject/defer reasons through
the same private signed command boundary as other operator mutations. The same
workspace also presents active experiments, eligible measurement plans, and
admitted measurement snapshots so an operator can bind, record a deterministic
`stop`/`continue`/`scale` decision, and explicitly materialize an accepted
decision. Those actions invoke Lantern's existing domain services; Payload is
only the authenticated read model and command relay.
Evidence records retain bounded canonical JSON as well as its verified digest,
and recent application evidence is passed to marketing agents only as untrusted
context. See [the evidence collection plan](docs/authoritative-evidence-collection-plan.md).
Authenticated Payload users can create applications, change per-application
budget ceilings and kill switches, and resolve approvals from the operator shell.
Those writes are relayed to Lantern over a private command endpoint and are
validated and audited there; the browser and Payload read model never receive
write access to Lantern PostgreSQL. Configure the same independent 32-character
or longer `LANTERN_CMS_COMMAND_SECRET` in the server and CMS environments, set
the same `LANTERN_CMS_SERVICE_ID`, and set the CMS-only `LANTERN_COMMAND_URL` to
Lantern's private service URL. During rotation, put the replacement in the CMS
and server current-secret setting; the server may temporarily accept the old
value via `LANTERN_CMS_COMMAND_PREVIOUS_SECRET`. Remove it after all CMS
instances have restarted.

Queue an independent quality/compliance review with
`POST /api/applications/:applicationId/assets/:assetId/reviews/queue` and a
body of `{ "requestId": "<uuid>", "locale": "en" }`. Lantern queues the
review only when deterministic checks pass, binds it to the current content and
policy digests, and rechecks both when the Eve result returns. Configure which
risk levels additionally require this model verdict with
`contentReviewPolicy.modelReviewRequiredFor` (default: `["high"]`). A model
failure or escalation blocks approval; model output cannot override a
deterministic failure.

Campaign planning is available at
`/api/applications/:applicationId/campaigns`. Create a campaign with `POST /`,
change its lifecycle with `POST /:campaignId/transitions`, and attach exact
asset-revision, Eve-run, and external-action provenance to one deliverable with
`PUT /:campaignId/deliverables/:deliverableId/links`. Every mutation carries a
UUID `requestId`; status and link changes also require `expectedVersion`.
Campaign creation fails unless its opportunities, hypotheses, and experiments
belong to the application and form a connected traceability chain. Completion
fails until every deliverable reconciles as distributed.

Reusable templates use the same scoped API. `GET /templates` lists the
company-shared structural templates plus only that application's private
templates. `POST /templates/public` creates a placeholder-only shared template,
`POST /templates/application` creates a private template with optional typed
defaults, and `POST /from-template` materializes an ordinary campaign with
exact source-version provenance. `PUT /:campaignId/calendar` atomically changes
the campaign window and selected deliverable due/distribution dates using
optimistic versions.

OpenSoul task ingress uses a separate expiring HMAC boundary. Configure the
same `LANTERN_OPENSOUL_SIGNING_SECRET` and
`LANTERN_OPENSOUL_SERVICE_ID` in Lantern and the future OpenSoul fork adapter;
the server can temporarily accept the previous value with
`LANTERN_OPENSOUL_PREVIOUS_SIGNING_SECRET`. Initialize the exact inspected
OpenSoul reference with `git submodule update --init vendor/opensoul`. The
protocol, restart semantics, and current Payload-only approval compromise are
documented in [the OpenSoul adapter guide](docs/opensoul-organizational-adapter.md).

New organizational agents will use the maintained lowercase
[`eve`](https://github.com/vercel/eve) framework. Resolve the current release at
implementation time and pin the reviewed artifact. The current foundation
declares `eve` `^0.81.1` and locks the resolved `0.81.1`; its npm artifact is
locked by integrity because the published package does not include a
`gitHead`. It supports Lantern's Node 26
runtime. Eve supplies agent instructions, skills, typed tools,
MCP connections, schedules, subagents, durable sessions, and evals. Lantern
continues to own run state, project isolation, cost, evidence, policy,
approvals, and effects. XMPP is deliberately later: transport-neutral Eve
exports will be exposed through the
[Eve ↔ XMPP Agent Gateway bridge](https://github.com/romanbsd/xmpp-agent-gateway/blob/master/bridge/README.md)
only when cross-host agent discovery and recovery are needed.

The framework fixture is intentionally provider-free. Run `pnpm eve:fixture`
to boot Eve's local host and execute its deterministic session-continuity eval,
or `pnpm eve:fixture:build` to verify the self-hosted Node artifact. For manual
inspection, build first and run `./scripts/eve-fixture.sh start`; the bind and
port default to `127.0.0.1:2000` and accept `LANTERN_EVE_HOST_BIND` and
`LANTERN_EVE_HOST_PORT`.

Run `node scripts/eve-restart-drill.mjs` for the separate, disposable
[in-flight process-restart drill](docs/slice-w02a-eve-inflight-restart-drill.md).
It retains scoped evidence, needs no provider key, and exits nonzero unless the
original session completes without repeating its checkpoint effect. The local
0.77.0 drill currently times out; continuity is not restart certification.

The production marketing workspace defines all eight role hosts under
`apps/eve-marketing-team`. `pnpm eve:marketing:build` compiles every role and
verifies the resolved direct-OpenAI model, limits, and least-privilege manifest;
`pnpm eve:marketing:info` prints the compiled role summaries. Production
supervises roles with RunWisp (`lantern-runwisp.service`); desired state is
PostgreSQL `eve_fleet_agents`, not per-role systemd. For local inspection, start
one role with `pnpm eve:marketing:start -- director`; its deterministic default
port is 20200 (the remaining roles use 20201 through 20207 in role-list order).
The worker routes each role through
`LANTERN_EVE_AGENT_HOSTS_JSON_FILE` / `LANTERN_EVE_AGENT_HOSTS_JSON`,
or the loopback port map when unset. Operator docs:
[eve-fleet-operations.md](docs/eve-fleet-operations.md).

Paid Eve tools enter through `/internal/billed-tools`: Lantern validates the
active session's exact tool and connection grants, reserves the application's
budget before provider dispatch, persists the bounded outcome before settling
actual cost, and refuses automatic replay after an ambiguous dispatch. Configure
the additional per-call guard with `LANTERN_UNIFAPI_MAX_CALL_MICROS` (default
`1000000`); it does not replace the per-application spending cap. The accounting
boundary and first production provider are implemented. The researcher Eve
process calls the pinned UnifAPI `POST /seo/serp` endpoint directly; Lantern
authorizes and accounts for the call, then projects safe result rows into
immutable `market_claim` / `source_claim` evidence. Lantern's HTTP process never
receives the API-key value or makes the provider request.

To enable the sensor, create an enabled application-scoped connection with
provider `unifapi`, capability `market.research.public_data`, granted scope
`unifapi.public_data.read`, and a secret reference such as `UNIFAPI_API_KEY`.
Put that variable (or its `_FILE` form) in
`/etc/lantern/eve-workers/researcher.env`, then restart the researcher through
the Agents dashboard or `eve-fleet`. Compose accepts `UNIFAPI_API_KEY` and
writes it only to the generated researcher secret file. Each call is limited to
20 SERP rows; exact terminal retries reuse the persisted result and evidence
IDs instead of redispatching.

The checked-in Nock Back recording proves the live UnifAPI response contract
without requiring credentials or network access in ordinary tests. Replay is
strictly offline. To deliberately refresh it from the ignored `.env` file:

```sh
pnpm record:unifapi
```

The recorder retains only request matching fields and response content
metadata; it fails closed if the API key or authorization material would be
written. The adapter contract test and billed-tool integration test both replay
the same sanitized session. Broader UnifAPI operations remain pending.

For the runtime design, extension seams, tradeoffs, and future work, see [the architecture guide](docs/architecture.md) and [the reconciled autonomous-company plan](docs/reconciled-autonomous-company-plan.md). For native Ubuntu deployment, production hardening, backups, and raw Compose commands, see [the VPS deployment guide](docs/VPS_DEPLOYMENT.md). The original MVP scope and acceptance status are in [the implementation plan](docs/IMPLEMENTATION_PLAN.md).

Operational recovery utilities are intentionally explicit: `scripts/backup.sh`
creates a validated age-encrypted dual-database bundle,
`scripts/recovery-drill.sh` restores only to database names containing a
`restore` or `drill` segment and reconciles the restored Mnemon schema from
canonical memory, and
The scoped `scripts/replay-agent-run.mjs` recovery command atomically returns a
dead-letter read-only collection run to its queue, including when a non-retryable
handler completed the pg-boss envelope. It requires explicit operator intent and
refuses model work, external writes, cancelled/active envelopes and healthy runs.
See the [VPS guide](docs/VPS_DEPLOYMENT.md) for the exact command and environment.

Useful development entrypoints:

```sh
./scripts/worker-local.sh
node scripts/opensoul-task.mjs submit /path/to/task.json
./scripts/generate-company-model.sh check
./scripts/migrate.sh
./node_modules/.bin/vitest run packages/memory/test/mnemon-backend-runtime.test.ts
./scripts/quality.sh
```

### Apple locale creation safety

Approval-gated Apple publication preflights every target locale. Existing
localizations use reviewed ASO Connect update tools; missing app-info and
editable-version localizations use Lantern's narrow official App Store Connect
API writer and contain only fields explicit in the approved proposal. Lantern
never invokes ASO Connect's create helper, which can copy unapproved
primary-locale support and marketing URLs. Exact readback is required, and any
partial or uncertain creation enters reconciliation.

## Record the GA4 provider fixture

The GA4 recorder needs a dedicated Google service account with read-only access
to one GA4 property. Keep its JSON key outside this repository; the preferred
configuration points `.env` at that file rather than embedding the JSON.

1. In [Google Cloud](https://console.cloud.google.com/), select or create the
   project that will own the credential, then enable the
   [Google Analytics Data API](https://console.cloud.google.com/apis/library/analyticsdata.googleapis.com).
2. Open **IAM & Admin → Service Accounts**, create a dedicated account such as
   `lantern-ga4-recorder`, and do not grant it unrelated project roles. Google
   documents both the Console and `gcloud` flows in
   [Create service accounts](https://cloud.google.com/iam/docs/service-accounts-create).
3. Open the new account, select **Keys → Add key → Create new key → JSON**, and
   download the key once. Move it to a credential directory outside this
   checkout and restrict it to the current user, for example:

   ```sh
   chmod 600 /absolute/path/outside/lantern/lantern-ga4-recorder.json
   ```

   Google recommends avoiding long-lived service-account keys where possible.
   Lantern's current GA4 recorder requires this JSON form; if organization
   policy disables key creation, ask the Google Cloud administrator for an
   approved dedicated key instead of weakening that policy. See
   [Create and delete service-account keys](https://cloud.google.com/iam/docs/keys-create-delete).

4. Copy `client_email` from the downloaded JSON. In Google Analytics, select
   the target property, open **Admin → Property access management**, add that
   service-account email, and assign only the **Viewer** role. Property-level
   access is sufficient; account-wide access is unnecessary. Google documents
   this flow in
   [Add Analytics users](https://support.google.com/analytics/answer/9305788).
5. In **Admin → Property settings**, copy the numeric **Property ID**. Do not
   use a `G-...` measurement ID, data-stream ID, or obsolete `UA-...` tracking
   ID. The Data API resource is `properties/<numeric-id>`; see
   [Find the GA4 property ID](https://developers.google.com/analytics/devguides/reporting/data/v1/property-id).
6. Add the following to the repository's ignored `.env`, substituting the
   actual absolute key path and property ID:

   ```dotenv
   SPORE_GA4_SERVICE_ACCOUNT_JSON_FILE=/absolute/path/outside/lantern/lantern-ga4-recorder.json
   LANTERN_VCR_GA4_PROPERTY=properties/123456789
   ```

   `SPORE_GA4_SERVICE_ACCOUNT_JSON` also accepts the complete JSON document,
   but the `_FILE` form avoids putting multiline private-key material in an
   environment variable. Never commit either credential form.

7. Record and immediately replay the sanitized contract:

   ```sh
   pnpm record:ga4
   ./node_modules/.bin/vitest run --config vitest.vcr.config.ts \
     packages/adapters/test/ga4.vcr.test.ts
   ```

The recorder obtains the OAuth token before recording begins, removes the
`Authorization` header, replaces the real property ID with a deterministic
placeholder, and refuses to write recognizable credential material. A `403`
usually means the service-account email lacks Viewer access to the exact
property; access changes may also take a few minutes to propagate. An empty
August 2026 report can be valid for a new or inactive property and is distinct
from an authentication failure.

## Record the Google Play quality fixture

The Google Play recorder can reuse the same service-account JSON that Spore's
Fastlane `json_key_file` uses. It records aggregate Play Developer Reporting
crash-rate and ANR responses only; it does not record customer review text.

Configure the Fastlane credential and exact application identity in `.env`:

```dotenv
SPORE_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON_FILE=/Users/roman/.fastlane/credentials/cogent-chess-402512-c6a9f124267e.json
LANTERN_VCR_GOOGLE_PLAY_ACCOUNT=applications/org.gugl.spore
```

The service-account email must have access to `org.gugl.spore` in Google Play
Console, and the Cloud project must have the Play Developer Reporting and
Android Publisher APIs enabled. Record and replay the contract with:

```sh
pnpm record:google-play
```

The recorder replaces the real package name with a deterministic placeholder,
retains only allowlisted headers, and refuses to write OAuth or service-account
material. Empty metric responses remain explicit `no_data`; they are not
normalized into zero crash or ANR rates.

The same credential can record the Android Publisher reviews transport:

```sh
pnpm record:google-play-reviews
```

That cassette intentionally retains only the empty response shape. Its
sanitizer discards all review text, author data, review IDs, and pagination
tokens before writing, while the ordinary unit suite covers non-empty review
normalization and privacy redaction.

## Record Google Play monthly export fixture

Google Play monthly statistics are a separate Cloud Storage integration. No
Google Cloud project IAM role is required for the reporting bucket: add the
service-account email in **Play Console → Users and permissions** and grant the
account-level (Global) **View app information and download bulk reports
(read-only)** permission. Add **View financial data** globally only when a
connection must collect financial exports; Lantern's store-performance fixture
does not need it.

Find the bucket in **Play Console → Download reports → Statistics**, select the
application, and click **Copy Cloud Storage URI** beside the report family. A
URI such as `gs://pubsite_prod_1234567890/stats/store_performance/` becomes the
application-scoped Lantern identity
`buckets/pubsite_prod_1234567890/applications/com.example.app`. Both
`pubsite_prod_<developer-id>` and the legacy/documented
`pubsite_prod_rev_<developer-id>` bucket forms are accepted.

The same service-account JSON used by Fastlane is sufficient when that account
already has the global read-only Play Console permission. Configure the ignored
`.env` file:

```dotenv
SPORE_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON_FILE=/absolute/path/outside/lantern/play-service-account.json
LANTERN_VCR_GOOGLE_PLAY_EXPORT_ACCOUNT=buckets/pubsite_prod_1234567890/applications/com.example.app
```

Record and immediately replay the production adapter contract with:

```sh
pnpm record:google-play-export
```

The recorder requests only aggregate store-performance statistics, replaces
the bucket, package, object generation, and metric values with deterministic
placeholders, retains only allowlisted headers, and refuses to persist OAuth or
service-account material.

## Record the Search Console provider fixture

The Search Console recorder uses a Google service account with read-only access
to one exact Search Console property. It does not need a Google Cloud IAM role:
the API is enabled in the credential's Cloud project, while data access is
granted in Search Console itself.

1. In [Google Cloud](https://console.cloud.google.com/), select the project that
   owns the service account and enable the
   [Google Search Console API](https://console.cloud.google.com/apis/library/searchconsole.googleapis.com).
2. Create a dedicated service account under **IAM & Admin → Service Accounts**.
   Do not assign Editor, Viewer, or another project role. Create a JSON key as
   described in [Create and delete service-account keys](https://cloud.google.com/iam/docs/keys-create-delete),
   store it outside the checkout, and restrict the file to the current user.
3. In [Google Search Console](https://search.google.com/search-console), add an
   application-scoped URL-prefix property such as
   `https://spore.gugl.org/`. A parent Domain property such as
   `sc-domain:gugl.org` also works technically, but exposes every subdomain and
   is broader than Lantern needs. Existing DNS ownership can auto-verify the
   URL-prefix property.
4. Open the URL-prefix property, then **Settings → Users and permissions → Add
   user**. Enter the JSON key's `client_email` and select **Restricted**. This is
   sufficient for Lantern's `webmasters.readonly` report calls; Full and Owner
   access are unnecessary. Google documents the flow in
   [Managing owners, users, and permissions](https://support.google.com/webmasters/answer/7687615).
5. Configure the exact property URL and key file in `.env`:

   ```dotenv
   SPORE_SEARCH_CONSOLE_SERVICE_ACCOUNT_JSON_FILE=/absolute/path/outside/lantern/lantern-search-console-recorder.json
   LANTERN_VCR_SEARCH_CONSOLE_SITE_URL=https://spore.gugl.org/
   ```

   The local recorder can intentionally reuse the already authorized
   `SPORE_GA4_SERVICE_ACCOUNT_JSON_FILE`, but a Search Console-specific variable
   keeps the production connection's `secretRef` explicit.

6. Record and immediately replay the provider contract:

   ```sh
   pnpm record:search-console
   ```

The recorder performs exact-property verification and a bounded finalized
Search Analytics query. It replaces the real property URL with a deterministic
placeholder, retains only allowlisted headers, and refuses to write OAuth or
service-account material. A newly created property may return a valid empty
report while Search Console processes its first data; Lantern records that as
`no_data`, not as zero traffic or proof of health.

## Record the Daytona sandbox fixture

The committed Daytona replay is synthetic (see
`packages/adapters/test/recordings/daytona-sandbox-lifecycle.provenance.json`).
To replace it with a real recording, run
`LANTERN_DAYTONA_API_KEY=... pnpm record:daytona`. The recording creates and
deletes one small sandbox. Review the sanitized JSON before committing it.
Operating coding jobs is covered in
[docs/coding-sandbox-operations.md](docs/coding-sandbox-operations.md).

## GrowthBook experiment writes

Measurement collection and experiment writes use different secrets. The write
credential is a connection secret reference whose JSON is only `baseUrl` and
`apiKey`. `LANTERN_GROWTHBOOK_WRITE_ALLOWED_HOSTS` is a comma-separated host
allowlist; an empty list refuses every call. Operators propose changes with
`growthbook_experiment.propose`. Approval is required before any provider
write. See `docs/growthbook-experiment-operations.md`.

## Development checks

For the reusable Sol planning / Luna implementation workflow, including Jev
advice, kanban claims, mandatory OpenCodeReview, accounting and planner learning,
see [workflow setup](docs/sol-luna-workflow.md).

After installing the pnpm workspace dependencies:

```sh
./scripts/quality.sh
```

The test command enforces at least 85% line, function, and statement coverage plus 80% branch coverage for both service logic and the operator UI. Framework-generated Next/Payload entrypoints, declarative Drizzle schema definitions, and thin process bootstraps are outside the unit-coverage denominator. The real PostgreSQL integration suites run with `LANTERN_INTEGRATION_TESTS=1` and the normal `DATABASE_URL`. The database name must contain a standalone `test` segment; ORM-only `schema` parameters are ignored because every suite creates a random schema. When enabled, SQL-backed repositories are included in coverage. The Docker stack also exercises migrations and service health checks.

Lantern uses the extracted `@romanbsd/mnemon-core` package from
[`mnemon-eve`](https://github.com/romanbsd/mnemon-eve), pinned to a reviewed
Git commit and package path in the workspace manifests. It shares Lantern's
PostgreSQL database but uses the `mnemon_lantern` schema by default. The
migration command initializes that schema; role provisioning grants the API
and worker access. PostgreSQL must have pgvector installed before migration;
the Docker stack uses a pgvector-enabled PostgreSQL 18 image. Every derived
operation binds a canonical company or
application scope to Mnemon's RLS tenant and uses the constant
`lantern-memory` namespace. The worker projects the durable outbox, and
Mnemon-ranked IDs are rehydrated from authoritative PostgreSQL records before
use. The default llama.cpp-compatible embedding endpoint is
`https://nomic-embed-text-ah1w.onrender.com`; override it with
`LANTERN_MNEMON_EMBED_ENDPOINT` or the adjacent variables in `.env.example`.
Embedding failures fall back to keyword ranking, and Mnemon failures fall
back to PostgreSQL recall. Integration tests require PostgreSQL with pgvector
and the guarded `DATABASE_URL` test database.
