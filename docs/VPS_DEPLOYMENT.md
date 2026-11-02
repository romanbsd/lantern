# Native Ubuntu deployment

Lantern runs as four unprivileged loopback services (server, worker, CMS, and
one RunWisp supervisor) behind Nginx. On the first single-host VPS,
PostgreSQL and pgvector run on that same host; object storage may be off-host.
Docker is not required. See the [Git-push deployment guide](git-push-deployment.md)
for the native receiver and release promotion procedure.

## Docker Compose option

The root [Dockerfile](../Dockerfile) has independent `server`, `worker`,
`runwisp`, `cms`, and `ui` targets. [docker-compose.yml](../docker-compose.yml)
adds isolated PostgreSQL services, one-shot migration / queue-init / role
provisioning / Eve fleet sync jobs, a single RunWisp supervisor for the eight
marketing roles (ports `20200`–`20207` on loopback inside the RunWisp network
namespace), health-gated startup, persistent volumes, and an unprivileged
gateway on port 8080. The Lantern worker shares the RunWisp container network
so it can reach Eve on `127.0.0.1` without exposing those ports on the Docker
network. The server mounts the RunWisp Unix socket and reconcile paths for the
Payload Agents control plane.

For a local stack:

```sh
cp .env.compose.example .env.compose
# Replace every placeholder, especially OPENAI_API_KEY and the secrets.
docker compose --env-file .env.compose up --build
```

Compose passes `OPENAI_API_KEY` only into the RunWisp entrypoint, which writes
per-role secret files under `/etc/lantern/eve-workers/`. It is neither a Docker
build argument nor copied into an image layer, and it is not injected into the
Lantern worker.

Public application routing comes from each active application's stored primary and additional hosts. Configure the profile and activate it in Payload; the CMS uses its read-only Lantern database pool and needs no source edit, restart, or environment host map. Activation rejects a hostname already owned by another active application.

Compose runs `payload-migrate` after `payload-db` is healthy and starts `cms`
only after that job exits 0. Both services set `PAYLOAD_DB_PUSH=false`. The CMS
image uses `NODE_ENV=production` and does not bootstrap its schema with
development push. Its health check is `GET /internal/readyz` on the container
loopback; that route is not in the public Nginx locations. Before a VPS launch,
use an HTTPS `LANTERN_PUBLIC_URL`, terminate TLS in a host reverse proxy, and
pin base images by digest. Back up both databases before upgrades. `next dev`
may set `PAYLOAD_DB_PUSH=true` only against a disposable database that has
never been migrated. Do not mix push and migrations on one persistent database.

## Host prerequisites

- Ubuntu with Node.js 26 at `/usr/bin/node`, pnpm 12.6.0, Python 3 with `venv`, PostgreSQL client tools, `age`, AWS CLI when using off-host backups, and Nginx. `deploy/install.sh` installs PostgreSQL 18 and pgvector from the Ubuntu archive.
- PostgreSQL with pgvector installed and available to the migrator. The
  extracted Mnemon core initializes the `mnemon_lantern` schema (or the
  configured `LANTERN_MNEMON_SCHEMA`) during Lantern migration; runtime API
  and worker roles need grants on that schema.
- A `lantern` system user. Without Git-push deployment it may have no login
  shell. The SSH receiver requires a command-capable shell, a locked password,
  and only a restricted forced-command deploy key; see the Git-push guide.
- `/opt/lantern/releases`, `/opt/lantern/current`, `/etc/lantern`, `/var/lib/lantern`, and `/var/lib/lantern/backups`, owned as narrowly as their purpose permits. Give the `lantern` service account a writable home at `/var/lib/lantern`; Eve workflow state belongs under `/var/lib/lantern/eve-workflow`, while RunWisp validation uses an isolated temporary directory rather than the read-only release tree.
- Separate `lantern_migrator`, `lantern_api`, `lantern_worker`,
  `lantern_dashboard`, and `lantern_payload` PostgreSQL roles. Service
  environment files must be owned by `root:lantern` and mode `0640`.

## Release procedure

