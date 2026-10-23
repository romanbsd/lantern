# Operational pilot launch plan

This runbook defines the shortest safe path from a fresh checkout to using
Lantern for a supervised, evidence-driven application-growth loop. It starts
locally with Docker Compose, uses Mycologist as the first pilot, and postpones
autonomous external mutations until the read and decision paths are proven.

Lantern is ready for a supervised operational pilot. It is not yet production
proven as a fully autonomous company. Keep a human in the approval and
publication loop throughout this plan.

## Current delivery checkpoint (2026-10-12)

L00-S02b's latest [rebuilt-CMS completion](pilot-evidence/l00-s02-supervised-mycologist-pilot.md#rebuilt-cms-completion--2026-09-29)
closed the signed-in **local** pilot, including a persisted budget audit, checked
connection health, a market observation and linked opportunity/hypothesis/defer
decision. The September 28 account below is historical context, superseded by
that closeout—not a current missing-audit or login blocker. It does not attest
to today's running deployment or close G2. See [current progress](project-progress.md)
for the fixed delivery targets and live-proof boundaries.

### Historical first drill (2026-09-28)

[L00-S01](parallel-slice-l00-s01-payload-schema-readiness.md) is merged. The
CMS applies the reviewed Payload migration before start, with
`PAYLOAD_DB_PUSH=false`, and readiness is `GET /internal/readyz` inside the CMS
container. A public gateway request to that path is an nginx 404.

The [L00-S02](pilot-evidence/l00-s02-supervised-mycologist-pilot.md) drill on
checkout `0ef7e76` used Compose project `lantern-l00-s02-pilot` and public port 18082. An operator signed in, set Mycologist's ceiling to $5, left model,
external, and publishing controls off, collected one public US App Store market
map for "mushroom growing", and recorded an opportunity and a falsifiable
hypothesis from that observation. The Eve fleet was healthy. One researcher
turn then settled at 8298 micros ($0.00830) and cited that observation: the
US map for "mushroom growing" is coverage-limited at 200. An earlier turn
settled at 8520 micros without a finding because the prompt omitted the map.
The budget-ceiling write persisted, and its audit row did not. Do not
treat this drill as a passed pilot or as a measured outcome.

Accept a first operator only after CMS `/internal/readyz` returns 200, a
signed-in session loads the portfolio, and the browser origin matches
`PAYLOAD_SERVER_URL`. Recheck current secrets and reviewed model prices before
any model-backed Eve work. The September 27 `relation "users" does not exist`
failure is superseded by the L00-S01 migration.

The Mnemon core extraction merged in `7f169c4`. It changes database
initialization and requires pgvector. Before updating a live database, verify
the current checkout with real-PostgreSQL migration, role, tenant-isolation,
and rollback tests. The Compose database image includes pgvector; a native VPS
database must provide the extension separately. The
[milestone plan](autonomous-mobile-app-company-milestone-plan.md) tracks the
work and the [VPS guide](VPS_DEPLOYMENT.md) covers deployment.

Use the repository's pinned pnpm 12.6.0 for release preparation. That version
is available on the current host; rerun the full quality and production build
on the latest merged checkout before deployment.

The first private pilot can begin once Payload login is working, the model
credential and pricing are reviewed, the current source is built, and one
market collection is verified.
Public VPS operation adds reviewed Payload migrations, HTTPS, restricted
credentials, backup/restore, alerts, and a deployment drill. Autonomous store
or other high-impact external actions have separate evidence gates.

## Know what this pilot proves

The pilot exercises this chain:

```text
market signal -> immutable evidence -> opportunity -> hypothesis
              -> reviewed action -> observed outcome -> learning
```

The pilot proves that an operator can configure one application, run one
bounded agent workflow, preserve its evidence and cost trail, and make the next
decision from the recorded result. It does not prove every optional adapter,
production recovery procedure, or autonomous write path.

The following capabilities are already suitable for the pilot:

- application-scoped configuration, budgets, controls, schedules, and runs;
- immutable evidence and linked opportunity, hypothesis, experiment, outcome,
  and learning records;
- Payload operator views and authenticated command relay;
- approval and external-action ledgers;
- the pg-boss worker path and Eve role fleet;
- public App Store market research through `app-market-mcp`;
- optional read-side analytics, store, feedback, and support adapters.

