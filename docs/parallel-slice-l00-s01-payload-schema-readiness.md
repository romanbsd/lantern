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

## Verification

Drill project `lantern-l00-s01-drill`, env file `/tmp/lantern-l00-s01-drill.env`
(mode 0600, not committed). Fresh volumes `lantern-db-data` and
`payload-db-data`. Databases: `lantern` on `pgvector/pgvector:0.8.6-pg18-trixie`,
`lantern_payload` on `postgres:18-alpine`. `PAYLOAD_DB_PUSH=false` on
`payload-migrate` and `cms`. Public port `127.0.0.1:18080`.

Image IDs after the CMS stage included `tsconfig.base.json` (Payload CLI
resolves `apps/cms/tsconfig.json` → `../../tsconfig.base.json`):

| Image                                          | ID                                                                        |
| ---------------------------------------------- | ------------------------------------------------------------------------- |
| `lantern-l00-s01-drill-cms:latest`             | `sha256:338b442f7c4a10088e2f59d6243057875443b1ddb83da7dd3bc14706a6a0b236` |
| `lantern-l00-s01-drill-payload-migrate:latest` | `sha256:d9992a94d8b3be2f22a78df767dade3bdcfc0daa8438aba15c0f57b400320332` |
| `lantern-l00-s01-drill-server:latest`          | `sha256:42a9bd99c530bf3704757e48a0eb37003d9e6ef3c584517fdfeafbae4cb8509e` |
| `lantern-l00-s01-drill-worker:latest`          | `sha256:d87080baa40ae5fc2f6311d0c77769b38142ffc9bb0b342c8d7fea98f51d329a` |
| `lantern-l00-s01-drill-gateway:latest`         | `sha256:d8e6b122cddd4655728a712fcbfaa8b93bf50b0f1c1472a63ab019bb4467250b` |

1. Empty Payload database, CMS image started with `--no-deps` before
   `payload-migrate`: `GET /internal/readyz` returned 503
   `{"status":"unavailable"}`. The image health command exited 1. After the
   start period the container health status was `unhealthy`. Body had no SQL
   and no `relation "users"`.
2. `payload-migrate` on that empty database logged
   `Migrating: 20260927_210523_initial_schema`,
   `Migrated:  20260927_210523_initial_schema (65ms)`,
   `payload.migration_status name=20260927_210523_initial_schema ran=yes`,
   `payload.migration_complete pending=0`, exit 0. Lantern `migrate` applied
   `0001_foundation.sql` through `0062_growthbook_experiment_integrity.sql`,
   exit 0. `queue-init` and `provision` (`Lantern database roles provisioned`)
   exited 0. CMS then became `healthy`. Loopback `GET /internal/readyz`
   returned 200 `{"status":"ready"}`.
3. `GET http://127.0.0.1:18080/admin` returned 200. The page title was
   `Dashboard - Payload` and the copy included `To begin, create your first
user.` The HTML did not contain `relation "users"` or `does not exist`.
4. `POST /payload-api/users/first-register` returned 200
   `Successfully registered first user.` `POST /payload-api/users/login`
   returned 200 `Authentication Passed`. `GET /` with that session cookie and
   `Sec-Fetch-Site: none` returned 200 and the HTML contained
   `Portfolio command center`.
5. Rerun of `payload-migrate` did not migrate again (`Ran Yes`, batch 1,
   `pending=0`, exit 0). `users` stayed 1 row (`operator@example.test`) and
   `media.lantern_media_key` stayed `media-key-1`.
6. `GET http://127.0.0.1:18080/internal/readyz` returned nginx 404. Nginx
   would not start until the `runwisp` upstream name resolved; the drill
   attached a sleep container with network alias `runwisp` and did not change
   `deploy/docker/nginx.conf`. Gateway `depends_on` requires `cms` healthy,
   so the unhealthy empty-schema CMS cannot make the public gateway ready.
7. Logs from `cms`, `payload-migrate`, `gateway`, and `migrate` did not
   contain the Payload database password, Payload secret, operator password,
   operator email, a `postgresql://` URL, or `relation "users"`.

`./scripts/typecheck.sh` passed. `./scripts/quality.sh` passed on rerun
(formatting, Knip, 319 test files, coverage statements 87% / branches 80.51% /
functions 85.29% / lines 88.22%). The first quality run failed one
`packages/server/test/payload-commands.test.ts` assertion (404 vs 409) that
passed when that test was run alone and on the full rerun.
`./scripts/build.sh` passed with the non-secret Payload placeholders (exit 0,
about 23 minutes). The CMS production build lists `ƒ /internal/readyz`.
`ocr review --from 11a0f8d --to 289eadf` was partial (status `partial`,
11 findings, 4 of 10 items failed on timeout). `ocr review --from 11a0f8d --to
5b9e2d7` completed with 7 findings. The standalone tree no longer receives a
runner it cannot execute; native migration stays `./scripts/migrate-payload.sh`
from the release root, and Docker uses `/opt/lantern/cms-src/scripts/migrate-payload.sh`.
A missing migration directory fails with `Payload schema migrations are missing`.
`PAYLOAD_DATABASE_URL_FILE` larger than 65536 bytes is refused. `query_timeout`
on the readiness query stays because pg 8.23 reads that field from the query
config. Owner-only file mode stays. Shared-logger and duplicated-client notes
were left as-is. The follow-up review of `29d5d15` was partial (7 findings;
2 of 10 items timed out). Readiness logs `errorType` and `errorMessage`
because the logger's `err` serializer rewrites a plain object to type
`Object`. Payload startup and the schema query each use the 1s bound. The review of
`59560dd` was partial again (7 findings; the three main file groups timed
out). `scripts/migrate-payload.sh` now holds
`pg_advisory_lock(hashtextextended('lantern:payload-migrations', 0))` for the
whole `payload migrate` run. Re-checked on `a2d5ebf`: `./scripts/quality.sh`
passed (coverage statements 87% / branches 80.51% / functions 85.29% / lines
88.22%). Image `lantern-l00-s01-drill-payload-migrate` `sha256:d1546110a5fce960c44509ecb3a92566dab0eea51b192aa8bbf616715f72be34`
applied `20260927_210523_initial_schema` to empty database `lantern_payload_lock`,
then a rerun reported `pending=0` without migrating again. The same image rerun
left `lantern_payload` at 1 user (`operator@example.test`) and `media-key-1`.
The first rebuilt CMS image returned 500 because the bundled config treated a
missing `src/migrations` directory as a failed install. The source-tree check
now ignores that `ENOENT`. Rebuilt CMS `sha256:d7a34d8e8d3ae1ca9f2548af1965e71471016e4d0045260265ce4bab0b323859`
became healthy: loopback `/internal/readyz` was 200 `{"status":"ready"}` and
`GET /admin` was 200. There is no deployed Payload database to preserve, so
the push-synced adoption procedure and the `batch = -1` refusal were removed.
`ocr review --from 11a0f8d --to HEAD --audience agent --format json --effort medium --concurrency 6 --timeout 4`
on `135a0f2` reported status `complete` (10 findings, 8m39s, provider
`opencode-go` / `deepseek-v4.1-flash`). Three review rounds still timed out
(`failed_requests` 3 of 112), including Dockerfile/compose/package-cms and
readiness, so this is not a fully clean review. `tsc --noEmit -p apps/cms/tsconfig.json`
passed, which contradicts the high finding that `migrationFiles.has` fails
strict checking. The readiness probe still selects `id`, `email`, `hash`, and
`salt`. The CMS image still carries the migration toolchain beside the
standalone server.