1. Verify the signed release artifact and unpack it into a new immutable `/opt/lantern/releases/<version>` directory.
2. Install Node build dependencies from the frozen lockfile and create the host-Python virtual environment from `requirements/analytics.txt` at the release's final path.
3. Build all TypeScript packages and the Payload operator dashboard during release preparation, not in the service startup path. The Payload build runs `scripts/package-cms.sh`, which copies Next's static and public assets and the reviewed Payload migrations into the standalone tree expected by `lantern-cms.service`. Schema changes are applied by `./scripts/migrate-payload.sh` from the release root before that service starts.
4. Back up both databases. Run `./scripts/migrate.sh` with the migrator URL,
   initialize pg-boss once with
   `node packages/agent-runtime/dist/queue-init.js` and that same URL, then run
   `./scripts/provision-database-roles.sh` with the migrator URL and the API,
   worker, and dashboard password variables. Then run
   `./scripts/migrate-payload.sh` with `PAYLOAD_DATABASE_URL` or
   `PAYLOAD_DATABASE_URL_FILE`, `PAYLOAD_DB_PUSH=false`, and the CMS secrets.
   A nonzero exit stops the release. Do not start `lantern-cms.service` until
   the script reports `payload.migration_complete pending=0`. Do not run
   `payload migrate:fresh`, `migrate:refresh`, or `migrate:reset`.

> **Schema migrations are immutable and applied once by filename.** Earlier
> releases created `projects`/`project_controls`/`project_configurations` and
> `project_id` columns; those files were since rewritten in place as
> `applications`/`application_id` with no forward migration. There is no
> in-place upgrade path from the pre-`applications` schema: if a control
> database was ever migrated by an older release, drop and re-migrate it (or
> restore from a backup taken before that release). This does not affect a
> fresh install.

5. Atomically update `/opt/lantern/current`, restart `lantern-runwisp`,
   `lantern-cms`, `lantern-worker`, and `lantern-server`, then verify server port
   3210, worker port 3212, fleet health, and one authenticated read. Run
   `pnpm preflight:g2` on the host to check native unit state, private
   readiness, generated fleet endpoints, and loopback-only listeners. A green
   preflight does not replace the live [G2 drill](g2-production-proofing.md).
6. Roll back by restoring the prior release link. Restore a database only when the migration release notes explicitly require it.

## Common commands

- `./scripts/quality.sh` runs formatting, lint, all TypeScript checks, unit/API/UI tests, shell syntax checks, and `git diff --check`.
- `./scripts/test.sh` runs the service/domain suite and the separate jsdom UI suite.
- `PAYLOAD_DATABASE_URL=... LANTERN_DATABASE_URL=... PAYLOAD_SECRET=... LANTERN_CMS_COMMAND_SECRET=... ./scripts/build.sh` creates all production artifacts, including the runnable Payload dashboard/CMS standalone tree. Build URLs are validated but not connected; runtime dashboard rendering requires the read-only URL in `cms.env`.
- `DATABASE_URL=... ./scripts/migrate.sh` compiles and runs the checksum-protected Lantern migrations.
- `PAYLOAD_DATABASE_URL=... PAYLOAD_SECRET=... LANTERN_CMS_COMMAND_SECRET=... LANTERN_DATABASE_URL=... ./scripts/migrate-payload.sh` applies reviewed Payload migrations. It accepts `PAYLOAD_DATABASE_URL_FILE` instead of the URL and does not print the connection string.
- `DATABASE_URL=... LANTERN_API_DB_PASSWORD=... LANTERN_WORKER_DB_PASSWORD=... LANTERN_DASHBOARD_DB_PASSWORD=... ./scripts/provision-database-roles.sh` creates or rotates runtime roles and reapplies grants.

## First operator and service identity

Payload uses its built-in authentication for the operator dashboard. Visit
`/admin` to create the first user, then manage later users from the authenticated
admin. Public signup is not enabled. Nginx exposes `/admin`, `/_next`, and the
renamed `/payload-api` routes required by the dashboard; Lantern's own API keeps
the `/api` prefix.

CMS readiness is `GET http://127.0.0.1:3211/internal/readyz`. It returns 200
only after a bounded read of the operator columns on `users`, and 503 without
the database error text when that schema is missing. Nginx does not proxy
`/internal`. A response from `/admin` alone is not readiness: the September 27
local Compose check returned HTTP 200 on `/admin` while the render logged a
missing `users` table. After `./scripts/migrate-payload.sh` succeeds, render
`/admin`, create the first user, sign in, and load one database-backed
dashboard view.

