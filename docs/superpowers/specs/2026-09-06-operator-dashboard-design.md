# Operator dashboard (Lantern shell)

Status: design approved in conversation 2026-09-06; implementation starts only after this file is reviewed.

This spec replaces the single Payload `LanternDashboard` snapshot dump with a
Lantern-owned operator product. It does not change execution authority.

## Purpose

An authenticated operator must, within a few seconds of opening `/`:

1. See what needs a human decision now.
2. Understand _why_ those items exist (spend, collector health, experiments
   concluding without learning).
3. Jump to the application workspace that can change the next belief, experiment,
   campaign, listing, or setup control.

The product answers: what did we believe, why did we act, what happened, what
did we learn, and what should we decide next?

## Locked decisions

| Topic                | Decision                                                                                                                                                 |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Host                 | **B** — Lantern operator shell in `apps/cms`. Payload session for auth.                                                                                  |
| Payload role         | Login, `users` / `media` / `learn-pages`, draft/preview/publish provider, command + Agents HTTP relay. Not the operator chrome.                          |
| Paperclip / OpenSoul | Later **separate** app. No Work/goals/tasks pages. Signed task bridge unchanged. Dashboard does not call Paperclip.                                      |
| Home                 | **Hybrid** — attention queue first, then at most four snapshot-honest charts.                                                                            |
| Chart data           | Home = point-in-time snapshot. Workspaces = batched 28-day measurement windows.                                                                          |
| Sitemap              | **App workspace is the place.** Short portfolio nav.                                                                                                     |
| Widgets              | Small custom Lantern kit + Recharts wrapper. Tailwind **only** on the operator route group. No Payload UI, shadcn, MUI, or second standalone UI package. |
| Writes               | Existing `POST /payload-api/lantern/commands` → `OperatorCommandService`.                                                                                |
| Reads                | CMS SELECT-only projection methods. Not one giant `snapshot()` per page.                                                                                 |

## Invariants (unchanged)

- Every record and query is application-scoped. Missing scope is an error.
- PostgreSQL is operational truth. Payload collections are not a ledger.
- Evidence is immutable; diffs and approvals bind exact digests.
- Dashboard role is `CONNECT` + `USAGE` + `SELECT` on source tables.
- Agents UI views and relays; fleet desired state stays in Lantern PostgreSQL.
- Production agents cannot rewrite their authorization from this UI.
- No store-listing provider writes (M08-S02) from this product.
- Do not invent a second organization model.

## Shell and routing

### Process and gateway

- Operator routes live in `apps/cms` (new Next.js route group), wrapped in a
  Lantern layout — not Payload `DefaultTemplate`.
- Unauthenticated requests go to Payload login, then return to the operator URL.
- Nginx: `/` serves the shell. `/admin` remains Payload collections.
- Public learn/preview routes are unchanged.
- The retired standalone Vite dashboard is not mounted from the gateway.
- `/admin/agents` and `/admin/agents/:agentKey` redirect to `/agents` so
  existing ops docs keep working until they are updated.

### Primary nav

| Label        | Route                          | Job                               |
| ------------ | ------------------------------ | --------------------------------- |
| Home         | `/`                            | Attention + snapshot charts       |
| Approvals    | `/approvals`                   | Cross-app exact-diff inbox        |
| Applications | `/applications`                | Portfolio cards; create draft app |
| Agents       | `/agents`, `/agents/:agentKey` | Existing fleet UI, new chrome     |
| Content      | `/admin`                       | Exit to Payload                   |

No Work, Analytics, or Paperclip items.

### Application workspace

Sticky application switcher. Application id is in the path.

| Tab         | Route                                      | Job                                                         |
| ----------- | ------------------------------------------ | ----------------------------------------------------------- |
| Overview    | `/applications/:applicationId`             | Belief, top opportunities, next decision, windowed charts   |
| Learning    | `/applications/:applicationId/learning`    | Rankings, dispose, weights, evaluate, outcomes              |
| Campaigns   | `/applications/:applicationId/campaigns`   | Plans, templates, deliverable readiness                     |
| Listing     | `/applications/:applicationId/listing`     | Current snapshot vs proposal, human diff                    |
| Measurement | `/applications/:applicationId/measurement` | Collectors, windowed series, report queueing                |
| Setup       | `/applications/:applicationId/setup`       | Profile, money, controls, connections, schedules, dangerous |

