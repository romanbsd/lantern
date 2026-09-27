# L00-S01 — Payload schema bootstrap and operator readiness

Status: ready for an independent agent on `master` after `ee1bad2`.
This is the next launch-enabling slice. It does not depend on the merged
M03-S01a application-profile refinement, M14-S03a GrowthBook action service,
or the modified `vendor/mcp-factory` submodule.

## Outcome

A fresh installation applies a reviewed Payload PostgreSQL migration before
the CMS accepts traffic. The CMS reports ready only when its database-backed
operator path is usable. The first operator can create an account, sign in,
and load a dashboard view with `PAYLOAD_DB_PUSH=false`.

This repairs a concrete September 27 failure: all seven Compose services were
healthy and `/admin` returned HTTP 200, but CMS rendering logged
`relation "users" does not exist`; the Payload database had no application
tables. The CMS image sets `NODE_ENV=production`, while the Compose example
sets `PAYLOAD_DB_PUSH=true`. Payload documents Postgres push as a development
workflow and migrations as the deployment workflow. Treat the exact cause as
an inference until the new fresh-database test reproduces and fixes it.

## Ownership and collision boundary

Use a separate branch or worktree from the current `master`. The agent owns:

```sh
git worktree add ../lantern-l00-s01 -b feat/l00-s01-payload-schema-readiness master
```

Use a different worktree path if that name already exists; do not reset an
existing worktree or branch.

| Path                                                                             | Responsibility                                                           |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `apps/cms/payload.config.ts`, `apps/cms/src/migrations/**`                       | Reviewed Payload schema migrations and explicit migration configuration. |
| `apps/cms/src/app/internal/readyz/**`, `apps/cms/test/**`                        | Database-backed CMS readiness and behavior tests.                        |
| `apps/cms/package.json`, `scripts/migrate-payload.sh`, `scripts/package-cms.sh`  | A reproducible migration command included in release artifacts.          |
| `Dockerfile`, `docker-compose.yml`, `.env.compose.example`, `.env.example`       | One-shot migration before CMS and a readiness-based health check.        |
| `docs/VPS_DEPLOYMENT.md`, `docs/operational-pilot-launch-plan.md`, this document | Native release order, first-operator acceptance, and verified outcome.   |

Change only the listed paths and directly related test fixtures. Do not edit
Lantern domain migrations, budgets, authentication policy, GrowthBook actions,
onboarding contracts, Eve/RunWisp, or `vendor/mcp-factory`. The submodule is
modified in the shared worktree; preserve it exactly. Coordinate any required
shared package-lock change before making it.

## Implement the schema path

1. Generate an initial Payload migration from the current collections against
   a **disposable empty database** with push disabled. Review the generated
   SQL and commit the migration plus its index. Do not generate from the
   existing push-synced local volume: that can produce an empty baseline.
2. Add `./scripts/migrate-payload.sh` as a noninteractive, one-shot command
   using `PAYLOAD_DATABASE_URL` or `PAYLOAD_DATABASE_URL_FILE`. It must invoke
   the installed Payload migration machinery, fail nonzero on error, and log
   migration names/status without printing the connection string or secrets.
   A rerun must be safe and report no pending migrations.
3. Package the config, migration files, runner, and required dependencies in
   the production image. Add a Compose `payload-migrate` job that waits for
   `payload-db`; make `cms` depend on its successful completion. Run Lantern's
   own migrations and role provisioning in their existing order.
4. Set the deployed CMS path to `PAYLOAD_DB_PUSH=false` and remove any claim
   that a production Next standalone container can bootstrap its schema with
   development push. Keep local source development ergonomics explicit, but
   never mix push and migrations against the same persistent database without
   an operator-reviewed baseline procedure.
5. For native Linux, run the same migration command after backup and before
   `lantern-cms.service` starts the new release. A migration failure must stop
   deployment rather than serve a partially initialized admin. Document how
   to handle an existing push-synced database without dropping its data.

Use Payload's [official migration workflow](https://payloadcms.com/docs/database/migrations)
and the repository's installed Payload version. Pin generated output to the
reviewed schema and do not copy migration SQL from an unrelated Payload
version.

## Make readiness reflect the operator path

Add a minimal Node-runtime `GET /internal/readyz` route in the CMS. It should
perform a bounded read through the configured Payload database connection
that fails if the required operator tables or columns are missing; return 503
on failure and 200 only after the check succeeds. The response contains no
SQL, credentials, user records, or provider data. Avoid a separate connection
or duplicated secret resolver when the existing Payload adapter can do the
check. Do not expose this path through the public Nginx gateway.

Change the CMS Docker health check from the root page to this endpoint.
Verify that a healthy process with an empty or partially migrated database is
unhealthy, while a migrated database is healthy. A response from `/admin`
alone is insufficient because its HTTP status can remain 200 while server
rendering fails.

## Test the production path

Use a disposable Compose project or test database; do not reset, remove
volumes from, or run migration experiments against the existing
`lantern-local` stack.

The tests and manual drill must prove:

1. Fresh PostgreSQL + `PAYLOAD_DB_PUSH=false` + production CMS image: the
   migration job creates the user and content tables, exits successfully,
   CMS becomes healthy, `/admin` renders without a database error, and a
   first operator can sign in and load a database-backed view.
2. An empty or failed migration leaves CMS unhealthy and the public gateway
   unready. The readiness response does not reveal the database error text.
3. Re-running the migration preserves an existing operator and content row;
   no `migrate:fresh`, reset, drop, or automatic destructive retry is used.
4. Existing push-synced data follows an explicit backup/baseline procedure;
   the job never silently drops or rebuilds it.
5. The public gateway cannot route `/internal/readyz`, and startup or failure
   logs contain no database password or operator data.

Run focused CMS/migration tests, `./scripts/typecheck.sh`,
`./scripts/quality.sh`, a production build, and the disposable PostgreSQL
drill. Run `ocr review` with repository defaults after the slice and address
findings; do not override its configured provider or model. Record exact
commands, image IDs, database provenance, and pass/fail results in this file.

## Definition of done

- Reviewed migration files and the one-shot runner are included in native and
  Docker release artifacts.
- Compose and native launch use the same migration semantics before CMS
  startup; production does not depend on `push`.
- Database-backed readiness detects the previously observed missing-table
  state and gates the CMS health check.
- A first-operator login and authenticated dashboard read are exercised on a
  fresh disposable production-shaped stack.
- Existing data survives migration reruns, and failure is visible without
  leaking secrets.
- The agent commits only owned files, reports the commit and test evidence,
  and leaves `vendor/mcp-factory` and other concurrent work untouched.