Create a separate Payload service identity with an API key and place only that
key in the Lantern worker's `PAYLOAD_API_KEY`. The worker uses it for approved
CMS mutations; the server only creates approval-bound intents and never needs
the provider credential. Set `PAYLOAD_SERVER_URL=http://127.0.0.1:3211` in the
worker environment. Do not reuse a human operator key.
Set `PAYLOAD_PUBLIC_URL` to the HTTPS origin exposed by Nginx. Lantern uses it
only for public delivery, canonical/robots, and PageSpeed observations; the
credentialed API remains pinned to loopback `PAYLOAD_SERVER_URL`.

Set `LANTERN_DATABASE_URL` in `cms.env` to a dedicated Lantern PostgreSQL role
with `CONNECT`, schema `USAGE`, and `SELECT` only. It supplies the dashboard read
model; it must not be the migration/server role and must not be able to mutate
budgets, approvals, actions, runs, evidence, or memory.

Generate a separate command credential, for example with
`openssl rand -hex 32`, and set the same `LANTERN_CMS_COMMAND_SECRET` value in
both `/etc/lantern/server.env` and `/etc/lantern/cms.env`. Set
`LANTERN_CMS_SERVICE_ID=payload-cms` in both files. To rotate, deploy the new
current value to both services while temporarily setting the old value as
`LANTERN_CMS_COMMAND_PREVIOUS_SECRET` on the server. Restart the CMS, verify
commands, then remove the previous value and restart the server. Set
`LANTERN_COMMAND_URL=http://127.0.0.1:3210` only in `cms.env`. This credential
authenticates the Payload process to Lantern; it is not a human login, a
publishing API key, or a browser-visible variable. Keep port 3210 on loopback
and do not add `/internal` to the Nginx proxy locations.

Generate a different 32-byte credential for the OpenSoul bridge. Set
`LANTERN_OPENSOUL_SIGNING_SECRET` and
`LANTERN_OPENSOUL_SERVICE_ID=opensoul` in the Lantern server and future
OpenSoul-fork environments. Lantern may temporarily accept the old value as
`LANTERN_OPENSOUL_PREVIOUS_SIGNING_SECRET` during rotation. OpenSoul is
currently pinned only as an inspected submodule reference; do not deploy it
until the Lantern fork adapter and restart E2E test in the
[OpenSoul adapter guide](opensoul-organizational-adapter.md) are complete.

All secrets accept either `NAME` or `NAME_FILE`, never both. File-backed values
must be private regular files and are suitable for systemd credentials or a
secret manager mount. `OPENAI_API_KEY` (or `OPENAI_API_KEY_FILE`) belongs in
each root-owned `/etc/lantern/eve-workers/<role>.env`. Never put it in product
packs, the database, the operator UI, or command arguments. Keep
`LANTERN_OPENAI_MODEL`,
`LANTERN_OPENAI_LARGE_MODEL`, and the reviewed per-token price variables
consistent between the role and worker environments so budget reconciliation
reflects the deployed model.

Build the role workspace with `pnpm eve:marketing:build`, install
`deploy/systemd/lantern-runwisp.service`, and seed desired state via migration
`0028_eve_fleet_agents.sql` (eight marketing roles on ports `20200`–`20207`).
Expose the workspace binary for fleet reconciliation with
`ln -sfn /opt/lantern/current/packages/runwisp/node_modules/.bin/runwisp /usr/local/bin/runwisp`;
the systemd unit itself uses that same package-local binary directly.
Create one private environment file per role under `/etc/lantern/eve-workers/`.
Each file sets `OPENAI_API_KEY` and the model / Eve limit variables. RunWisp
owns process lifecycle; enable `lantern-runwisp.service` (the worker unit wants
it). Point the worker at generated hosts with
`LANTERN_EVE_AGENT_HOSTS_JSON_FILE=/opt/lantern/current/var/eve-fleet/agent-hosts.json`
(or leave unset to use the same loopback defaults). Keep every Eve HTTP port on
loopback. Operator recovery: `eve-fleet` CLI and
[eve-fleet-operations.md](eve-fleet-operations.md).

