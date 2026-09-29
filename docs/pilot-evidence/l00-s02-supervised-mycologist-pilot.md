# L00-S02 supervised Mycologist pilot evidence

Checkout `0ef7e767b9d1b142cfbe4e499fc95257242d4f60` on
`feat/l00-s02-supervised-mycologist-pilot`. Compose project
`lantern-l00-s02-pilot`, public origin `http://127.0.0.1:18082`. Databases are
the project volumes for `lantern` (pgvector/pgvector:0.8.6-pg18-trixie, role
`lantern_migrator`) and `lantern_payload` (postgres:18-alpine, role
`lantern_payload`). This drill does not pass the slice. It does not record a
measured outcome and does not close G2-S00.

The clean-checkout gate on this commit, before the runtime fixes below, was
`pnpm install --frozen-lockfile` exit 0, production build exit 0, and
`./scripts/quality.sh` exit 0. A rerun on the uncommitted fixes failed at
Prettier for this report and the launch-plan checkpoint. Those files were
formatted, and `./scripts/quality.sh` then exited 0 (3180 passed, 69 skipped,
statement coverage 86.84%). A later host production build of the uncommitted
fixes exited 0. `ocr review` of that working tree completed for all 10
selected source files (7 findings). Two medium findings were checked and left
unchanged: creating an opportunity already refuses an observation that this
application does not own, and refreshing Learning would not put that
opportunity on the ranking list. The ranking list is the planning snapshot.

## Images

| Service | Image ID       |
| ------- | -------------- |
| cms     | `f793638e778d` |
| server  | `88ab4ecfe363` |
| worker  | `6527d5a17510` |
| runwisp | `76c63acb9358` |
| gateway | `5ef9e5c486a6` |

## Passed

- Payload migration `20260927_210523_initial_schema` applied. CMS
  `/internal/readyz` was healthy. The signed-in operator loaded Mycologist.
- Mycologist (`22222222-2222-4222-8222-222222222222`) is `active` with a web
  host, prelaunch stage, and the running marketing role-pack revision, which
  activation required. Ceiling `5000000` micros ($5) is stored on the
  application and in `budget_limits`. Model actions, external actions, and
  publishing are false again after the turn. Spore remains at $100.
- Public connection `52432305-5e89-4617-88d6-75ddd22807fe` is application
  scoped, provider `app-market-mcp`, account `apple-public-market`,
  `secret_ref` null, health `healthy`.
- Health run `76999194-d223-4083-b6d1-4df583e5c5be` completed
  (`integration.health.check`).
- Market run `82fb37db-3b67-49d1-86b7-41902bf4e602` completed
  (`aso.market.collect.app_market`) after an earlier dead letter. Evidence
  `0f97f8f2-e964-4318-b381-60fac34f31f3` (`aso:app_market:app_store_market_map`,
  sensitivity `public`, observed 2026-09-28 12:19:27Z). Observation
  `3e764a1b-2ebc-4284-9003-5fc8f88afa1e` cites that evidence. The statement is
  the source claim for a US market map of "mushroom growing", bounded to 200
  results. No Apple app id was invented, and the run wrote no opportunity.
- Learning recorded opportunity `5ab5518c-e86c-4546-b68e-0e3cd5ae306f` citing
  that observation, then hypothesis `3d7a2813-923d-476d-8b2e-4a603f69597b`
  citing the opportunity. Audience is US App Store searchers for mushroom
  growing. The proposed change is to lead the listing with the legal culinary
  cultivation journal. The statement sets the metric direction (Mycologist
  appears in a later public US map), a 28-day window after the listing change
  ships, and the assumptions. The failure condition is that the change never
  ships, or that a later map still omits Mycologist 28 days after it does.
  Confidence 0.35, risk low. This is a prediction, not an outcome.
- `eve-fleet health` and `eve-fleet status` exited 0 inside the server
  container. All eight roles were enabled, running, and healthy on ports
  20200–20207. After the same-origin GET fix, `/agents` showed the same
  snapshot (generated 2026-09-28T12:51:01.165Z).