Unknown `:applicationId` → 404, not a blank workspace.

## Pages

### Home (`/`)

**Strip (exactly four):** attention count (length of the derived queue), pending
approvals, spend vs monthly ceiling, critical alerts.

**Attention queue (primary).** Server-derived union, newest/highest severity
first. Do **not** use `summary.attentionRequired` as this count (it omits
approvals, listing proposals, and product feedback).

| Kind                               | Source                                                                           | Jump                            |
| ---------------------------------- | -------------------------------------------------------------------------------- | ------------------------------- |
| Approval                           | `pendingApprovals`                                                               | `/approvals` (card)             |
| Critical / error alert             | `operationalAlerts`                                                              | Overview, or `/agents` if fleet |
| Failed or stale collection         | `measurement.collections`                                                        | `…/measurement`                 |
| Failed run / failed action         | `work`                                                                           | Overview                        |
| Blocked campaign deliverable       | `campaigns[].deliverables.readiness`                                             | `…/campaigns`                   |
| Listing proposal awaiting decision | `storeListingProposals` with `status: current`                                   | `…/listing`                     |
| Stale listing proposal             | `storeListingProposals` with `status: stale`                                     | `…/listing`                     |
| Dead-lettered projection           | projection summary                                                               | Overview                        |
| Draft ready to activate            | `onboardingState === "valid"`                                                    | `…/setup`                       |
| Untriaged product feedback         | `productFeedback` with `lifecycle: active` and `status: new`                     | `…/learning`                    |
| Urgent/high feedback still open    | `productFeedback` active, `priority` urgent or high, `status` new or considering | `…/learning`                    |

Each row: application, kind, one-line why, one jump. Empty: “Nothing needs you.
Open an application to steer.”

**Snapshot charts (at most four, point-in-time):**

1. Where is attention? — stacked bar by kind.
2. Where is spend? — per application spent / reserved / remaining ceiling.
3. Are collectors healthy? — healthy / stale / failed counts.
4. Is anything concluding without learning? — running vs concluded experiments;
   apps with no `latestLearning`.

No time-series, SHA prefixes, ISO dumps, JSON diffs, command forms, fleet table,
campaign/listing inventories, audit log, or setup on Home. Unhealthy fleet is a
badge + link to `/agents`.

### Applications (`/applications`)

Card per application: status, attention count, spend vs ceiling, latest learning
one-liner or “none.” Create application (disabled draft) lives here. Click opens
Overview. Not an 11-column table.

### Approvals (`/approvals`)

One card per pending item: application, kind (`asset` / `external_action`),
subject, risk, requested time. **Field-level diff** from structured
`previewDiff` (path, before, after). Digest is a short conflict token only.
Approve / reject + reason. Filter by application and kind. Empty: “No pending
approvals.”

### Application Overview

**Header (all workspace tabs):** name, slug, status, three kill switches,
spend vs ceiling, switcher. One primary lifecycle action when legal (Activate if
`valid`, Pause if `active`). Archive is Setup-only.

**Decision column:** (1) current belief from `latestLearning` or “No learning
recorded”; (2) top three `opportunityPlanning.rankings` with jumps to Learning;
(3) first attention item for this app, or “No pending decision.”

**Windowed charts (at most three, 28 days, app timezone):**

1. Did spend stay inside the ceiling? — settled + reserved vs daily pro-rata
   ceiling. Missing observations are gaps, not zeros.
2. What moved after the last concluded experiment? — only series that already
   exist. Omit the chart if none.
3. Are collectors keeping the window fresh? — last success vs `freshUntil`.

**Support cards:** collection health list, unready campaign deliverables,
listing version + open proposal, untriaged product-feedback count. No Agents
embed. No forms that belong on other tabs.

Empty draft: readiness checklist + “Finish Setup.” No empty chart frames.

### Learning

