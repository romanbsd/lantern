# Upstream Assessment

Inspected: 2026-09-03. Re-check revisions and licenses before refreshing any imported material.

Decision update: 2026-09-04. New organizational agents will use the latest
reviewed and exactly pinned lowercase Eve framework; the operator's Google Play
MCP is the preferred public-API tool provider. XMPP remains a later bridge.

## OpenSoul

- Source: `https://github.com/iamevandrake/opensoul`
- Inspected revision: `32c1d1cbcb84bffbca39068367ef1ec33daa33c2`
- License: MIT
- Runtime: Node.js 20+, pnpm workspace, PostgreSQL via Drizzle, server and React/Vite UI.
- Reusable: authenticated/public deployment mode, Better Auth email/password sessions, tasks, heartbeats, approvals, budgets, audit trails, encrypted secrets, external `DATABASE_URL`.
- Current pin: `vendor/opensoul` at `32c1d1cbcb84bffbca39068367ef1ec33daa33c2`.
- Upstream drift: as verified on 2026-09-03, OpenSoul is now a preconfigured Paperclip marketing distribution. The older assumed `/api/companies/:id/projects` client was removed because it no longer had verified compatibility.
- Integration decision: **Paperclip is the company control-plane product.** The OpenSoul pin is an inspected dated distribution snapshot and Lantern-side signed-task anti-corruption boundary reference; a production Lantern-maintained Paperclip/OpenSoul fork does not yet exist. The fork may use maintained authentication, organization, task, heartbeat, and dashboard facilities, but it cannot become authoritative for Lantern runs, budgets, evidence, policies, approvals, or external actions. Do not introduce a second organization model.
- Conflict: default quickstart favors embedded PostgreSQL/Docker, while Lantern requires external PostgreSQL and native systemd.
- Logging observed: Pino and `pino-http`, child-process stdout/stderr callbacks,
  an activity log, and a local pretty-printed file without internal rotation.
  Lantern reuses the structured-logger shape but routes stdout to Docker or
  journald; a future OpenSoul fork must disable or externally rotate its file.

## Growth OS

- Source: `https://github.com/nocodework/growth-os`
- Inspected revision: `01dffa035182ecbfae29ae04cd4b760d0d026373`
- License: MIT
- Runtime: Python CLI/MCP with read-side GA4, GSC, and PageSpeed adapters.
- Reusable: read-only analytics contracts, credential onboarding guidance, portable adapter/MCP boundary.
- Integration decision: adapt focused read-side code and fixtures; do not adopt its file-based product context as Lantern's database.
- Logging observed: the bounded CLI emits its result contract on stdout and
  structured error JSON on failure rather than using a logging framework.
  Lantern keeps stdout for parsing, captures bounded stderr diagnostics, and
  logs timeout/exit/parse failures through the shared logger after redacting
  injected environment secret values.

## Eve

- Source: `https://github.com/vercel/eve`
- Published package reviewed on 2026-09-25: `eve@0.66.3`; Node `>=24`;
  Apache-2.0. Lantern declares the operator-requested compatible range
  `^0.66.1`, while `pnpm-lock.yaml` retains the exact `0.66.3` artifact and
  integrity for reproducible deployments.
- Runtime: filesystem-first TypeScript agent framework with instructions,
  skills, typed tools, MCP connections, channels, schedules, subagents, durable
  sessions, compiled artifacts, and evals.