- Researcher run `d92cfdcf-845a-4e5a-ad7b-743de809955f`
  (`marketing.research`) completed. The Eve binding settled 9618 input tokens,
  2946 output tokens, and 8298 micros ($0.00830) on the configured default
  model `gpt-5-mini`. The summary cites observation
  `3e764a1b-2ebc-4284-9003-5fc8f88afa1e`: the US map for "mushroom growing" is
  coverage-limited at 200, the snapshot returned 180 results, and 100 apps
  were analyzed. The schedule was disabled again and model actions were turned
  off while the run was in progress. No measured outcome was claimed. Combined
  settled model spend for the two completed turns is 16818 micros.
- Spore's Setup page shows `$0 spent of $100 this month`, no connections, and
  no app-market connection. Counts of connections, evidence, observations,
  opportunities, hypotheses, and runs for Spore are zero.

## Failed, then fixed on this branch

- Drizzle's postgres.js identity serializers broke `sql.json()` binds and
  timestamp reads on the shared client. Budget audit, connection mapping, and
  health-run inserts failed until `packages/db/src/client.ts` restored JSON
  encoding and timestamp dates. Regression:
  `packages/db/test/client.test.ts`.
- The first market run `095f4e5f-2c64-4e81-ad4e-083e4eee5459` went to
  `dead_letter` because collection required an Apple app id before the public
  map was stored. Collection now records the map without an app id and skips
  derived opportunities. Regression:
  `packages/agent-runtime/test/app-market-collection.test.ts`.
- The dashboard had no command to record an opportunity or hypothesis.
  `lifecycle.opportunity.record` and `lifecycle.hypothesis.record` call the
  existing lifecycle store, and Learning has an Evidence decision form.
  Regression: `packages/server/test/lifecycle-record-command-service.test.ts`.
- `/agents` returned HTTP 403 because browsers omit `Origin` on same-origin
  GET. The agents read now accepts a missing Origin only when
  `Sec-Fetch-Site` is `same-origin` or `none`. Regression:
  `apps/cms/test/agents-fleet.test.tsx`.
- Researcher runs `78fd03ed-9027-409e-bd2e-6ec908623df7` and
  `9aad086b-0e22-42b5-8a9d-0b3ab216d7b1` dead-lettered before any model call.
  Eve session routes required Vercel OIDC, and the worker sends no bearer.
  Loopback workers now set `EVE_DEV=1` in the fleet env so Eve's `localDev()`
  auth applies. The first binding is still `creating` with no session.
- Researcher run `747f77e8-5c72-40d3-9e5d-75eab8624ecb` reached Eve and spent
  no tokens. The model provider rejected the company schema because metric
  dimension `propertyNames` had no `type`. That keyword is now a string
  schema. Regression: `packages/company-model/test/company-model.test.ts`.
- Researcher run `d402a87b-f092-49d2-b55d-47e675a5456b` completed at 8520
  micros and refused a finding. The market map is 4634 characters, so the
  prompt replaced the whole document with an omission, and the task's
  observation id was not attached. Cited observations are now loaded for the
  application, and a prompt projection drops the long arrays before dropping
  the document. Regression:
  `packages/agent-runtime/test/marketing-prompt.test.ts`.

## Not attempted

- A live billable refusal from an exhausted ceiling or deleted model prices.
  Settled spend on the two completed turns is 16818 micros. Model actions are off,
  so the scheduler is not leasing further marketing work.
- A live publication proposal. Listing has no snapshot or proposal to publish.
  Publishing and external actions are false. The proposal service refuses that
  state with `IntegrationConnectionStateError`.
- A live Spore submit that cites the Mycologist observation. The unit test
  refuses that observation and writes no audit. Spore's stored rows remain
  empty. The form submit itself was not completed.
- A signed-in click-through of the Learning form after the review fixes. The
  operator session had expired, and the login approval did not attach. The
  rebuilt CMS image contains that form source.

## Defects still open