To enable `evidence.collect.pagespeed`, add `LANTERN_PAGESPEED_API_KEY` only to
`/etc/lantern/worker.env`; optionally set `LANTERN_PAGESPEED_TIMEOUT_MS`
(default `30000`). The server and CMS do not need this credential. Leaving the
key unset keeps the worker healthy but makes PageSpeed runs fail permanently
with an explicit configuration error rather than retrying forever.

For GA4, create one application-scoped `google-analytics-data` connection per
property. Put each service-account JSON document in a root-owned credential file
and expose it only to the worker, for example:

```sh
SPORE_GA4_SERVICE_ACCOUNT_JSON_FILE=/etc/lantern/credentials/spore-ga4.json
LANTERN_GA4_TIMEOUT_MS=30000
```

Set the connection's `secretRef` to `SPORE_GA4_SERVICE_ACCOUNT_JSON`, its
account identity to `properties/<numeric-id>`, and its sole OAuth grant to
`https://www.googleapis.com/auth/analytics.readonly`. The referenced service
account must have read access to the same property. Use a different secret
reference and property connection for every application; portfolio-scoped GA4
connections are rejected by the worker.

For Search Console, create one application-scoped `google-search-console`
connection per exact property. Keep its service-account JSON in a separate
root-owned credential file, for example:

```sh
SPORE_SEARCH_CONSOLE_SERVICE_ACCOUNT_JSON_FILE=/etc/lantern/credentials/spore-search-console.json
LANTERN_SEARCH_CONSOLE_TIMEOUT_MS=30000
```

Set `secretRef` to `SPORE_SEARCH_CONSOLE_SERVICE_ACCOUNT_JSON`, grant only
`https://www.googleapis.com/auth/webmasters.readonly`, and use the exact
URL-prefix or `sc-domain:` property as `accountIdentity`. The same exact value
must be present in the application's versioned
`analytics.searchConsoleSiteUrl`, and its hostname must be in the application's
host allowlist. The service account must have access to that exact property.
Use a different credential reference for each application; the worker rejects
portfolio scope, property aliases, under-scoped grants, and host mismatches.

For App Store Connect, first create an ongoing Analytics Report Request for the
app using an appropriately authorized administrative workflow. Lantern only
reads an existing request. Store each app's API-key JSON in a separate
root-owned file:

```sh
SPORE_APP_STORE_CONNECT_JSON_FILE=/etc/lantern/credentials/spore-app-store-connect.json
LANTERN_APP_STORE_CONNECT_TIMEOUT_MS=30000
```

The JSON object contains `issuerId`, `keyId`, and `privateKey`. Set the
connection provider to `apple-app-store-connect`, capability to
`measurement.collect.store_reports`, grant to
`appstoreconnect.analytics.read`, and account identity to
`apps/<apple-app-id>/analyticsReportRequests/<request-id>`. The embedded app ID
must exactly equal the product pack's `stores.appleAppId`. Keep different
credential files and connections per application; portfolio scope is rejected.

For Apple listing snapshots, reuse the credential file through a separate
application-scoped connection: provider `apple-app-store-connect`, capability
`store_listing.collect.apple`, grant `appstoreconnect.app_metadata.read`, and
identity `apps/<apple-app-id>`. The ID must equal `stores.appleAppId`. This
connection needs no Analytics Report Request and cannot mutate App Store
Connect.

For AppTweak ASO keyword intelligence, set the worker-only token and timeout:

```sh
LANTERN_APPTWEAK_API_KEY_FILE=/etc/lantern/credentials/apptweak-token
LANTERN_APPTWEAK_TIMEOUT_MS=30000
```

Create a separate application-scoped connection for each Lantern application:
provider `apptweak`, capability `aso.keyword_metrics.collect.apptweak`, grant
`apptweak.keyword_metrics.read`, identity `accounts/<operator-label>`, and
`secretRef` `LANTERN_APPTWEAK_API_KEY`. Health checks use AppTweak's zero-credit
balance endpoint. Collection requires an explicit maximum credit cost and
fails before provider access when the conservative estimate exceeds it.

For Google Play, invite a dedicated service account to each Play Console app
with only the permissions needed for reporting and reviews, then store its JSON
in an application-specific root-owned credential file:

```sh
SPORE_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON_FILE=/etc/lantern/credentials/spore-google-play.json
LANTERN_GOOGLE_PLAY_TIMEOUT_MS=30000
```

For listing snapshots, initialize and build the pinned in-house MCP runtime:

```sh
git submodule update --init vendor/mcp-factory
LANTERN_TOOLS_DIR=/opt/lantern/tools ./scripts/build-mcp-factory.sh
```

Set `LANTERN_GOOGLE_PLAY_MCP_COMMAND=/opt/lantern/tools/google-play-mcp` and
`LANTERN_GOOGLE_PLAY_MCP_MANIFEST_REVISION=mcp-factory-google-play@d26c72c69d22f404665e39bfff0296b30d9463db`

The same build installs Analytics and Apple. Set
`LANTERN_GOOGLE_ANALYTICS_MCP_COMMAND=/opt/lantern/tools/google-analytics-mcp` and
`LANTERN_APP_STORE_CONNECT_MCP_COMMAND=/opt/lantern/tools/app-store-connect-mcp`.
Cargo intermediates are deleted after installation; no shared developer target
directory is deleted. See [the provider guide](mcp-factory-providers.md).

Build the credential-free public Apple market sensor from its pinned submodule:

```sh
git submodule update --init vendor/app-market-mcp
./scripts/build-app-market-mcp.sh
```

Set `LANTERN_APP_MARKET_MCP_COMMAND` to the printed absolute `dist/index.js`
path and optionally set `LANTERN_APP_MARKET_MCP_TIMEOUT_MS` (default 120000).
Docker already uses `/app/vendor/app-market-mcp/dist/index.js`. The integration
connection must be application-scoped, have no secret, and use identity
`apple-public-market`, capability `aso.market.collect.app_market`, scope
`app_market.public.read`, and revision
`app-market-mcp@1ba0b15b2177228d0c86d1a330653316f2b1b50c`.
in the worker environment. Create a separate `google-play-mcp` integration
connection with capability `store_listing.collect.google_play`, the same exact
application account identity and service-account `secretRef`, and the Android
Publisher OAuth scope. To allow draft AAB submission on that connection, also
grant capability `release.submit.google_play` and Lantern scopes
`googleplay.edits.bundles.upload`, `googleplay.edits.tracks.write`, and
`googleplay.edits.commit`. Configure the application's
`releaseArtifacts.allowedDownloadHosts` with the exact HTTPS artifact host;
empty means no artifact download is authorized. Lantern writes credentials and
independently verified AAB bytes to separate mode-restricted temporary paths,
passes only the AAB directory as `MCP_FACTORY_MEDIA_ROOT`, and removes both when
the session closes. Do not set global `GOOGLE_APPLICATION_CREDENTIALS` or
`MCP_FACTORY_MEDIA_ROOT` values for the worker.

To allow the separately approved open-testing step, configure application field
`stores.googlePlayOpenTestingTrack` (normally `beta`) and grant capability
`release.promote.google_play.open_testing` on the same connection. Payload only
offers promotion after the draft submission has succeeded and reconciled.
Promotion commits with `ERROR_IF_IN_REVIEW` by default; permitting existing
in-review changes is explicit approved intent. Treat the resulting `IN_REVIEW`
evidence as submission confirmation, not proof that the release is available to
testers.

Grant `release.lifecycle.collect.google_play` on the same connection for
post-submission observation. It reuses the worker, PostgreSQL, service-account
secret reference, MCP command, package identity, Android Publisher scope, and
pinned manifest revision; no new daemon or credential is required. Manual
Payload observations and durable schedules enqueue the same scoped capability.
Only `PUBLISHED` is tester-visible. An absent matching version is
lower-confidence `no_data` and should be polled again, not reported as success.

Set `secretRef` to `SPORE_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`, provider to
`google-play-console`, capability to `measurement.collect.store_reports`, and
account identity to `applications/<android-package-name>`. Grant both
`https://www.googleapis.com/auth/playdeveloperreporting` and
`https://www.googleapis.com/auth/androidpublisher`; the latter is broader than
read-only at Google's OAuth layer, so Lantern exposes only GET operations and
never the review-reply mutation. The package must exactly equal the product
pack's `stores.googlePlayPackage`. Keep a different service account and
connection per application. Portfolio scope, missing grants, and package
mismatches fail closed.