- Integration decision: use for all newly created organizational agents behind
  a Lantern-owned run/session facade. Resolve and review upgrades explicitly;
  do not float `latest` in production. The 0.63/0.64 migration audit found no
  Lantern-authored background tools, legacy `TaskExec`/`postMessage` calls,
  sandbox definitions, or consumers of Eve subagent lifecycle statuses. Builds
  therefore pass `--skip-sandbox-prewarm` instead of installing an unused
  provider runtime. The three role tools remain bounded `defineTool`
  request/response calls; Lantern does not author Eve workflow tools or
  background task delivery. Eve 0.61 removed the
  former `task_update` framework tool, so Lantern validates only current
  built-ins and keeps progress reporting in its durable run/message audit path.
  The 0.65/0.66 migration audit removed the two role tool slots that had only
  disabled a former default: `todo` was deleted upstream in 0.65, and
  `ask_question` became an opt-in workflow tool with the same release, so both
  `agent/tools/todo.ts` and `agent/tools/ask_question.ts` now fail the build
  while disabling nothing. It found no use of the other 0.65/0.66 breaking
  changes: no `ctx.getSkill()`/`SkillHandle`/`SkillFile` consumers, no
  `ctx.ask()` callers (Lantern resolves human input through its own
  `inputResponses` facade), no `ctx.getSandbox()`/`SandboxSession`/
  `setNetworkPolicy` access, no `eveChannel`/`trustedForwarders` receivers, and
  no reliance on the `*_INPUT_SCHEMA`/`*_OUTPUT_SCHEMA` constants or the
  `eve/client` and `eve/self-modification` schema exports that became
  JSON-Schema backed. The roles declare no MCP connections, so the JSON
  Schema/Zod decoupling needs no adapter change here. Neither the
  `eve/extensions/code` bundle nor `session.streamSubagent()` is adopted;
  delegation stays with RunWisp-managed role services and Lantern child runs.
  Eve's nested `agentRouter`
  is intentionally not enabled: RunWisp-managed role services and Lantern child
  runs remain the authoritative fleet and delegation model.
- Authority boundary: Eve may execute reasoning and agent-local workflow;
  Lantern remains authoritative for application scope, runs, budgets, evidence,
  policy, approvals, external actions, and audit.
- Deployment caveat: Eve is beta and emphasizes Vercel, so the integration must
  prove its built output under Lantern's native Linux/systemd and container-
  neutral worker deployment before adoption.
- Later transport: expose versioned transport-neutral operations through the
  `romanbsd/xmpp-agent-gateway` Eve bridge only when cross-host agent discovery
  and recovery are needed.

### Eve 0.70.0 upgrade review (2026-10-03)