Keep these capabilities out of the initial critical path:

- automated store publication or release promotion;
- autonomous Chatwoot replies;
- paid-media activation;
- autonomous GrowthBook mutations;
- OpenSoul or the XMPP bridge;
- Daytona coding agents;
- finance and engineering automation;
- OIDC and public multi-user onboarding;
- S3 storage when pilot artifacts remain within the PostgreSQL inline limit.

## Start the local stack

### Prepare the host

Install these prerequisites:

- Docker with Compose v2;
- enough local capacity to build the Node, Python, Payload, and Eve images;
- an OpenAI API key if the pilot will execute model-backed runs.

Clone submodules and create the local environment file:

```sh
git submodule update --init --recursive
cp .env.compose.example .env.compose
```

Do not commit `.env.compose`. Replace every placeholder secret with a unique
local value. At minimum, review these settings before starting the stack:

| Setting                           | Required action                                                |
| --------------------------------- | -------------------------------------------------------------- |
| `LANTERN_MIGRATOR_DB_PASSWORD`    | Set a unique URL-safe password.                                |
| `LANTERN_API_DB_PASSWORD`         | Set a different URL-safe password.                             |
| `LANTERN_WORKER_DB_PASSWORD`      | Set a different URL-safe password.                             |
| `LANTERN_DASHBOARD_DB_PASSWORD`   | Set a different URL-safe password.                             |
| `PAYLOAD_DB_PASSWORD`             | Set a different URL-safe password.                             |
| `BETTER_AUTH_SECRET`              | Replace the development placeholder.                           |
| `PAYLOAD_SECRET`                  | Replace the development placeholder.                           |
| `LANTERN_CMS_COMMAND_SECRET`      | Replace the development placeholder.                           |
| `LANTERN_OPENSOUL_SIGNING_SECRET` | Replace the placeholder even though OpenSoul remains disabled. |
| `OPENAI_API_KEY`                  | Set the key only when model-backed runs will be exercised.     |

The example environment deliberately contains nominal model prices. Replace
all four values with reviewed prices before allowing model-backed actions:

```text
LANTERN_OPENAI_INPUT_MICROS_PER_MILLION_TOKENS
LANTERN_OPENAI_OUTPUT_MICROS_PER_MILLION_TOKENS
LANTERN_OPENAI_LARGE_INPUT_MICROS_PER_MILLION_TOKENS
LANTERN_OPENAI_LARGE_OUTPUT_MICROS_PER_MILLION_TOKENS
```

Routine work defaults to `gpt-6-luna`; complicated reasoning work defaults to
`gpt-6.1-sol`. Override the model variables only when the deployed provider offers
the configured model and the price values match it.

### Launch and inspect the services

Start the complete local stack:

```sh
./scripts/docker-local.sh
```

The script validates Compose configuration, builds images, starts the
databases and services, waits for their health checks, and exposes the operator
shell at <http://localhost:8080/> by default.

Inspect service state and logs with:

```sh
./scripts/docker-local.sh status
./scripts/docker-local.sh logs
```

To follow one service, pass its Compose service name:

```sh
./scripts/docker-local.sh logs worker
```

Stop the stack without deleting its named database volumes:

```sh
./scripts/docker-local.sh down
```

If the launch fails before a container starts, first run:

```sh
docker version
docker compose version
./scripts/docker-local.sh config
```

The `config` command validates the resolved Compose configuration without
printing it, because the resolved output can contain credentials. Use targeted
service inspection after startup instead of rendering the complete resolved
configuration into a terminal or log.

An installed Docker CLI is not sufficient; the Docker daemon must also be
running.

### Create the first operator

Wait until Compose reports the CMS healthy. That health check calls
`/internal/readyz` inside the CMS container and fails while the Payload
`users` table is missing. The public gateway does not route `/internal/readyz`.

Open <http://localhost:8080/>. An unauthenticated request is redirected to the
Payload login at `/admin`. On an empty Payload database, create the first
operator account and store its password outside the repository. Confirm
`/admin` rendered without a server-side database error before creating the
account.

Confirm that the dashboard renders applications, agents, runs, approvals,
evidence, opportunities, experiments, and learning views before configuring an
integration.

