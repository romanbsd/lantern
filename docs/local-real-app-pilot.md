# Run the real-app pilot on this Mac

This is the primary runbook for Roman's private Docker Compose pilot, not a
public SaaS deployment or VPS certification. Start Mycologist, then Spore. The
approved pilot allowance is **USD 20 per application**. Use USD 40 as the proposed
aggregate workspace ceiling for these two applications, not an additional budget.
The user explicitly chose **prepare everything, but wait before any external API
calls**. Do not collect even public store data, test provider credentials, embed
memory remotely, run models, or enable schedules until launch is approved.

## What is already available, and what this preparation adds

The accepted SaaS integration at `d0785d55` provides private account workspaces,
application ownership, token accounting and workspace/project spending controls.
The operator dashboard is a separate privileged surface; a customer account is
not a staff account. Billing and guided onboarding remain deferred. The existing
Compose stack includes operational PostgreSQL/pgvector, a separate Payload
database, migrations/role provisioning, API, worker, one RunWisp supervisor with
eight Eve roles, CMS and gateway. This pilot does not replace those services.

| Need                              | Existing seam / pilot preparation                                                                    | Boundary                                                                                      |
| --------------------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Private reproducible startup      | `scripts/docker-local.sh`; exclusive random-secret initialization in `scripts/pilot-local.mjs`       | Gateway binds only `127.0.0.1`; no Docker socket exposed to web apps                          |
| Credential/configuration mistakes | Offline `doctor`, sanitized reason codes, owner-only env file                                        | Presence is not provider validity; numeric prices still require review                        |
| Infrastructure visibility         | Authenticated `/operations`, fresh API/worker/queue probes, 15-second visible-tab refresh            | No provider calls, automatic retries or permanent coding agent                                |
| Business failures and spend       | Portfolio attention queue, application views, approvals, fleet/session controls and recovery ledgers | Missing evidence or usage stays unknown, not successful                                       |
| Restart recovery                  | Persistent DB/Eve volumes, pg-boss, service restart policies and bounded local health check          | Docker does not automatically restart a merely unhealthy process                              |
| Investigation                     | Rotated JSON service logs plus durable PostgreSQL audit and run records                              | Raw infrastructure logs remain CLI-only; do not expose them or the Docker socket in a browser |
| Safe external work                | Existing admission, budgets, intent/preview/approval and provider outcome ledgers                    | Keep paused until explicit launch approval; never replay ambiguous writes                     |

The earlier [operational pilot plan](operational-pilot-launch-plan.md) remains
useful for learning-loop details. Its historical local drill and the SaaS
fixture evidence are not current real-provider proof. No new public registration,
SMTP, OIDC, payment system, XMPP deployment, or autonomous publication is required
for this private pilot.

## 1. Prepare the private environment once

Run from the repository root. Node 26, the pinned pnpm, Docker Desktop and Compose
v2 must be available. Docker Desktop must remain running; prevent Mac sleep for
the planned observation window. macOS restarting or sleeping interrupts the
pilot—this is not a high-availability production host.

Use one dedicated Compose project and env file throughout:

```sh
export LANTERN_COMPOSE_PROJECT=lantern-pilot
export LANTERN_COMPOSE_ENV_FILE=.env.pilot
./scripts/docker-local.sh init
./scripts/docker-local.sh doctor
```

`init` refuses to overwrite any existing target, creates it with mode `0600`, and
generates independent URL-safe DB/auth secrets. It imports only
`OPENAI_API_KEY` from the invoking environment. An explicit `--source-env .env`
can import that single key from an ignored source file instead; it does not copy
UNIFAPI, SMTP, billing or other credentials. Obtain the user's credential-copy
approval first. Neither operation contacts a provider. On a shell where that key
is unset, initialization leaves it blank and doctor reports it missing.

Node 26 consumes a `--env-file` argument itself; the standalone helper deliberately
uses `--config` instead:

```sh
node scripts/pilot-local.mjs doctor --config .env.pilot
```

Set `LANTERN_HTTP_PORT`, `LANTERN_PUBLIC_URL`, and `PAYLOAD_SERVER_URL` consistently
if 8080 is occupied, for example port 18080 and both URLs
`http://localhost:18080`. Use a secret editor, not commands which print the
complete file. Keep `LANTERN_SIGNUP_ENABLED=false`. Never run bare
`docker compose config` in captured logs: it renders resolved secrets. The wrapper's
`config` command uses `--quiet`.