- The budget-ceiling update returned success and persisted $5, and
  `audit_events` has no `application.budget_limit.update` row. Later commands
  have audit rows. The missing budget audit is a real gap, not a redaction.

  Reconciliation note (2026-09-29): current source emits
  `application.budget_limit.updated` (past tense), while the query described
  above names `application.budget_limit.update`. The complete event-type list
  below also does not contain `updated`, so this remains unresolved until the
  same-commit, database-backed replay in
  [L00-S02b](../parallel-slice-l00-s02b-pilot-closeout.md). Neither spelling
  alone establishes whether the event was persisted.

- Command errors said `unauthorized` when the browser host was `127.0.0.1`
  and `PAYLOAD_SERVER_URL` was `localhost`. The pilot env now uses
  `http://127.0.0.1:18082` for both. The message is still misleading.
- Setup `<details>` panels overlap and intercept coordinate clicks.
- Ranking on Learning still says "No ranked opportunities" after the
  opportunity was stored. The record is in `opportunities` and the success
  status. The ranking list is a separate planning snapshot.
- The running server image predates the later jsonb and timestamptz serializer
  narrowing. The rebuilt worker image includes it. Pilot writes that completed
  before that rebuild used the earlier server image.

## Audits

All twelve `audit_events` rows are scoped to Mycologist and actor
`payload-user:1` except the integration-monitor and growth-analyst run
events. Types: `integration.connection.created`, `integration.health.queued`,
`run.started`, `run.completed`, `aso.app_market.collection.queued`,
`run.failed` (the dead letter), a second queue and completed run, then
`opportunity.recorded` and `hypothesis.recorded`. A metadata text scan matched
one row on the word secret; container logs had no `sk-` or `Bearer` lines.
Values were not copied into this report.

## Still required for G2-S00

Mid-turn and clean-VPS RunWisp recovery, an approved Payload publish and
compensating unpublish with a public URL, and a live GA4 or Search Console
ledger write.

## L00-S02b closeout progress — 2026-09-29

Implementation commit: `1239e80`. The older results above remain a record of
the first drill; the checks below use a new disposable Compose project,
`lantern-l00-s02b-closeout`, with fresh project-owned PostgreSQL volumes and
gateway port `18083`. The pre-existing `lantern-l00-s02-pilot` volumes were not
reset or removed. The application images were built from the working tree that
became `1239e80`; the local-runner port-message edit was committed afterward,
so this is production-shaped local evidence, not an immutable-release-image
attestation.

### Passed

- All seven long-running closeout services reported healthy. The Payload
  database recorded migration `20260927_210523_initial_schema`, and CMS
  readiness was backed by its database check. Immutable image IDs:

  | Service | Image ID                                                                  |
  | ------- | ------------------------------------------------------------------------- |
  | CMS     | `sha256:534e482bd375fe9595d9156596e15d026822a03cc1e0afdd6f77f0e894e16734` |
  | Gateway | `sha256:fe251ef805b76ef742b8803322441f3cd9c9bded99acb3a4f69f669b662bd2bd` |
  | Worker  | `sha256:50b6389b9ecc1f79c79a05fb92b6eefa3692b41dd4faaeb8f6c43acd3f441dc4` |
  | Server  | `sha256:f0abe67b0c94a4bfb91f8b4b3e31969094b3bb8ef567fd26b84528a459c3251b` |
  | RunWisp | `sha256:7879ae5dc76f149897ae153e9479557d7aa8cb36a1e830ee6d23d086c230f204` |

- The old pilot database still has no budget-change audit event. Its server
  container was created before the later L00-S02 commits. On the fresh
  closeout stack, an internal Payload-command-service replay of Mycologist's
  $5 ceiling returned HTTP 200 and persisted `5000000` micros in both
  `applications` and `budget_limits`. `audit_events` contains
  `application.budget_limit.updated` for Mycologist with actor kind `human`
  and actor ID `payload-user:closeout-test`. Spore remained at `100000000`
  micros. This verifies the current service path, **not** the signed-in browser
  relay. The old missing row is consistent with a stale runtime but its exact
  cause is not proven.