For an application-owned feedback or support export, expose the small Lantern
feed contract documented in the README over HTTPS. Pin each connection to one
exact endpoint and keep its bearer token in a separate root-owned file:

```sh
LANTERN_CUSTOMER_VOICE_FEED_ALLOWED_HOSTS=feedback.example.com,support.example.com
LANTERN_CUSTOMER_VOICE_FEED_TIMEOUT_MS=30000
LANTERN_CUSTOMER_VOICE_FEED_TOKEN_FILE=/etc/lantern/credentials/customer-voice-feed-token
```

Set the connection provider to `customer-voice-feed`, capability to
`evidence.collect.customer_voice`, scope to `customer_voice.feed.read`,
`secretRef` to `LANTERN_CUSTOMER_VOICE_FEED_TOKEN`, and `accountIdentity` to
the exact credential-free HTTPS endpoint. The allowlist matches exact hosts,
not subdomains or wildcards. Use a different connection and token per
application. Feed hosts are operator-trusted infrastructure; DNS pinning is not
implemented, so do not allowlist shared or user-controlled hosting domains.

For Chatwoot support themes, use a dedicated read-only user/token and bind the
connection to one exact account root. Lantern calls Chatwoot's official
conversations-list API but projects only explicitly approved labels, status,
priority, and timestamps; message bodies and contact/sender objects are ignored.

```sh
LANTERN_CHATWOOT_ALLOWED_HOSTS=support.example.com
LANTERN_CHATWOOT_TIMEOUT_MS=30000
LANTERN_CHATWOOT_API_TOKEN_FILE=/etc/lantern/credentials/chatwoot-api-token
```

