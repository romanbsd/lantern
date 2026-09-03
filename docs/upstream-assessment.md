# Upstream Assessment

Inspected: 2026-09-03. Re-check revisions and licenses before refreshing any imported material.

## OpenSoul

- Source: `https://github.com/iamevandrake/opensoul`
- Inspected revision: `32c1d1cbcb84bffbca39068367ef1ec33daa33c2`
- License: MIT
- Runtime: Node.js 20+, pnpm workspace, PostgreSQL via Drizzle, server and React/Vite UI.
- Reusable: authenticated/public deployment mode, Better Auth email/password sessions, tasks, heartbeats, approvals, budgets, audit trails, encrypted secrets, external `DATABASE_URL`.
- Current pin: `vendor/opensoul` at `32c1d1cbcb84bffbca39068367ef1ec33daa33c2`.
- Upstream drift: as verified on 2026-09-03, OpenSoul is now a preconfigured Paperclip marketing distribution. The older assumed `/api/companies/:id/projects` client was removed because it no longer had verified compatibility.
- Integration decision: the pin is an inspected reference, while Lantern owns a stable signed task anti-corruption boundary. A production deployment still requires a reviewed Lantern-maintained fork with a thin Paperclip/OpenSoul adapter. The fork may use maintained authentication, organization, task, heartbeat, and dashboard facilities, but it cannot become authoritative for Lantern runs, budgets, evidence, policies, approvals, or external actions.
- Conflict: default quickstart favors embedded PostgreSQL/Docker, while Lantern requires external PostgreSQL and native systemd.
- Logging observed: Pino and `pino-http`, child-process stdout/stderr callbacks,
  an activity log, and a local pretty-printed file without internal rotation.
  Lantern reuses the structured-logger shape but routes stdout to Docker or
  journald; a future OpenSoul fork must disable or externally rotate its file.

## Growth OS

- Source: `https://github.com/nocodework/growth-os`
- Inspected revision: `f059920ec11687d19002cf1893d3fcbc0a0fbb51`
- License: MIT
- Runtime: Python CLI/MCP with read-side GA4, GSC, and PageSpeed adapters.
- Reusable: read-only analytics contracts, credential onboarding guidance, portable adapter/MCP boundary.
- Integration decision: adapt focused read-side code and fixtures; do not adopt its file-based product context as Lantern's database.
- Logging observed: the bounded CLI emits its result contract on stdout and
  structured error JSON on failure rather than using a logging framework.
  Lantern keeps stdout for parsing, captures bounded stderr diagnostics, and
  logs timeout/exit/parse failures through the shared logger after redacting
  injected environment secret values.

## BrandCrew

- Source: `https://github.com/E-mmanuelM/brandcrew`
- Inspected revision: `b64942513f4f4f2b93500fb9f90f561f321e6cb6`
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
- Inspected revision: `9bbd7d814729cdd0f5079811b30cb2e3f7dc8f67`
- License: Apache-2.0 wrapper with retained per-source licenses.
- Runtime: portable instruction skills with optional standard-library Python helpers.
- Reusable: a small audited subset covering product marketing, SEO, content quality, CRO, experiments, analytics, and referrals.
- Integration decision: selectively adapt and pin individual skills with provenance. Never install the full catalog into every agent.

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

## Adoption rules

- Record every copied file or materially adapted concept in `THIRD_PARTY.md` before merge.
- Preserve copyright/license notices for copied code.
- Prefer clean-room implementation of small concepts when copying would import unnecessary runtime assumptions.
- Upstream updates are explicit review events; no automated update may change executable prompts, permissions, or dependencies.