- A real-PostgreSQL regression test now checks persisted ceiling, scoped audit,
  repeated update, and noninterference with another application. The
  budget-store and dashboard PostgreSQL suites passed on a separate
  disposable `lantern_test` database: 19 tests in three files. Focused CMS,
  cross-application citation, worker-pricing, and disabled-publisher suites
  passed: 121 tests in seven files. The full `./scripts/quality.sh` and
  placeholder-configured `pnpm build` passed after rebuilding local package
  declarations.
- The Payload command endpoint now returns a distinct, non-secret
  `untrusted_origin` message before checking the session, rather than showing
  `unauthorized` for a host mismatch. A focused test covers a missing session
  cookie plus mismatched origin. Learning's empty copy now says no
  opportunities were recorded; the existing planning read model already
  includes unevaluated opportunities and their cards say `Not evaluated yet`.
  OCR identified and removed an unnecessary duplicate opportunities query.
  The second configured OCR review returned zero findings.
- A bounded pattern scan of closeout server, worker, CMS, and RunWisp logs
  found no `sk-`, bearer-token, or PostgreSQL URL-with-password matches. No
  credentials or raw provider payloads were copied into this report.

### Still pending

- Chrome reached the disposable `/admin/create-first-user` page, but an
  unrelated extension popup blocked browser control before a test operator
  could be created. No signed-in Setup or Learning pointer/keyboard
  click-through was completed. The reported Setup `<details>` overlap is
  therefore **unreproduced**, not fixed or dismissed.
- The new authenticated Payload-to-Lantern command relay has not been
  exercised in the browser; only its endpoint test and the internal service
  replay passed. The original opportunity display discrepancy cannot be
  attributed conclusively until the rebuilt signed-in Learning view is read.
- A live exhausted-ceiling or missing-price model refusal, cross-application
  browser submit, and disabled-publication browser submit were not performed.
  Focused negative tests cover their service seams without spending money or
  triggering an external mutation. No new model call, publication, or
  measured outcome occurred in this closeout drill.

L00-S02 remains **in progress**. Do not close G2-S00 or call the local pilot
fully accepted until the signed-in operator checks above complete. The
disposable closeout project may be resumed at `http://127.0.0.1:18083/`;
its first-user account has not yet been created.

### Signed-in continuation — 2026-09-29

The preceding pending list describes the state before this continuation. A
disposable first Payload user was created in Chrome. The signed-in portfolio
showed Mycologist at `$0 / $5` and Spore at `$0 / $100`. Mycologist's Setup
showed all three kill switches off. The operator clicked **Update budget**
with the existing `$5` value; the UI reported success and `audit_events`
gained `application.budget_limit.updated` for application
`22222222-2222-4222-8222-222222222222`, actor kind `human`, actor ID
`payload-user:1`. The earlier internal replay remains a separate event.

At the desktop viewport, the Setup Money & controls disclosure opened with a
pointer click and closed with Return; Profile and Connections also opened. The
earlier overlap was not reproduced on this image. This is a bounded UI check,
not proof that every Setup control or viewport is free of overlap. Learning on
the fresh database correctly said **No opportunities recorded for this
application**. No opportunity existed in this fresh database yet, so the
populated Learning view was not re-proven here.

The operator added an application-scoped, secret-free `app-market-mcp`
connection and attempted a public US `mushroom growing` market-map job. The
first form submit required explicitly selecting the sole connection after it
was added. The second submit incorrectly displayed **Market map collection
queued**, but independent PostgreSQL checks found no agent run, observation,
evidence, or `aso.app_market.collection.queued` audit event. This was a false
success message, not a completed collection.