Set provider `chatwoot`, capability `evidence.collect.customer_voice`, scope
`chatwoot.conversations.read`, secret reference `LANTERN_CHATWOOT_API_TOKEN`,
and account identity
`https://support.example.com/api/v1/accounts/<numeric-id>`. Configure a small
approved label taxonomy per collection, such as `billing`, `app_crash`, and
`onboarding`; all other labels become `unclassified` and never enter evidence.
The adapter follows Chatwoot's documented read-only
[conversations endpoint](https://developers.chatwoot.com/api-reference/conversations/conversations-list).

The read-only conversation/message investigation API runs in the `server`
process, not the worker, so set the same three `LANTERN_CHATWOOT_*` variables
in `/etc/lantern/server.env` as well; the worker-only copy above is not
sufficient for investigation requests. It also requires the connection to
carry `support.investigation.read` in addition to `evidence.collect.customer_voice`
in its `capabilities`; the same `chatwoot.conversations.read` scope covers
both. Without that added capability every investigation request resolves as
not found.

For holdout-based lifecycle measurement, bind a capability-scoped integration
connection with capability `lifecycle.measurement.result` and scope
`lifecycle.measurement.write`. Generic normalized providers use
`manifestRevision=<provider>@2026.09.12`; GrowthBook uses
`manifestRevision=growthbook@2026.09.20`. Its `accountIdentity` is the
provider-side experiment reference. Point `secretRef` at an
application-specific file containing:

```json
{ "baseUrl": "https://measurement.example.com", "apiKey": "replace-me" }
```

Set `LANTERN_LIFECYCLE_MEASUREMENT_TIMEOUT_MS` in `/etc/lantern/worker.env`
(default `30000`). Generic endpoints must implement Lantern's pinned
`GET /api/v1/measurement-aggregates` aggregate envelope. GrowthBook connections
use its official experiment-results REST endpoint and the credential shape in
[the GrowthBook adapter guide](growthbook-measurement-adapter.md). Lantern sends
the precommitted plan identity and windows, retains no recipient identifiers,
and does not calculate statistical significance. A connection alone does not
start collection: schedule or enqueue `lifecycle.measurement.collect` with the
exact plan revision and planned look index.

For delayed Google Play installs, acquisition, ratings history, and earnings,
grant a dedicated service account access to the Play reporting bucket and keep
that narrower credential in a separate application-specific file:

```sh
SPORE_GOOGLE_PLAY_EXPORT_SERVICE_ACCOUNT_JSON_FILE=/etc/lantern/credentials/spore-google-play-export.json
LANTERN_GOOGLE_PLAY_EXPORT_TIMEOUT_MS=30000
```

Create a `google-play-cloud-storage` connection with capability
`measurement.collect.store_reports`, scope
`https://www.googleapis.com/auth/devstorage.read_only`, secret reference
`SPORE_GOOGLE_PLAY_EXPORT_SERVICE_ACCOUNT_JSON`, and account identity
`buckets/<pubsite_prod_rev_bucket>/applications/<android-package-name>`. The
package must exactly equal `stores.googlePlayPackage`. Financial exports cover
the whole developer account, but Lantern retains their raw bytes as
confidential evidence and emits metrics only for the bound package. Keep the
credential file mode at `0600`; the server and Payload processes do not receive
it.

For raw artifacts above 512 KiB, configure an S3-compatible bucket only in
`worker.env`:

```sh
LANTERN_ARTIFACT_S3_URI=s3://lantern-artifacts/production
LANTERN_ARTIFACT_S3_ENDPOINT=https://s3.example.com
LANTERN_ARTIFACT_S3_REGION=us-east-1
LANTERN_ARTIFACT_S3_FORCE_PATH_STYLE=true
LANTERN_ARTIFACT_S3_SERVER_SIDE_ENCRYPTION=AES256
LANTERN_MAX_OBJECT_ARTIFACT_BYTES=67108864
AWS_ACCESS_KEY_ID_FILE=/etc/lantern/credentials/artifact-access-key
AWS_SECRET_ACCESS_KEY_FILE=/etc/lantern/credentials/artifact-secret-key
```

Use a bucket policy restricted to the configured prefix and worker service
account. The API and Payload do not need bucket credentials. The database dump
is authoritative for metadata but does not contain external bytes, so retain and
version the artifact bucket alongside database backups. A missing or corrupt
object is surfaced as unavailable evidence rather than silently truncated.

Before enabling large artifacts, run the production adapter's deterministic
write/read test from
[`artifact-s3-live-smoke.md`](artifact-s3-live-smoke.md). Save its sanitized
JSON result with deployment evidence; do not infer success from configuration
or unit tests.

New applications created through Lantern commands are drafts with model,
publishing, and analytics controls disabled. Creating the record does not
provision provider credentials or manufacture a safe product policy; review
those separately before activation.

## Logs and audit operations

Set `LANTERN_LOG_LEVEL=info` in all three service environment files and keep
`OPENAI_LOG=warn` in `worker.env` unless temporarily diagnosing the SDK. Lantern
emits JSON only to stdout/stderr. The supplied units send those streams to the
journal with stable identifiers and rate limits:

```sh
journalctl -u lantern-server -u lantern-worker -u lantern-cms -f -o cat
journalctl SYSLOG_IDENTIFIER=lantern-worker --since today -o cat
```

Configure journal retention at the host level; for example, create
`/etc/systemd/journald.conf.d/lantern.conf` with reviewed capacity values:

```ini
[Journal]
SystemMaxUse=1G
SystemKeepFree=2G
MaxRetentionSec=14day
Compress=yes
```

Restarting `systemd-journald` applies the setting. Size these limits for the
VPS and connect a journal/stdout shipper plus alerts before production if local
retention is insufficient. Do not configure the Node processes to write their
own log files; that would bypass the host's rotation and permission controls.

For Docker, every Compose service uses the rotating `local` driver. Defaults
are 20 MiB times five files per container; set `LANTERN_LOG_MAX_SIZE` and
`LANTERN_LOG_MAX_FILES` in `.env.compose`, then recreate containers. Inspect
with `./scripts/docker-local.sh logs worker`.

Durable high-value audit events live in `audit_events`, not in the journal.
They are searchable through the authenticated `/api/audit-events` route or:

```sh
DATABASE_URL=postgresql://... ./scripts/audit-search.sh "budget exceeded" 50
DATABASE_URL=postgresql://... LANTERN_AUDIT_RETENTION_DAYS=180 ./scripts/audit-retention.sh
```

The worker performs the configured retention pass at startup and every 24
hours. Monitor `audit.retention.failed`, `audit.write_failed`, process-fatal,
HTTP 5xx, dead-letter, queue warning, model failure, and publication failure
event types. PostgreSQL audit search complements operational logs; it does not
replace them, so database outages remain diagnosable.

Lantern exposes Prometheus metrics separately from its public HTTP and health
ports. Keep `LANTERN_METRICS_HOST=127.0.0.1`, use port `9464` for the API and
`LANTERN_WORKER_METRICS_PORT=9465` for the worker, and let a local collector
scrape both. To export traces, set `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` in the
server and worker environment files to the collector's OTLP/HTTP `/v1/traces`
endpoint. Do not expose either metrics port through Nginx.

Terminal run failures, external-action reconciliation gaps, and memory
projection failures create `operational_alerts`. Repeated delivery attempts
upsert one fingerprint and increment its occurrence count, while `audit_events`
retains the event history. Payload displays the open alert state alongside the
run or application needed for investigation.

## Backup and restore

Create an age identity on a separate trusted machine and put only its public
recipient in `/etc/lantern/backup.env` as
`LANTERN_BACKUP_AGE_RECIPIENT`. The file also contains the migrator URLs for
`DATABASE_URL` and `PAYLOAD_DATABASE_URL`, `LANTERN_BACKUP_S3_URI`, and optional
local retention settings. Keep the private identity outside the application
environment and restrict it to the recovery operator.

Enable `lantern-backup.timer`. The job validates both custom-format dumps. The
Lantern dump includes the integral Mnemon schema; there is no separate Mnemon
database or credential. The job writes an internal manifest with plaintext
digests and recovery order, encrypts the complete bundle with age, and uploads
the encrypted artifact followed by its SHA-256 completion marker.
Only encrypted artifacts are retained locally. Bucket encryption, object
locking/versioning, access logging, and lifecycle retention remain independent
defense-in-depth controls.

For a drill, create two empty disposable databases whose names contain
`restore` or `drill`. Copy the encrypted artifact, its adjacent `.sha256` file,
and the age identity to paths readable only by the recovery operator. Configure
`/etc/lantern/recovery.env`:

```sh
LANTERN_RESTORE_CONTROL_DATABASE_URL=postgresql://.../lantern_restore_202609
LANTERN_RESTORE_PAYLOAD_DATABASE_URL=postgresql://.../payload_restore_202609
LANTERN_RESTORE_ARTIFACT=/var/lib/lantern/backups/lantern-backup-....tar.age
LANTERN_BACKUP_AGE_IDENTITY=/run/credentials/lantern-backup-identity
```

After building the release artifacts, run
`systemctl start lantern-recovery-drill.service` and inspect its journal. The
service verifies the encrypted and plaintext digests, restores Lantern
(including Mnemon) before Payload, moves expired external-action leases to
`reconciling`, reconciles each Mnemon namespace from authoritative memory, and
fails if projection work is pending or dead-lettered. It never accepts an
ordinary production database name. Remove the disposable databases after
recording the drill evidence.

Worker termination may leave a run marked `running`; pg-boss redelivery now
resumes that row as a new attempt. An expired external-action lease is never
blindly retried because the provider may already have applied it: startup moves
it to manual reconciliation while leaving `succeeded` actions terminal. After
the cause is corrected, an operator can recover a genuine dead-letter GA4,
Search Console or store-report collection run with:

```sh
DATABASE_URL=postgresql://lantern_migrator:...@127.0.0.1:5432/lantern \
  node scripts/replay-agent-run.mjs --yes \
    --company COMPANY_UUID --application APPLICATION_UUID --run RUN_UUID \
    --actor OPERATOR_ID --reason 'Read-only provider configuration repaired'
```

The recovery verifies company/application scope and read-only capability under a
run lock. Failed envelopes use pg-boss retry; completed envelopes are replaced
using pg-boss delete/send with the same ID. Queue work, run state and operator
audit commit in one transaction; failure rolls everything back. Prior output,
error, failure messages and accounting are retained. Concurrent recovery admits
only one request. Missing, active or cancelled envelopes, healthy runs, model
work and external mutations are refused. This is an explicit recovery command,
not automatic retry or permission to bypass current runtime controls. No
dashboard replay command is added by this slice.

## Service hardening

The supplied units use a dedicated user, loopback binding, read-only system paths, protected home directories, private temporary storage, explicit writable paths, restart limits, and environment files outside the release. The host site is `lantern.example.com`. Product hostnames are not part of this Nginx site.