The four `*_MICROS_PER_MILLION_TOKENS` fields in the example are intentionally
nominal (`1`), not billing prices. Doctor refuses those values. Before paid
execution, review the provider's current standard input/output rates for the
configured `gpt-6-luna` and `gpt-6.1-sol` (or explicit overrides), convert dollars per
million tokens to integer micro-dollars per million tokens, and record the
source/date in the private launch receipt. Do not silently substitute a model or
claim exact billed spend from estimates. No pricing lookup calls a model.

Configuration-ready, infrastructure-ready, provider-tested and authorized-to-run
are different states. A doctor exit code of 2 is an explicit configuration blocker;
even exit 0 does not authorize a call.

The user-selected defaults are `gpt-6-luna` for most tasks and `gpt-6.1-sol`
for complicated reasoning. Official model pages reviewed on 2026-10-23 list
standard short-context input/output rates of USD 0.10/0.50 per million for
[Luna](https://developers.openai.com/api/docs/models/gpt-6-luna), and USD 2/10 for
[Sol](https://developers.openai.com/api/docs/models/gpt-6.1-sol). Both have a
1.25x cache-write input rate and higher prices for long context/service tiers.
For this pilot's existing aggregate-token accounting, use conservative input
rates of `125000` / `2500000` micros per million and output rates `500000` /
`10000000`. These intentionally do not claim exact invoices or cache discounts.
Keep the existing maximum input at 100,000 tokens, below the 272K long-context
threshold, and use standard/global processing only. Review rates again for
another tier, region, context limit or model override; never use these estimates
as a guarantee of the provider's final bill. Credential/model access remains
unverified until the user authorizes a real call.

## 2. Start and check infrastructure without provider work

```sh
./scripts/docker-local.sh config
./scripts/docker-local.sh up
./scripts/docker-local.sh status
./scripts/docker-local.sh check
```

Startup builds the current source, runs migrations/provisioning in order and
waits for service health (bounded to 300 seconds after startup). Build dependency
downloads are not pilot-provider execution. `check` probes API/database,
worker/queue/database, CMS operator schema and all eight loopback Eve HTTP health
endpoints; it never runs a turn or collector. Do not work around failed migrations
with `PAYLOAD_DB_PUSH=true` or by deleting database volumes.

On an empty Payload database, open `http://localhost:8080/admin` and create the
first staff operator, storing its password in a password manager. This one-time
identity action is intentional; no shared/default staff password is shipped.
Then open `http://localhost:8080/operations`, `/`, `/agents`, and `/applications`.
Verify actual signed-in rendering, not merely an HTTP health status.

## 3. Configure the real applications without triggering collection

Use the existing seeded Mycologist and Spore records, not duplicate customer
applications. Confirm their company ownership in the authoritative DB/UI. A new
customer-created workspace remains paused and zero-funded; use the audited
[workspace operations](saas-operations.md#review-and-activate-a-workspace) only
when that separate workspace is intentionally used.

For each application's **Setup** view:

1. Confirm actual app name, website, store package/bundle and numeric Apple app
   identifiers, locales, audiences and allowed claims. Blank identifiers remain
   blank: do not substitute a competitor or fabricate an ID to satisfy readiness.
2. Set the application monthly ceiling to `20000000` micros (USD 20). Keep
   model, external and publishing controls **off**. A ceiling is not permission
   to spend. This is a monthly enforcement limit, not a new charge per run.
3. Leave existing schedules paused and do not create active recurring scans.
   Stop if this supposedly fresh project already contains jobs or live controls;
   investigate state rather than resetting or assuming safe defaults.
4. Review the product pack's privacy/content policies. Spore must not ingest
   journals, exact doses, clinical data or efficacy claims. Mycologist must stay
   within legal culinary/gourmet growing, excluding controlled-species guidance.
5. Prepare connection records with explicit application scope, correct account
   identity and a reference to its server-managed secret. Do **not** click
   health-check, collect, run-now, or provider preview while preparation-only.

| Integration           | Credential placement / identity to confirm                                                                                                | First permitted action after launch approval                             |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| OpenAI / Eve          | `OPENAI_API_KEY` only in RunWisp/Eve environment; reviewed model and prices                                                               | One bounded researcher turn; retain result and token/cost trail          |
| Public Apple market   | `app-market-mcp` connection, no secret; country US and real app/studio IDs when needed                                                    | One market map, not a recurring full scan                                |
| Google Play           | `LANTERN_GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` (and separate export credential when used), actual Android package and least-privilege account | One scoped reporting/review collection; no edit/upload/release           |
| App Store Connect     | `LANTERN_APP_STORE_CONNECT_API_KEY_JSON`, reviewed key/team/app mapping                                                                   | One read-side collection; metadata writes remain disabled                |
| GA4                   | `LANTERN_GA4_SERVICE_ACCOUNT_JSON`, real property ID and read-only access                                                                 | One complete, closed reporting window with sensitive properties excluded |
| Search Console        | `LANTERN_SEARCH_CONSOLE_SERVICE_ACCOUNT_JSON`, matching site URL                                                                          | One read-only collection                                                 |
| PostHog / other tools | Application connection's existing secret reference and explicit dataset/account mapping                                                   | One existing normalized read collector at a time                         |
| Mnemon embeddings     | Existing configured endpoint/protocol/key if deliberately enabled                                                                         | Treat remote embedding as data egress; authorize before sending content  |

Keep optional credentials unset until the corresponding integration is selected.
Store service-account JSON in the ignored env file using valid dotenv quoting;
never paste it into a task, browser-visible config, diagnostic receipt or logs.
Do not assume the coding agent's MCP credentials are inherited by containers.
`UNIFAPI_API_KEY` is optional and must not be imported implicitly: it enables
another billed integration. Workspace and application ceilings both apply where
workspace controls govern admission; do not mistake summed project ceilings for
an actually configured workspace control.

## 4. Launch only after the explicit go-ahead

The launch approval should name: project IDs, USD 20 per-app ceilings, aggregate
ceiling/company mapping, one allowed read collector, one model turn, observation
window, and whether remote embedding is allowed. Publishing, messaging, releases
and paid media remain disabled. Record the approval with the existing audited
configuration/command path—not a raw SQL update or a prompt-only policy.

First use Mycologist. Enable only required read/model controls, run one public
market collection and inspect its immutable evidence/provenance. Then run one
narrow researcher turn citing that evidence. Verify completed output, attribution,
token usage (or explicitly labelled estimate), settled/held spend, and any
proposed deterministic action/memory result. Only after that passes, repeat for
Spore under its stricter policy. Follow the existing runbook's evidence →
opportunity → falsifiable hypothesis → reviewed decision flow. Do not call a
draft recommendation a measured business outcome.

Start recurring work only after manual success. Prefer one low-frequency read
schedule per app, bounded by its existing admission/budget controls. No active
schedule is part of preparation. Approval never authorizes replay of an
executing/ambiguous provider request or automatic resurrection after a pause.

## 5. Monitor and handle incidents

Keep `/operations` and the portfolio command center open. The former rechecks
local infrastructure while visible; it does not cache a green answer or label a
stale timestamp current. `/agents` shows fleet/session details and explicit
operator process controls. Per-application measurement, autonomy/recovery,
economics and learning views provide the domain trail; approvals stay separate.
Raw infrastructure logs are intentionally not streamed to the browser because
they are a broader privilege/privacy boundary than a domain read model.

During an active coding-agent session, the agent can follow bounded service logs,
inspect canonical state, classify failures and prepare fixes. There is no claim
that this chat remains running after it ends. Docker health checks and durable
work continue independently; continuous AI diagnosis would require a separately
authorized host supervisor and code-change/review workflow, not an unrestricted
agent in the production process.

| Signal                         | Safe response                                                                     | Must not do                                               |
| ------------------------------ | --------------------------------------------------------------------------------- | --------------------------------------------------------- |
| API/worker/CMS unavailable     | Read `status`, `check` and targeted logs; identify DB/schema/process failure      | Delete volumes or bypass migrations                       |
| Role unhealthy                 | Inspect `/agents` and role logs; explicit restart only after checking active work | Automatically replay an Eve turn                          |
| 401/403 or wrong app/account   | Pause affected collection; fix identity/reference and re-review scope             | Broaden permissions or use another app's credential       |
| 429/timeout/5xx                | Keep failure visible; inspect existing retry/backoff and provider outcome         | Start a second paid call while first outcome is uncertain |
| Budget exhausted/unknown usage | Pause new admissions; reconcile retained estimates/reservations/outcome           | Reset the ledger, raise caps or label unknown as zero     |
| Bad claims/private data        | Quarantine/stop affected pipeline and inspect provenance                          | Copy raw content into logs or cross-app memory            |

Use `./scripts/docker-local.sh logs worker` (or `server`, `cms`, `runwisp`) for
the last 100 lines plus a live tail. Rotated logs are operational evidence, not
the durable outcome ledger. Summaries should name app/run/connection IDs, failure
codes, held/settled exposure and next action—not credentials or raw bodies.

## 6. Pause, recover and preserve data

### Capture a safe diagnostic snapshot

When a page fails, note the application/run/request IDs and the time, then capture
container metadata without exporting raw logs or secrets. This works even if CMS
is unavailable. Run from the accepted source checkout:

```sh
install -d -m 700 .lantern-dev/pilot-diagnostics
node scripts/pilot-diagnostics.mjs \
  --project lantern-pilot --config /Users/roman/projects/lantern/.env.pilot \
  --output ".lantern-dev/pilot-diagnostics/snapshot-$(date -u +%Y%m%dT%H%M%SZ).json"
```

The target directory must be private; existing files and symlinks are refused.
The receipt records source HEAD separately from immutable running image IDs,
service health/state and restart counts. It does not establish which source built
an old image, verify provider credentials, or authorize work. Missing/unhealthy
services and failed/malformed Docker output produce an incomplete receipt and
nonzero exit, not a green result. Only allowlisted metadata and fixed error codes
are retained. Keep raw service logs local and share only a sanitized incident
summary. The web interface must never receive a Docker socket or env-file dump.

### Apply a small CMS-only patch

First pause affected admission/schedules and preserve unknown provider outcomes.
Capture the diagnostic receipt and encrypted backup below. Record the previous
CMS image ID before rebuilding. After source tests and committed review pass:

```sh
./scripts/docker-local.sh rebuild-cms
./scripts/docker-local.sh check
```

This builds CMS before changing its container, recreates only CMS with `--no-deps`,
then restarts/waits for the gateway so nginx resolves the current CMS address.
It does not run migrations/provisioning, restart Eve/workers/databases, or change
application controls. It is only for database-compatible CMS-only changes, not
shared API/contracts, schema or fleet changes. Any failure stops subsequent steps;
a failed build leaves existing containers alone, while a failed recreation can
leave CMS unavailable. Admission stays paused. Test signed-in `/applications`,
Setup, `/operations`, reload and direct navigation before resuming.

For a database-compatible code-only patch affecting the server, worker, or CMS,
use `./scripts/docker-local.sh rebuild-code server worker cms` with only the
changed service names (for example, `rebuild-code worker`). It validates the
allowlist, builds selected images before recreating containers with `--no-deps`,
refreshes nginx when server or CMS changed, and runs local health checks. It
does not migrate, provision, restart RunWisp, or authorize provider calls.
Pause affected admissions first and preserve ambiguous provider outcomes.
Use the full `up`/migration path instead for schema, startup dependency, fleet,
environment, or Compose changes; this shortcut cannot establish those changes
are compatible or production-ready.

Server/worker images use `scripts/build.sh --runtime-only`: compiled packages,
tool adapters, and fleet seed validation. Eve bundles and Next/Payload builds
run in the separate full-build stage consumed by RunWisp and CMS. Python tool
dependencies are cached independently of application source. The default
`scripts/build.sh` still builds the complete application.

For rollback, use the exact previously captured local CMS image digest in a
private, reviewed Compose override (`services.cms.image` set to that digest,
`services.cms.pull_policy: never`). Apply the main Compose file plus that override
using the same project/env, `up --no-deps --no-build -d --wait --wait-timeout 300 cms`,
then restart/wait for the gateway and rerun checks. Never guess a mutable tag,
automatically revert a DB migration, restore a backup over newer operational data,
or replay an uncertain action. If the old image is missing or schema compatibility
is uncertain, remain paused and investigate. Full runtime changes use the ordered
restart path below after their own validation, not the CMS-only shortcut.

### Record friction and reproduce authentication failures

Create canonical kanban stories for actionable friction with sanitized steps,
expected/actual behavior and acceptance. Verified bugs/crashes take priority:
contain, preserve evidence, fix/test/review, then patch. Do not turn cosmetic
improvements into an interruption of every run. See the
[pre-launch improvement plan](pilot-onboarding-improvement-plan.md).

After sign-in, test an in-app navigation, reload, then a direct application URL
and direct `/operations` URL. A login redirect alone does not prove session loss.
Compare the same browser session and record the safe request ID if present.
Authentication-denial diagnostics expose only static reason codes, boolean header
presence and a bounded fetch-site category; never copy cookies, auth headers or
passwords. Keep Payload CSRF/cookie checks intact. Provider access and permission
to launch remain separate checks.

Pause schedules and disable model/external/publishing controls before maintenance.
For an urgent complete local stop:

```sh
./scripts/docker-local.sh down
```

This stops only the selected Compose project and preserves its named volumes.
Never add `-v`. Stop is not proof an in-flight provider write did not complete;
reconcile the retained action/result before any retry. Restart with `up`, then
`check`, signed-in `/operations`, and inspect held reservations/uncertain work
before reopening admission. For a running stack, use `./scripts/docker-local.sh restart`
then `check`: the ordered command stops runtime dependents before restarting
RunWisp, then waits for health. Do not restart all services concurrently: the
server and worker share RunWisp's network namespace and can fail to rejoin it.
Fleet desired state remains PostgreSQL-owned;
RunWisp supervises processes rather than a second per-role Compose control plane.

Before the first authorized real collection, and before upgrades, preserve both
databases using the Mac Compose helper. Install the maintained `age` utility
(`brew install age`); Docker supplies the matching PostgreSQL tools, so no
database ports or host database URLs are needed.

```sh
export LANTERN_COMPOSE_BACKUP_DIR="$PWD/.lantern-dev/pilot-backups"
export LANTERN_COMPOSE_BACKUP_IDENTITY_FILE="$PWD/.lantern-dev/pilot-secrets/backup-age-identity.txt"
./scripts/compose-backup.sh backup
# Use the exact archive path printed by backup; this never targets the pilot DB.
./scripts/compose-backup.sh rehearse /absolute/path/to/lantern-compose-TIMESTAMP-RANDOM.tar.age
```

The helper creates a private age identity separately from the archive directory
and refuses to overwrite it. Keep that identity recoverable and outside any
copied/synced backup set; without it, archives cannot be decrypted. Never commit
or publish the identity, environment file, or decrypted staging files. Backup
directories are mode 0700 and key/archive files are mode 0600. Existing identity
parents must already be private. Use absolute paths when invoking from a worktree
so cleanup cannot remove the only retained identity.

Rehearsal validates archive members and digests, creates a uniquely named
**disposable Compose project**, starts only its two databases, restores both
dumps, and checks application/user counts against the manifest. It removes only
that generated project's resources after ownership checks; an uncertain ownership
check fails and retains resources for inspection. Source databases are untouched.
This is a database restore drill, not an external-provider recovery test or a
complete disaster-recovery claim: separately preserve `.env.pilot`, release/image
provenance and any required artifact/Eve volumes. The native Linux procedure
remains in [VPS deployment](VPS_DEPLOYMENT.md).

## Acceptance and remaining operator inputs

Preparation is complete only when the committed helper/UI tests and required
integration checks pass, a current-source Compose stack passes local health,
signed-in web monitoring is exercised, restart preserves the same records, and
diagnostics/backup instructions match the deployed process. Record exact source,
image/project, timestamps and sanitized results in an ignored launch receipt.
Fixture-only checks must be labelled as such. Do not close live-provider,
publication or production gates based on this local proof.

The only intended human inputs are: permission to copy the existing provider key,
the one-time staff identity/password, confirmation of actual application/account
IDs and least-privilege credentials, safe custody of the backup identity, and the final
launch go-ahead. No paid/provider call is part of this preparation deliverable.