## Configure the first application

Use **Mycologist** for the first pilot. It is a lower-sensitivity learning
surface than a microdosing application and can produce useful public-market
evidence without customer or health data.

In the operator setup view:

1. Open the Mycologist application.
2. Confirm its name, purpose, public host, store identifiers, primary locale,
   and supported locales.
3. Set its state deliberately; do not activate a public host until the host is
   correct and unique.
4. Reduce its monthly ceiling to a pilot amount. A range of USD 5 to USD 20 is
   enough for the first model-backed exercises.
5. Keep external publishing, release promotion, paid media, and other
   consequential mutations disabled.
6. Enable model-backed actions only after the model prices in `.env.compose`
   have been reviewed.

Every configuration, budget, credential reference, run, evidence record, and
external action must remain explicitly scoped to Mycologist. Do not create a
portfolio-scoped shortcut for the pilot.

## Verify the agent fleet

The local stack runs one RunWisp supervisor for the Eve roles. Payload displays
desired state and relays commands, but Lantern PostgreSQL remains the fleet
source of truth and RunWisp owns process lifecycle.

Verify that the expected roles are present and healthy:

- director;
- researcher;
- growth analyst;
- ASO release manager;
- content strategist;
- creative producer;
- quality and compliance editor;
- lifecycle manager.

Do not proceed to a model-backed workflow if the responsible role is unhealthy,
the worker cannot reach it, or its configured model pricing is unknown. Use the
operator Agents view for normal inspection and the `eve-fleet` recovery CLI for
diagnostics; see [Eve fleet operations](eve-fleet-operations.md).

## Run the first useful workflow

### Collect public market evidence

Start with `app-market-mcp`. It uses public Apple market data, requires no
store credential, and is a safer first integration than a write-capable store
adapter.

Create the application-scoped connection in **Mycologist → Setup →
Connections → Provider connections**:

1. Set **Provider** to `app-market-mcp`. The form fills **Display name** with
   `Public Apple market`, **Account identity** with the pinned public-market
   identity, and leaves **Secret reference** empty.
2. Leave **Portfolio scope** off and click **Create connection**.
3. In **Public App Store market map**, select that connection, enter one
   keyword, leave **Storefront country** as `US`, and click **Collect market
   map**.

The recurring **App Store market scan plan** is optional for the first manual
collection. Install it only after the product pack has the real Apple app ID
and the operator can provide the real numeric Studio Apple ID; do not invent
either identifier to satisfy the form.

Run a bounded Mycologist market scan using terms such as:

- `mushroom growing`;
- `mushroom cultivation`;
- `grow mushrooms`;
- `oyster mushroom growing`;
- `mushroom grow log`.

Request a narrow result: identify competitors, search-position patterns,
publisher concentration, and one falsifiable opportunity. Lantern should
normalize the result as application-scoped evidence rather than treating the
adapter's local files as authoritative history.

### Turn evidence into a decision

For the first result, require the operator to verify that:

1. the evidence record has source, observation time, application scope, and a
   retained raw artifact or digest;
2. the opportunity cites the evidence instead of restating an unsupported
   model claim;
3. the hypothesis names a change, target audience, expected metric direction,
   time window, assumptions, and failure condition;
4. the proposed action remains inside the application budget and current
   capability policy;
5. any external mutation creates an exact preview and approval request rather
   than executing immediately.

For the first week, publication may remain manual. Record the reviewed intent
and resulting external state in Lantern even when a human performs the final
action outside Lantern.

### Close the first learning loop

Use this supervised sequence:

1. collect one public market scan;
2. record first-party or store feedback only through an established redaction
   and evidence path;
3. validate one repeated product or support signal;
4. rank the resulting opportunities;
5. select one falsifiable hypothesis;
6. draft an experiment or content asset;
7. review it for accuracy, policy, and application fit;
8. publish manually if an external action is needed;
9. collect an attributable metric observation;
10. record an explicit stop, continue, revise, or scale decision.

The first loop is successful when its records answer: what did we believe, why
did we act, what happened, what did we learn, and did the next decision change?

## Add integrations gradually

Add one read-only integration at a time, prove its application binding and
failure behavior, and only then schedule it. A practical order is:

1. PostHog aggregate observations;
2. Google Play reviews and reporting;
3. Google Search Console;
4. Google Analytics 4;
5. Chatwoot passive support evidence;
6. GrowthBook measurement reads;
7. approval-gated store publishing.

For each adapter, distinguish these maturity levels:

```text
designed -> implemented -> tested -> real-service tested
         -> end-to-end exercised -> production proven
```

A passing fixture, recorded HTTP session, unit test, or provider health check
does not by itself prove the scheduled end-to-end path.

Jev is a later, optional semantic-judgment enhancement, starting with
read-only citation review. Its [opportunity and fallback plan](typesafe-judgment-opportunities.md)
keeps deterministic checks, bounded LLM or heuristic fallback, and human
review available when the service fails or produces a suspect answer. Jev is
not needed to start the supervised pilot.

## Promote the pilot to a Linux VPS

Do not expose the development Compose stack directly to the internet. Use the
native Ubuntu 24.04 deployment in [VPS deployment](VPS_DEPLOYMENT.md) when the
local workflow is repeatable.

Before public exposure:

- run the server, worker, CMS, and single RunWisp supervisor as unprivileged
  systemd services;
- use an external PostgreSQL instance with separate migrator, API, worker,
  dashboard, and Payload roles;
- terminate HTTPS through Nginx and keep internal ports on loopback;
- store secrets in root-owned files or systemd credentials, never in the
  repository or generated fleet configuration;
- run `./scripts/migrate-payload.sh` after the database backup and before
  starting `lantern-cms.service`; keep `PAYLOAD_DB_PUSH=false` and
  `NODE_ENV=production`;
- run checksum-protected Lantern migrations before restarting services;
- configure backups and complete at least one restore drill;
- send structured service logs to journald and configure actionable alerts;
- expose provider credentials only to the worker that needs them;
- perform one authenticated read and one read-only provider canary;
- document the release rollback and database-restoration decision.

The VPS launch does not require all optional integrations. It does require
recoverable authoritative state, protected credentials, a healthy worker and
agent fleet, and an operator-visible audit trail.

## Use objective pilot exit criteria

The pilot is ready to become a continuously operated internal service when all
of these statements are true:

- a fresh operator can start the stack by following this document;
- the first operator can sign in and inspect all core read models;
- Mycologist has a reviewed product profile, controls, and low spending cap;
- all required Eve roles are healthy and one bounded run completes;
- one market observation becomes immutable evidence;
- one evidence-linked opportunity and hypothesis are recorded;
- actual or estimated model cost settles against Mycologist's budget;
- cancellation, failure, and retry state remain visible to the operator;
- one outcome and learning record close the loop;
- logs contain correlation identifiers without secrets or sensitive content;
- backup, restart, and rollback procedures have been exercised before public
  VPS exposure.

Record every point of friction during the pilot. Fix failures that block the
loop, compromise an invariant, or make recovery ambiguous before adding more
autonomous behavior.

## Maintain the launch path

On a fresh checkout, install dependencies and build packages before treating a
quality failure as a product defect:

```sh
pnpm install --frozen-lockfile
PAYLOAD_DATABASE_URL=postgresql://build:build@127.0.0.1/build \
LANTERN_DATABASE_URL=postgresql://build:build@127.0.0.1/build \
PAYLOAD_SECRET=build-only-placeholder-value-32-characters \
LANTERN_CMS_COMMAND_SECRET=build-only-command-value-32-characters \
pnpm build
./scripts/quality.sh
```

Those build-only values are deliberately non-secret and are not used to
connect to PostgreSQL. The local Compose services receive their real runtime
URLs and secrets from `.env.compose`.

Some package checks consume generated declaration files from dependent local
packages. A stale or absent `dist` tree can therefore fail a check even when
the source is valid. The operational-pilot follow-up should make the bootstrap
and quality path deterministic on a clean checkout, then exercise this runbook
against a running Docker daemon.

The signed-in first-use drill closed its local pilot acceptance in `4fede2e`.
The [pilot evidence](pilot-evidence/l00-s02-supervised-mycologist-pilot.md)
remains the source for what was actually exercised. Do not promote that local
drill to G2 or VPS proof. The next operational gate is the native host
[G2 preflight and live drill](g2-production-proofing.md).