Full rankings, dispose + reason, ranking policy weights, evaluate. Experiment
lifecycle and attributable outcomes when present. Only place for weight sliders.
Not a Mnemon browser. Creative variants and content-review issues appear here
(or on the approval card) only when they block a decision — not as dump pages.

In-house product feedback (added in `f026426`, not Fider) lives here: list
active submissions, submit (`product_feedback.submit`), triage
(`product_feedback.triage` with `expectedVersion`). Privacy tombstones already
null the text via the current evidence pointer — do not show redacted/deleted
rows as actionable. Do not add a Feedback nav tab.

### Campaigns

Plan cards: objective, status, version, deliverable readiness. Instantiate from
templates. Existing create / instantiate / calendar / status commands sit on the
plan. Stale deliverable version refuses the whole calendar edit.

### Listing

Per platform: current snapshot vs open proposal. Human field diff. Evidence and
opportunity IDs link to Learning. Record-snapshot / create-proposal when those
commands exist. **No Apple/Google write controls.** Stale base revision refuses
and refreshes.

### Measurement

Collection cursors, run-now / health for existing connection commands, windowed
series for streams that have observations, GA4/GSC/store report queueing.
Customer-voice privacy is **not** here.

### Setup

Grouped, default collapsed except when Home sent the operator for activation
readiness:

- Profile — configuration
- Money & controls — budget, kill switches, lifecycle (including Archive)
- Connections — integrations
- Schedules
- Dangerous — memory rebuild, market-claim intake, customer-voice redact/delete
  (confirm required)

Product feedback submit/triage is **not** Setup (see Learning).

### Agents

Existing fleet list/detail/logs in the new chrome. View + command relay only.
Desired state stays in `eve_fleet_agents` / RunWisp.

### Content

Unchanged Payload `/admin`. The shell does not embed collection tables.

### Not pages

Audit log is not a nav item (optional Overview drawer later).
The retired standalone console has been removed.

## Data flow

### Writes

Browser → `POST /payload-api/lantern/commands` (Payload session, same-origin,
service bearer, actor `payload-user:{id}`) → Lantern
`/internal/payload/commands` → `OperatorCommandService`. No new Payload
collections. Idempotency: one key per UI gesture, retained across ambiguous
retries, submit disabled while in flight.

### Reads

CMS server, Payload session required, `LANTERN_DATABASE_URL` SELECT-only.
Page-scoped methods (names indicative):

| Method                              | Used by                                                       |
| ----------------------------------- | ------------------------------------------------------------- |
| `portfolioHome()`                   | Home — attention union, strip, four snapshot chart payloads   |
| `pendingApprovals()`                | Approvals                                                     |
| `applicationCards()`                | Applications list                                             |
| `applicationOverview(id)`           | Overview header, belief, top-3, next decision, support counts |
| `applicationChartWindow(id, range)` | Overview + Measurement charts                                 |
| `applicationLearning(id)`           | Learning — rankings, outcomes, product feedback               |
| `applicationCampaigns(id)`          | Campaigns                                                     |
| `applicationListing(id)`            | Listing                                                       |
| `applicationMeasurement(id)`        | Measurement (cursors, connections)                            |
| `applicationSetup(id)`              | Setup                                                         |

`applicationChartWindow` default range is 28 days, daily buckets, application
timezone, at most three metric series plus spend. SELECT from existing
`metric_observations` and settled spend. No interpolation. Empty series omitted.
Points include identity coverage and attribution confidence.

Missing application id on an app-scoped read is an error. Portfolio methods
load from listed applications; they do not infer “the whole company” from the
client.

The current `PostgresDashboardStore.snapshot()` is not the per-page read model.
It may remain as a test helper until cutover, then shrink or be removed.

After a command, revalidate the current page’s read only.

### Paperclip

No browser or CMS read of Paperclip/OpenSoul. If a run was created from a signed
task, Overview may show `origin: task` plus the stored id as text.

## Widgets and charts

**Styling:** Tailwind CSS v4, imported only from the operator layout
(`apps/cms/src/app/(operator)/`). Payload `/admin` keeps `@payloadcms/next/css`
and must not import Tailwind. Do not grow `dashboard.scss` for new pages.
Pages use utilities; do not add per-page stylesheets.