The three Setup forms for AppTweak collection, public market collection, and
market scan-plan installation did not inspect the HTTP response status. They
now report a non-2xx response as an error and keep their stable retry key.
Their connection selectors also adopt a newly added first connection. The
focused Setup suite passed (22 tests), and an initial `./scripts/quality.sh`
passed. A production build with build-only validated secrets completed, and
the disposable CMS image was rebuilt and restarted healthy before the final
review adjustments; that image does not yet contain the stale-selection and
shared-error-path refinements. An initial build
attempt using an invalid short placeholder secret failed validation; that was
corrected without changing production configuration.

Chrome extension UI reopened during the rebuilt-CMS login, interrupting the
post-fix browser retry. The actual collector rejection and any subsequent
observation, opportunity, and hypothesis therefore remain unverified in this
fresh stack. Do not treat the pre-fix success message as queue evidence.

L00-S02 remains **in progress**. G2-S00 remains open. The next operator drill
should dismiss the extension UI, sign in at the disposable URL, retry the
market-map form, record its actual HTTP result and database run/audit state,
then complete the evidence-linked Learning form only if an observation exists.

### Rebuilt-CMS completion — 2026-09-29

The extension UI was dismissed and the signed-in operator retried the same
form. It displayed the actual refusal, **Connection cannot collect
application-scoped public app-market evidence**. PostgreSQL showed the
connection was enabled but its health was `unchecked`; there was still no
market run or queue audit. This confirms the prior success message was false,
and the fail-closed health precondition worked.

The final CMS added a **Health: unchecked/healthy** readout and **Check health**
button to the existing integration connection card. The button uses the
authoritative `integration_connection.check` command, not a direct CMS write.
The signed-in click queued run `7cc0a5ac-f156-437c-8867-ac3b26fb6cf2`,
which completed, and PostgreSQL recorded `healthy|provider_healthy` plus an
`integration.health.queued` audit event. After refresh, Setup displayed
**Health: healthy**. No action switch was enabled.

The next signed-in market-map submit displayed **Market map collection
queued** and this time had independent persisted evidence: run
`60e962c1-5ff4-43ac-a97c-b332b040089f` completed, with
`aso.app_market.collection.queued` audit, public evidence
`34d1a012-cde9-48da-8358-c268ba4a58d6`, and observation
`81938992-8058-459e-92b8-45c034948623`. This is a public source claim,
not a measured Mycologist outcome.

The operator entered that observation in Learning and recorded opportunity
`aae866d1-3504-4e55-b287-a10d058cdaf7` and hypothesis
`29e809c4-f577-4ccf-8c5c-270ea34dc5fc`. PostgreSQL join tables link
observation → opportunity → hypothesis. The hypothesis predicts a later
comparable US market-map appearance within 28 days **if** a reviewed listing
change ships; it does not claim one shipped. The operator explicitly deferred
the opportunity pending activation, baseline metrics, and a reviewed release
plan. The Learning view showed **Not evaluated yet** and **Current decision:
deferred**; `opportunity_dispositions` records `deferred` by
`payload-user:1`. Mycologist and Spore ceilings remain `5000000` and
`100000000` micros respectively. No model call or publication was made in
this continuation.

The final CMS image for this continuation is
`sha256:dc552b3077f7b7016b4b9bf4b532bd0d1c4f37dfadfd2539a66c1b4b37b3e513`.
The focused Setup suite passed 23 tests; the final `./scripts/quality.sh` and
placeholder-configured production `pnpm build` passed. Configured OCR review
session `0fc98288-e077-4bbf-9759-2678cc706e73` returned zero findings
after earlier low-severity selector/error-path duplication findings were
addressed. A count-only scan of the latest closeout service logs found no
credential-shaped matches; the server scan ran over the complete bounded log
stream rather than relying on truncated output.

L00-S02b is complete as a bounded **local** pilot closeout. The signed-in Setup
and Learning path is exercised, including one safe fail-closed health refusal.
The earlier Setup overlap was not reproduced, not declared universally fixed.
No live exhausted-ceiling model call, cross-application browser citation, or
publication attempt was made solely for this drill; the focused negative tests
in the earlier section cover their service seams. This evidence does not close
G2-S00 or establish native-VPS recovery, live GA4/Search Console writes, or a
live approved publication/compensation.