Lantern pinned `eve@0.70.0` in the host fixture, marketing role app, and
agent runtime. The compatibility review covered the [0.68.0](https://github.com/vercel/eve/releases/tag/eve@0.68.0),
[0.69.0](https://github.com/vercel/eve/releases/tag/eve@0.69.0), and
[0.70.0](https://github.com/vercel/eve/releases/tag/eve@0.70.0) release notes.
The 0.68 computer-use split needs no mount because Lantern does not mount
`eve/extensions/code`. The 0.69 subagent/task and Chat SDK API changes do not
affect Lantern's agent definitions or HTTP `eve/client` facade. Eve 0.69 also
removes the `task_cancel` built-in, so the compiled-tool verifier no longer
expects it. The 0.69/0.70
waiting protocol does affect that facade: it now parks on `turn.waiting` with
`on: "input"`, reads through `on: "tasks"`, and refuses an authorization wait
it cannot resume. It uses Eve's cumulative usage at boundaries for accurate
token and cost accounting when Eve delegates. Lantern still owns approvals;
Eve connection sign-in is not configured for these roles. The 0.69 handoff
boundary requires draining old sessions before replacing the role bundles;
see [Eve self-hosting notes](eve-self-hosting-notes.md).

### Eve 0.74.0 upgrade review (2026-10-09)

Lantern now pins `eve@0.74.0` in the host fixture, marketing role app, and
agent runtime. The compatibility review covered the
[0.72.0](https://github.com/vercel/eve/releases/tag/eve@0.72.0),
[0.73.0](https://github.com/vercel/eve/releases/tag/eve@0.73.0), and
[0.74.0](https://github.com/vercel/eve/releases/tag/eve@0.74.0) release notes.
The 0.72 `evaluate` → `decide` rename lives in `eve/ai`, which Lantern does not
import, and the `action.*` instrumentation removal does not apply because
Lantern does not call `defineInstrumentation`. The 0.73 self-modification mount
split does not apply because these agents do not mount self-modification. Eve
0.74 keeps an approved tool call pending until it returns, and a denial carries
a reason; Lantern does not render Eve message parts. The HTTP facade still
parks on `input.requested` and `turn.waiting`, and resumes with `InputResponse`.
`defineAgent`, `defineTool`, `disableTool`, and `eve/client` typecheck against
this pin.

### Eve 0.76.3 upgrade review (2026-10-11)

Lantern pinned `eve@0.76.3` in the host fixture, marketing role app, and
agent runtime. The compatibility review covered the
[0.75.0](https://github.com/vercel/eve/releases/tag/eve@0.75.0),
[0.75.1](https://github.com/vercel/eve/releases/tag/eve@0.75.1),
[0.76.0](https://github.com/vercel/eve/releases/tag/eve@0.76.0), and
[0.76.3](https://github.com/vercel/eve/releases/tag/eve@0.76.3) release notes.
The 0.75 sandbox hook rename, schedule initial state, and `onSessionEnd()`
hook do not apply: these agents use the default sandbox and declare no
schedules. Eve 0.76 removes `load_skill` unless the agent declares a skill.
These roles declare none, so the compiled-tool verifier no longer requires it
and rejects it as unexpected. Session task tools are now `eve__task_wait` and
`eve__task_cancel`; they stay optional. Lantern does not mount
`eve/extensions/code` or `eve/extensions/git`, and it does not match
`final_output`, `connection_search`, or `parentCallId`. Workflow state remains
`<role-root>/.eve/.workflow-data`. A 0.75 checkpoint cannot hand off to a
0.74 deployment, so the existing drain still applies before the role bundles
are replaced together.

### Eve 0.81.1 upgrade review (2026-10-21)

Lantern previously pinned `eve@0.81.1` in the host fixture, marketing role app, agent
runtime, and the root development dependency. The 0.78.0–0.81.1 notes contain
no breaking rename of `defineAgent`, `defineTool`, `disableTool`, or
`eve/client`. The published sandbox shutdown file is unchanged from 0.77.0, so
the Workflow-world close patch moved to `patches/eve@0.81.1.patch`. Drain
active sessions before replacing role bundles; a session still resumes by its
existing session ID.

### Eve 1.31 and PostgreSQL Workflow 5.9

Eve now closes the installed Workflow world through its host lifecycle.
Lantern also invokes the same closer on direct process signals and awaits
sandbox cleanup. The queue ownership patch still prevents Workflow from
adopting or dropping Lantern's separate pg-boss jobs. Read the
[upgrade procedure](eve-self-hosting-notes.md#restart--workflow-caveats)
before replacing the fleet.

## RunWisp

- Source: `https://github.com/runwisp/runwisp`; GPL-3.0-or-later.
- Published package reviewed on 2026-09-25: `runwisp@1.0.1` (Go daemon shipped
  as a per-platform binary behind the npm wrapper). Lantern now declares
  `^1.15.0` in `packages/runwisp`; the 1.0.1 binary validation below does not
  establish 1.15.0 compatibility. Lantern runs the daemon from its own systemd unit and
  container entrypoint, never through `runwisp service install`.
- Integration decision: RunWisp supervises the Eve role processes; Lantern's
  PostgreSQL `eve_fleet_agents` remains the desired-state source and the
  generated `conf.d/eve-workers.toml` is a projection. The 1.0 migration audit
  validated the checked-in root config and a rendered eight-service fleet
  against the real 1.0.1 binary: zero errors, zero warnings. Lantern uses none
  of the 1.0 config replacements (`failures` for
  `treat_missed_as_failure`/`exit_codes`, `notify` for `notify_on_*`,
  `[compose.*] services`, integer `catch_up`, `[daemon] timezone` for the
  removed `[scheduler]` table), sets no `timeout`/`jitter`/`stop_signal`, defines
  no `failures` policy for the 1.0.1 retry/restart narrowing to act on, and uses
  no cron day-of-week step or `on_overlap`. Generated services keep
  `restart_attempts`/`restart_delay`/`restart_backoff`/`graceful_stop`/
  `healthy_after` on `[services.*]`, which 1.0 still accepts while rejecting
  `restart`/`restart_attempts` on `[tasks.*]`.
- REST surface: 1.0 removed `GET /api/tasks/{taskName}/runs`, so
  `packages/runwisp/src/client.ts` reads history through
  `GET /api/runs?taskName=<name>`; `packages/runwisp/openapi.json` is the
  regenerated 1.0.1 spec. RunWisp's update check is disabled
  (`[daemon] check_updates = false`) so the control plane does not poll
  `concierge.runwisp.com`.

## Operator Google Play MCP

The parallel Apple listing reader uses Apple's official App Store Connect API
with the existing ES256 JWT credential provider. It reads only app, app-info
localization, app-store-version, and version-localization resources; JSON
pagination is byte/page/resource bounded and same-origin. It does not call
screenshot or mutation endpoints. Production-credential parity remains
pending.

- Source: in-house `https://github.com/romanbsd/mcp_factory`, vendored as the
  `vendor/mcp-factory` submodule at
  `0f34222ae85207c95b04c94a6d51dad18fb28cff`. The Play package is `0.2.0`. See the
  [provider notice](../third_party/mcp-factory.NOTICE.md) for licensing scope.
- Reviewed replacement of the prior Lantern pin
  `3d5c0e582df6854fdd2d8f7babe342fffbbc0a18`: the histories diverged at
  `30a8a05a0d9b025da35152beee3ebfdc3d927779`. The old side contained one local
  streaming-upload commit. The upstream side contains the merged/reworked upload
  implementation and documentation plus six other fixes: correct Google Play
  high-level report arguments and quota use, concurrent independent evidence
  calls, gzip/Brotli/deflate response decompression, empty-body `2xx` and `204`
  REST success normalization to `{}`, and retry of Android Publisher
  quota-exceeded `403` responses like `429`. Bodyless
  `POST`/`PUT`/`PATCH` requests now send explicit `Content-Length: 0`, which
  Android Publisher requires for `edits:validate` and `edits:commit`. Upstream also
  conditionally imports generated upload support so REST-only generated crates
  without media methods compile cleanly. The generated Google Play MCP tool-name
  set is unchanged across the replacement.
- Transport/authentication: local stdio child process using
  `GOOGLE_APPLICATION_CREDENTIALS`. Lantern materializes the connection's
  worker-only service-account JSON into a mode-0600 temporary file and removes
  it with the child session. The official MCP TypeScript client `2.0.0` owns
  framing, capability negotiation, timeouts, and process lifecycle.
- Implemented Lantern adapters: bounded textual listing snapshots,
  approval-gated metadata publication, approval-gated verified-AAB upload into
  a draft internal-track release, and exact-version open-testing lifecycle
  observation through `applications_tracks_releases_list`. Each capability has
  an exact method allowlist. Read-only collection deletes its temporary edit and fails closed
  if deletion is ambiguous. Write paths preserve exact approved intent,
  re-check scope and controls at execution time, distinguish pre-commit retry
  from post-commit uncertainty, reconcile resulting provider state, and record
  immutable evidence.
- Remaining assessment: live parity against the native collector, provider
  quota/rate-limit behavior, rejection-detail availability beyond the lifecycle
  list response, and screenshot image download/checksum parity.
- The repo-owned `google-play-open-testing-release` skill is the reviewed
  operational procedure for implemented approval-gated open testing. It does not
  expand the current adapter's authority: production execution must still pass
  Lantern's application-scoped policy, exact-digest approval, artifact
  verification, reconciliation, and evidence services.
- Authority boundary: grant an explicit method allowlist per application and
  capability. Treat MCP output as untrusted, normalize provider schemas, and
  require Lantern exact-digest approval plus resulting-state reconciliation for
  every write.
- Migration boundary: native read collectors remain the parity oracle. The
  direct Cloud Storage export adapter remains separate unless the MCP exposes
  equivalent generation-pinned and checksum-verified behavior.

## UnifAPI

- Source: `https://github.com/unifapi-agent/unifapi-mcp-server`
- Inspected on 2026-09-08. The hosted MCP/API exposes public-data operation
  discovery and calls with response billing metadata. Lantern will consume it
  through a pinned adapter after the billed-tool accounting boundary.
- The published `@unifapi/sdk@0.1.0` package declares `UNLICENSED`. It is
  intentionally not a Lantern dependency. Lantern's first adapter therefore
  uses the documented, version-pinned direct HTTP `POST /seo/serp` contract.
- Authority boundary: UnifAPI results are untrusted provider claims normalized
  into immutable, provenance-rich market evidence. Lantern owns application
  scope, exact connection grants, request/result bounds, budget reservation and
  settlement, idempotency, ambiguity handling, and downstream decisions.

## BrandCrew

- Source: `https://github.com/E-mmanuelM/brandcrew`
- Inspected revision: `aa3f03a30acba59a787f78218592fd182547ffab`
- License: MIT
- Runtime: shell/skill workflows, cron, Telegram, Supabase, Playwright.
- Reusable: research → direction → ideation → writing → scoring → approval workflow and performance-pattern feedback.
- Integration decision: adapt workflow concepts and quality fixtures only. Remove LinkedIn, Telegram, filesystem-memory, and scheduled-content assumptions.
- Logging observed: the Telegram bot uses Python's standard `logging` with a
  plain `FileHandler` at `logs/bot.log` and no rotation. BrandCrew is not a
  Lantern runtime dependency; any future Python adapter must emit structured
  stdout and inherit Lantern's host/container rotation policy.

## Marketing Agent OS

- Source: `https://github.com/iamwaqargulzar/Marketing-Agent-OS`
- Inspected revision: `bc59a063363f8a1cfbfa8d1d1c11e29f1675fb54`
- License: Apache-2.0 wrapper with retained per-source licenses.
- Runtime: portable instruction skills with optional standard-library Python helpers.
- Reusable: a small audited subset covering product marketing, SEO, content quality, CRO, experiments, analytics, and referrals.
- Integration decision: selectively adapt and pin individual skills with provenance. Never install the full catalog into every agent.

## ASO Skills

- Source: `https://github.com/Eronred/aso-skills`
- Inspected revision: `ed3ede48e242866a85b9bb88c5bcdb1771cbc655`
- License: MIT
- Runtime: portable instruction skills and reference material.
- Reusable: application context before analysis; explicit platform, locale,
  competitor, and current-listing boundaries; prioritized ASO audits.
- Integration decision: donor-only reviewed concepts. Lantern owns store
  schemas, current snapshots, evidence provenance, policy, approval, and all
  external mutations.

## Pulse CMO

- Source: `https://github.com/aruntemme/pulse-cmo`
- Inspected revision: `04626391e581f30dd3cfd89b5dab772292ec1d0c`
- License: MIT
- Runtime: Python/FastAPI backend, APScheduler, SQLite, Next.js frontend.
- Reusable: opportunity scanning, tool registry, bounded retries, run snapshots, SSE/polling patterns.
- Integration decision: adapt scouting and prioritization concepts; do not add its scheduler, database, API, or UI runtime.

## AdClaw

- Source: `https://github.com/citedy/adclaw`
- Inspected revision: `25bf9601f30f069dc5c24f4845abc9ce120d809b`
- License: Apache-2.0
- Runtime: broad Python agent runtime with many providers, skills, MCP integrations, UI, and optional Docker deployment.
- Reusable: narrowly selected provider/integration patterns after security and license review.
- Integration decision: donor only. Its overlapping agent runtime, automatic publishing, self-healing skills, and broad tool surface conflict with Lantern's least-privilege MVP.

## Payload CMS

- Source: `https://github.com/payloadcms/payload`
- License: MIT
- Runtime: Node/Next.js with PostgreSQL adapter, REST API, drafts, versions, and access controls.
- Integration decision: separate loopback-only publishing service. Lantern owns approval; Payload owns versioned content storage and rendering.
- Logging integration: Payload accepts a Pino logger instance, so the CMS uses
  Lantern's shared JSON logger and conservative document-mutation hooks.

## Named first adapters (inspection targets, not runtime pins)

The milestone plan names first third-party adapters for remaining slices. These
entries are inspection targets until a dedicated slice pins an exact revision,
license notice, and adapter boundary. Do not treat this list as executable
dependencies.

| Product                             | Role in Lantern                                                                                                 | Inspection notes                                                                         |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Paperclip                           | Company control-plane product; OpenSoul pin is a dated distribution snapshot                                    | Prefer Paperclip as the product name; do not start a second org model                    |
| Garage or hosted S3/B2/Wasabi       | M04-S05 content-addressed artifact bytes                                                                        | Reuse `LANTERN_BACKUP_S3_URI` pattern; do not adopt archived MinIO                       |
| DeepL (or Google Cloud Translation) | Optional M07-S03 draft-translation proposal tool                                                                | Never SoT for review/publish; Crowdin/Phrase/Lokalise/Tolgee rejected as SoT             |
| Fastlane                            | Apple metadata/screenshots/IPA where it remains the official boundary                                           | Pin via Gemfile/container; not a submodule                                               |
| AppTweak                            | M08 ASO keyword/competitor `source_claim` sensor; official direct API implemented, MCP remains discovery option | Current keyword metrics only; explicit credit ceiling; never promote estimates to facts  |
| ASO Connect                         | M08 narrowly granted App Store metadata/rank/read/write MCP adapter                                             | AGPL service boundary; writes remain subject to Lantern approval and reconciliation      |
| app-market-mcp                      | M08 public App Store market and competitor `source_claim` sensor                                                | MIT; public Apple endpoints; import snapshots, not its local JSON watchlist state        |
| ASO Copilot                         | Temporary M08 longitudinal ASO aid and implementation reference                                                 | MIT; its PostgreSQL and scraper-derived heuristics are never Lantern SoT                 |
| AppAgent                            | M08 reference only                                                                                              | AGPL application duplicates Lantern control plane, persistence, AI, and release workflow |
| AppFollow                           | Optional review-inbox/reply operations                                                                          | Owned reviews stay on official Play/ASC APIs                                             |
| Dittofeed                           | Default M09 lifecycle journeys if no ESP exists                                                                 | MIT; optional Compose profile; Customer.io/OneSignal/Braze if already used               |
| GrowthBook                          | M10/M14 experiment flags and statistics                                                                         | Official MCP; Lantern owns decisions, not runtime flag evaluation                        |
| PostHog                             | M10/M14 product observation, funnels, retention                                                                 | Prefer observation SoT; do not dual-SoT with GrowthBook                                  |
| Postiz                              | M11 multi-network social execution after one-platform canary                                                    | Self-host; re-check license before default image; Ayrshare/Late.dev hosted fallbacks     |
| adport                              | M12 paid-media preview-first CLI/MCP                                                                            | Apache-2.0; start with live-exercised providers; plus official Meta/Google Ads MCPs      |
| UnifAPI Agents                      | Researcher public-web/SEO/competitor `source_claim` sensors                                                     | Normalize to market claims; optional archives in object storage                          |
| Chatwoot                            | Support transport and human cockpit behind native `SupportProvider`                                             | Theme adapter built; broader native phases planned; live proof pending; never SoT        |
| Product feedback (in-house)         | M05 / M16 feedback intake                                                                                       | Do not integrate Fider; Chatwoot may feed Lantern-owned contracts                        |
| E2B or Daytona                      | M15 coding-agent isolate                                                                                        | Eve worktrees + isolate; do not invent a sandbox platform                                |
| Semgrep / CodeQL / OSV              | M15 security gates                                                                                              | Deterministic required checks                                                            |
| RevenueCat or Adapty                | M16 subscription revenue read-only                                                                              | Store proceeds already collected; no payments product in Lantern                         |

## Adoption rules

- Record every copied file or materially adapted concept in `THIRD_PARTY.md` before merge.
- Preserve copyright/license notices for copied code.
- Prefer clean-room implementation of small concepts when copying would import unnecessary runtime assumptions.
- Upstream updates are explicit review events; no automated update may change executable prompts, permissions, or dependencies.
- Named first adapters above become `THIRD_PARTY.md` pins only after license,
  revision, and adapter-boundary review for the implementing slice.