**Kit (React primitives in `apps/cms`, extract later only if copied):**
`PageHeader`, `Stat`, `Card`, `AttentionRow`, `FieldDiff`, `EmptyState`,
`Confirm`, `StatusPill`, form row. Native form controls; existing command
submit helper. Primitives are className composition, not a CSS component
library.

**Charts:** Recharts only, behind a wrapper that requires a non-empty series,
title (the question), axis units, legend when multiple series, and a caption
(source + window). Empty series → do not mount the chart. Gap ≠ 0.

**Do not add:** `@payloadcms/ui` in the shell, shadcn, MUI, hand-rolled SVG
chart engines, a second dashboard component library, a second global
CSS pipeline that reaches `/admin`.

## Errors and empty states

- No session → Payload login, return to the operator URL.
- Unknown application → 404.
- Read failure → page-level error + retry. Do not show another app’s cache.
- Chart window failure with header ok → “Window unavailable,” not a flat line.
- Attention derivation failure → error on Home strip/queue; no fallback to
  `summary.attentionRequired`.
- 401 / 403 on command → stop; sign in again; do not retry.
- 409 (stale listing, stale campaign, digest mismatch, already resolved) →
  “State changed — refresh,” reload that page, disable the old action. No new
  idempotency key.
- Ambiguous network drop after POST → keep the same key; “Confirm whether this
  applied” + refresh.
- Validation → inline. Policy/budget refusal → server message, not success.
- Archive, privacy delete, kill switch off → confirm on Setup.
- Approve/reject does not need a second confirm if the field diff is visible.
- Log command type, application id, actor id, approval/run ids. Never log
  secrets, listing body, or VOC content. Never swallow.

## Testing

Production path: assert derived attention, chart payloads, and command side
effects against an independent expectation.

**Store (PostgreSQL when the SQL matters):** attention union inclusion and
exclusion; isolation across applications; chart buckets/timezone/gaps/omitted
empty series; missing application id throws; micros precision preserved.

**Commands:** approve/reject removes the item from the next Approvals read;
409 does not mint a new idempotency key; duplicate click is one mutation;
unauthenticated / untrusted origin never reach upstream with a forged actor.

**UI:** Home empty copy; each attention kind jumps to the locked route; Home
has no time-series; Overview hides omitted charts; empty draft shows Setup CTA;
Approvals renders field diffs not JSON; Setup confirm for archive/privacy;
unknown id is 404.

**Refusal:** chart API does not invent series; Listing has no store-write
control; no Paperclip HTTP from operator pages; no second standalone operator console is mounted.

Focused Vitest first, then serialized real-PostgreSQL suites for new store
methods, then `./scripts/quality.sh`. No Payload chrome visual regression.
No live Paperclip E2E. No fake time-series generators.

## Out of scope

- Paperclip/OpenSoul fork, org UI, or replacing Payload login with Paperclip
  auth.
- M08-S02 approval-gated store writes.
- GrowthBook / PostHog product analytics UI.
- In-house A/B or stats engine.
- Adding a second standalone operator application to the gateway.
- Audit-log nav item, generic series explorer, dashboard widget marketplace.
- Embedding Payload collection tables in the shell.
- A Feedback nav tab or a second dump of `snapshot.productFeedback`.

## Delivery order (for the later implementation plan)

1. Shell, auth gate, Tailwind on the operator layout only, nav, nginx `/` →
   operator routes. Agents moved into chrome.
2. Page-scoped reads + `portfolioHome()` attention union. Home + Applications.
3. Approvals with `FieldDiff` + existing resolve commands.
4. Overview + `applicationChartWindow` + Recharts wrapper.
5. Learning, Campaigns, Listing, Measurement, Setup — move existing commands
   off the dump; delete `DashboardSnapshotView` dump sections as each tab
   replaces them.
6. Remove or shrink `snapshot()` once no production caller remains.

Each step must ship tested, usable software. Do not add a new dump section to
the old page while this lands.
