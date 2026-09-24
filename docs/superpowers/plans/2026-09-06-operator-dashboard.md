# Operator Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the Payload snapshot dump with a Lantern operator shell (Home, Approvals, application workspaces, Agents) that uses page-scoped SELECT reads, existing command relay, scoped Tailwind, and Recharts only when a series has points.

**Architecture:** CMS Next.js `(operator)` routes own `/`, `/approvals`, `/applications/:id…`, `/agents`. Payload keeps `/admin` (auth + collections). New dashboard-store methods assemble page reads; `deriveAttention()` is a pure function. Writes stay `POST /payload-api/lantern/commands`. Nginx proxies the new paths to the CMS instead of redirecting `/` to `/admin`.

**Tech Stack:** Next 16, React 19, Payload 3 session (`payload.auth`), Tailwind CSS v4 (operator layout only), Recharts, `@lantern/db` postgres-js, Vitest.

**Spec:** `docs/superpowers/specs/2026-09-06-operator-dashboard-design.md`

## Reconciliation status (2026-09-07)

The implementation has landed through Task 12. The checkboxes below preserve
the original test-first recipe; this table records delivered outcomes instead
of retroactively claiming how every procedural step was performed.

| Tasks | Outcome                                                            | Commits                                               |
| ----- | ------------------------------------------------------------------ | ----------------------------------------------------- |
| 1–3   | Authenticated shell, navigation, attention/home, applications      | `d27511d`, `1719923`, `4b4e094`                       |
| 4–5   | Approval inbox with human diffs; real chart-window reads           | `4bfcba6`, `38fef6b`                                  |
| 6     | Application overview and shared workspace header                   | `3f10f2a`, `dfcbe3f`                                  |
| 7–11  | Learning, campaigns, listing, measurement, and setup               | `a9eeddd`, `2dc74b6`, `aba5792`, `5f6a0c3`, `6fecff5` |
| 12    | Snapshot dump retired; operator pages are the production dashboard | `bdaba17`                                             |

Follow-on commit `1add604e` extended the Learning workspace with experiment
measurement binding, deterministic decision recording, and explicitly
confirmed accepted-decision materialization. It reuses the signed command relay
and authoritative domain services rather than introducing dashboard-owned
policy or persistence.

The next roadmap work remains production proofing and unfinished provider
adapters/automation. This follow-on adds a human operator seam only; it does not
satisfy a real-service gate or authorize autonomous store writes.

**Revision:** After `f026426` (in-house product intake). Feedback is Learning +
attention, not a new tab and not another dump section.

## Global Constraints

- Every app-scoped read throws if `applicationId` is missing.
- Home attention count is `attention.length` from `deriveAttention`, never `summary.attentionRequired`.
- Tailwind is imported only from `apps/cms/src/app/(operator)/`. Payload `/admin` must not import it.
- No `@payloadcms/ui`, shadcn, MUI, or second standalone dashboard component library in the shell.
- Empty chart series: do not mount the chart. Gap ≠ 0.
- No Paperclip/OpenSoul HTTP from operator pages.
- No M08-S02 store-write controls on Listing.
- Commands use one idempotency key per gesture; 409 does not mint a new key.
- Do not add sections to `DashboardSnapshotView` while this lands. The
  Product feedback dump added in `f026426` is retired in Task 12, not expanded.
- Prefer extracting existing `DashboardCommands` forms over rewriting them.

## File map

| Path                                                    | Responsibility                                                          |
| ------------------------------------------------------- | ----------------------------------------------------------------------- |
| `packages/db/src/operator-attention.ts`                 | Pure `deriveAttention` + types                                          |
| `packages/db/src/operator-reads.ts`                     | Page-scoped types + `PostgresDashboardStore` methods (or sibling class) |
| `packages/db/src/operator-charts.ts`                    | `applicationChartWindow` mapping                                        |
| `apps/cms/src/operator-auth.ts`                         | Payload session gate + login redirect                                   |
| `apps/cms/src/operator-ui/*.tsx`                        | Primitives + Recharts wrapper                                           |
| `apps/cms/src/app/(operator)/`                          | Shell layout, pages                                                     |
| `apps/cms/src/components/DashboardCommands.tsx`         | Split/move forms onto workspace pages; shrink                           |
| `deploy/nginx/lantern.conf`, `deploy/docker/nginx.conf` | Proxy `/` and operator prefixes                                         |

---

### Task 1: Operator shell, Tailwind, nginx, Agents chrome

**Files:**

- Create: `apps/cms/src/operator-auth.ts`
- Create: `apps/cms/src/app/(operator)/layout.tsx`
- Create: `apps/cms/src/app/(operator)/globals.css`
- Create: `apps/cms/src/app/(operator)/page.tsx` (stub Home until Task 3)
- Create: `apps/cms/src/app/(operator)/approvals/page.tsx` (stub)
- Create: `apps/cms/src/app/(operator)/applications/page.tsx` (stub)
- Create: `apps/cms/src/app/(operator)/applications/[applicationId]/page.tsx` (stub)
- Create: `apps/cms/src/app/(operator)/agents/page.tsx`
- Create: `apps/cms/src/app/(operator)/agents/[agentKey]/page.tsx`
- Create: `apps/cms/postcss.config.mjs`
- Create: `apps/cms/test/operator-auth.test.ts`
- Modify: `apps/cms/package.json` — add `tailwindcss`, `@tailwindcss/postcss`
- Modify: `apps/cms/src/app/(site)/page.tsx` — **delete** (operator owns `/`)
- Modify: `apps/cms/payload.config.ts` — remove `afterNavLinks` AgentsNavLink; keep Payload `agentsFleet`/`agentDetail` as redirects or remove after `/agents` works
- Modify: `apps/cms/src/components/AgentsFleetView.tsx` and `AgentDetailView.tsx` — `redirect` to `/agents` and `/agents/:agentKey`
- Modify: `deploy/nginx/lantern.conf` and `deploy/docker/nginx.conf`
- Modify: `docs/eve-fleet-operations.md` — `/agents` is canonical; `/admin/agents` redirects
- Test: `apps/cms/test/operator-auth.test.ts`, `apps/cms/test/agents-fleet.test.tsx` (update hrefs)

**Interfaces:**

- Consumes: `payload.auth({ headers })` as in `apps/cms/src/app/(site)/preview/learn/[applicationSlug]/[locale]/[slug]/page.tsx`
- Produces: `requireOperatorUser(): Promise<{ id: string }>` — redirects if unauthenticated; `operatorLoginPath(nextPath: string): string`

- [ ] **Step 1: Write the failing auth test**

```ts
import { describe, expect, it } from "vitest";
import { operatorLoginPath } from "../src/operator-auth.js";

describe("operatorLoginPath", () => {
  it("sends the operator back to the requested path after Payload login", () => {
    expect(operatorLoginPath("/approvals")).toBe(
      "/admin/login?redirect=%2Fapprovals",
    );
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run apps/cms/test/operator-auth.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement auth helper**

```ts
export function operatorLoginPath(nextPath: string): string {
  return `/admin/login?redirect=${encodeURIComponent(nextPath)}`;
}
```

`requireOperatorUser` uses `headers()`, `getPayload({ config })`, `payload.auth`. If `!authentication.user`, `redirect(operatorLoginPath(pathname))`. Never `notFound()` for missing session (that is the preview-page pattern; operators must see login).

- [ ] **Step 4: Add Tailwind scoped to the operator layout**

`apps/cms/src/app/(operator)/globals.css`:

```css
@import "tailwindcss";
```

`layout.tsx` is the only file that imports `./globals.css`. Do not import it from `(payload)/layout.tsx` or `(site)/layout.tsx`.

`postcss.config.mjs`:

```js
export default {
  plugins: {
    "@tailwindcss/postcss": {},
  },
};
```

Install from `apps/cms`: `pnpm add tailwindcss @tailwindcss/postcss`.

Nav links (use Next `Link`): Home `/`, Approvals `/approvals`, Applications `/applications`, Agents `/agents`, Content `/admin`.

Stub pages render `<h1>` only so routing exists.

`/agents` and `/agents/[agentKey]` render existing `AgentsFleetContent` / `AgentDetailContent` **without** `DefaultTemplate`.

- [ ] **Step 5: Nginx**

Replace `location = / { return 302 /admin; }` in both nginx files with a proxy to the CMS (same headers as `/admin`). Add `location ^~ /approvals`, `/applications`, `/agents` (and `/preview/` if not already covered) proxying to CMS. Leave `location / { return 404; }` for unknown paths. Keep `/api/` on Lantern server.

- [ ] **Step 6: Delete `(site)/page.tsx`. Redirect Payload agent views to `/agents`.**

- [ ] **Step 7: Run auth + agents tests**

Run: `pnpm exec vitest run apps/cms/test/operator-auth.test.ts apps/cms/test/agents-fleet.test.tsx`
Expected: PASS. Update agents tests that assert `/admin/agents` hrefs to `/agents` except the redirect case.

- [ ] **Step 8: Commit**

```bash
git add apps/cms deploy/nginx deploy/docker/nginx.conf docs/eve-fleet-operations.md
git commit -m "$(cat <<'EOF'
feat(cms): add operator shell routes and scoped Tailwind

Serve the Lantern operator product at / with Payload login, and stop redirecting the gateway root to the CMS admin chrome.
EOF
)"
```

---

### Task 2: `deriveAttention` and page-scoped home/card reads

**Files:**

- Create: `packages/db/src/operator-attention.ts`
- Create: `packages/db/test/operator-attention.test.ts`
- Modify: `packages/db/src/dashboard-store.ts` — add `portfolioHome()` and `applicationCards()`
- Modify: `packages/db/src/index.ts` — already exports dashboard-store; export attention types from dashboard-store or attention file
- Modify: `packages/db/src/index.ts` if a new file needs `export * from "./operator-attention.js"`
- Test: `packages/db/test/operator-attention.test.ts`
- Test: extend `packages/db/test/dashboard-store.test.ts` for `portfolioHome` mapping with the existing SQL mock style

**Interfaces:**

- Consumes: snapshot-shaped slices already loaded today (applications, pendingApprovals, operationalAlerts, campaigns, storeListingProposals, `productFeedback` from `f026426`, projection dead letters)
- Produces:

```ts
export type AttentionKind =
  | "approval"
  | "alert"
  | "collection"
  | "failed_work"
  | "blocked_deliverable"
  | "listing_proposal"
  | "stale_listing_proposal"
  | "dead_letter"
  | "ready_to_activate"
  | "product_feedback";

export type AttentionItem = {
  id: string;
  applicationId: string | null; // null only for genuine fleet-scoped alerts
  applicationName: string;
  kind: AttentionKind;
  severity: "critical" | "error" | "warning" | "info";
  title: string;
  href: string;
  occurredAt: string;
};

export type DeadLetteredProjection = {
  applicationId: string;
  applicationName: string;
  count: number;
  occurredAt: string;
};

export function deriveAttention(input: AttentionSources): AttentionItem[];

export type PortfolioHome = {
  generatedAt: string;
  strip: {
    attentionCount: number;
    pendingApprovals: number;
    spentMicros: string;
    monthlyLimitMicros: string;
    criticalAlerts: number;
  };
  attention: readonly AttentionItem[];
  charts: {
    attentionByKind: readonly { kind: AttentionKind; count: number }[];
    spendByApplication: readonly {
      applicationId: string;
      name: string;
      spentMicros: string;
      reservedMicros: string;
      remainingMicros: string;
    }[];
    collectorHealth: { healthy: number; stale: number; failed: number };
    learning: {
      experimentsRunning: number;
      experimentsConcluded: number;
      applicationsWithoutLearning: number;
    };
  };
};

export type ApplicationCard = {
  id: string;
  name: string;
  slug: string;
  onboardingState: DashboardApplication["onboardingState"];
  attentionCount: number;
  spentMicros: string;
  monthlyLimitMicros: string;
  latestLearning: string | null;
};
```

`href` values must match the spec: `/approvals` for approvals; `/applications/:id` for failed work / alerts / dead letters; `/applications/:id/measurement` for collections; `/applications/:id/campaigns` for blocked deliverables; `/applications/:id/listing` for listing proposals; `/applications/:id/setup` for `valid` drafts; `/applications/:id/learning` for `product_feedback`. Fleet-scoped alerts (`applicationId == null`) use `/agents`.

Dead-letter attention is supplied as application-scoped projection rows, not a
portfolio total. Never invent an application scope: unscoped infrastructure
dead letters remain operational telemetry until the dashboard has a truthful
system-level destination.

Product feedback attention (one row per matching submission, kind `product_feedback`): `lifecycle === "active"` and (`status === "new"` or (`priority` is `high` or `urgent` and `status` is `new` or `considering`)). Exclude `resolved`, `dismissed`, `planned`, and redacted/deleted lifecycle. Do not emit two rows for the same id.

`strip.attentionCount` **must** be `attention.length`.

- [ ] **Step 1: Write failing deriveAttention tests**

Cover at least: one of each kind is included; a healthy collection is excluded; a `stale` listing proposal uses kind `stale_listing_proposal`; a `current` proposal uses `listing_proposal`; approval rows increment count; `status: new` active feedback is included and jumps to `/applications/:id/learning`; `resolved` or `lifecycle: redacted` feedback is excluded; the function does not read `summary.attentionRequired`.

```ts
it("does not count a healthy collection as attention", () => {
  const items = deriveAttention({
    applications: [appWithHealthyCollection],
    pendingApprovals: [],
    operationalAlerts: [],
    campaigns: [],
    storeListingProposals: [],
    deadLetteredProjections: [],
  });
  expect(items.filter((item) => item.kind === "collection")).toEqual([]);
});
```

- [ ] **Step 2: Run to verify fail**

Run: `pnpm exec vitest run packages/db/test/operator-attention.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `deriveAttention`**

Pure function only. Sort newest/highest severity first: critical, error, warning, info; then `occurredAt` descending.

- [ ] **Step 4: Implement `portfolioHome()` and `applicationCards()`**

Load only what those pages need (do not join content reviews, drafts, variants, publications, audit activity). Reuse existing SQL fragments from `snapshot()` where possible; do not call `snapshot()` internally.

`applicationCards()` maps each app through `deriveAttention` for that app only (`attentionCount`).

If `applicationId` is passed as `""` or omitted on a future app-scoped method, throw. Not required on these two portfolio methods.

- [ ] **Step 5: Mock-SQL test that `portfolioHome().strip.attentionCount === attention.length` when an approval exists and `summarize().attentionRequired` would be 0**

- [ ] **Step 6: Run tests**

Run: `pnpm exec vitest run packages/db/test/operator-attention.test.ts packages/db/test/dashboard-store.test.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add packages/db/src/operator-attention.ts packages/db/src/dashboard-store.ts packages/db/src/index.ts packages/db/test
git commit -m "$(cat <<'EOF'
feat(db): derive operator attention separately from snapshot totals

Home must count the real decision queue, including approvals and listing proposals that the old attentionRequired heuristic missed.
EOF
)"
```

---

### Task 3: Home and Applications UI

**Files:**

- Create: `apps/cms/src/operator-ui/stat.tsx`
- Create: `apps/cms/src/operator-ui/card.tsx`
- Create: `apps/cms/src/operator-ui/page-header.tsx`
- Create: `apps/cms/src/operator-ui/attention-row.tsx`
- Create: `apps/cms/src/operator-ui/empty-state.tsx`
- Create: `apps/cms/src/operator-ui/status-pill.tsx`
- Create: `apps/cms/src/components/OperatorHome.tsx`
- Create: `apps/cms/src/components/OperatorApplications.tsx`
- Create: `apps/cms/src/components/CreateApplicationControls.tsx` — **move** from `DashboardCommands.tsx` (or re-export) so Applications can create a draft
- Modify: `apps/cms/src/app/(operator)/page.tsx` — load `portfolioHome()`, render `OperatorHome`
- Modify: `apps/cms/src/app/(operator)/applications/page.tsx` — load `applicationCards()` + create form
- Create: `apps/cms/test/operator-home.test.tsx`
- Create: `apps/cms/test/operator-applications.test.tsx`

**Interfaces:**

- Consumes: `PortfolioHome`, `ApplicationCard` from Task 2; `getLanternDashboardStore()` from `apps/cms/src/lantern-dashboard-store.ts`
- Produces: `OperatorHome({ home: PortfolioHome })`, `OperatorApplications({ cards: readonly ApplicationCard[] })`

Home snapshot charts (point-in-time): render four **CSS/flex bars or definition lists** in this task if Recharts is not added yet — **or** skip chart marks and show titled `<Card>` counts. Do **not** add Recharts here (Task 5). Do **not** draw time-series.

Empty attention copy must be exactly: `Nothing needs you. Open an application to steer.`

- [ ] **Step 1: Write failing Home render test**

```tsx
it("shows the empty attention copy when the union is empty", () => {
  const html = renderToStaticMarkup(<OperatorHome home={emptyPortfolioHome} />);
  expect(html).toContain("Nothing needs you. Open an application to steer.");
});

it("links a collection attention row to the measurement workspace", () => {
  const html = renderToStaticMarkup(
    <OperatorHome home={homeWithStaleCollection} />,
  );
  expect(html).toContain(
    "/applications/11111111-1111-4111-8111-111111111111/measurement",
  );
});
```

Also assert the four strip labels exist and the HTML does not contain `recharts` / `svg` time-series paths.

- [ ] **Step 2: Run to verify fail**

Run: `pnpm exec vitest run apps/cms/test/operator-home.test.tsx`
Expected: FAIL — `OperatorHome` missing.

- [ ] **Step 3: Implement primitives with Tailwind classNames only (no new scss)**

- [ ] **Step 4: Implement OperatorHome and OperatorApplications**

Applications empty learning: show `none`. Create-application uses the existing command `application.create` via `submitLanternCommand`.

- [ ] **Step 5: Wire server pages with `requireOperatorUser()` then store reads**

- [ ] **Step 6: Run tests**

Run: `pnpm exec vitest run apps/cms/test/operator-home.test.tsx apps/cms/test/operator-applications.test.tsx`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add apps/cms/src/operator-ui apps/cms/src/components/OperatorHome.tsx apps/cms/src/components/OperatorApplications.tsx apps/cms/src/app/\(operator\) apps/cms/test/operator-home.test.tsx apps/cms/test/operator-applications.test.tsx
git commit -m "$(cat <<'EOF'
feat(cms): render operator home attention and application cards

Give operators a decision queue and a portfolio of apps instead of the snapshot dump as the first screen.
EOF
)"
```

---

### Task 4: Approvals and FieldDiff

**Files:**

- Create: `apps/cms/src/operator-ui/field-diff.tsx`
- Create: `apps/cms/src/components/OperatorApprovals.tsx`
- Modify: `packages/db/src/dashboard-store.ts` — `pendingApprovals()` (same mapping as today’s snapshot approvals)
- Modify: `apps/cms/src/app/(operator)/approvals/page.tsx`
- Create: `apps/cms/test/operator-approvals.test.tsx`
- Modify: extract resolve logic from `PendingApprovalCard` in `DashboardCommands.tsx` into `OperatorApprovals` (keep command types identical)

**Interfaces:**

- Consumes: `DashboardPendingApproval` (`kind`, `approvalId`, `actionId`, `previewDiff: JsonDiffEntry[] | null`)
- Produces: `FieldDiff({ entries: readonly JsonDiffEntry[] })` — path joined with `.`, type, before=`oldValue`, after=`value`. Never `JSON.stringify` the array.

Commands (copy from `DashboardCommands.tsx`):

```ts
// asset
{ type: "approval.resolve", applicationId, approvalId, input: { status, reason } }
// external_action
{ type: "external_action.resolve", applicationId, actionId, input: { status, reason } }
```

Generate one `crypto.randomUUID()` idempotency key per card mount (or per first click) and reuse it on retry. On 409, show `State changed — refresh` and `router.refresh()`; do not generate a new key.

- [ ] **Step 1: Write failing FieldDiff + Approvals tests**

```tsx
it("renders field-level before and after, not a JSON blob of the entries", () => {
  const html = renderToStaticMarkup(
    <FieldDiff
      entries={[
        { type: "CHANGE", path: ["title"], oldValue: "Old", value: "New" },
      ]}
    />,
  );
  expect(html).toContain("title");
  expect(html).toContain("Old");
  expect(html).toContain("New");
  expect(html).not.toContain('[{"type"');
});
```

Also: empty list copy `No pending approvals.`; approve button `data-action="approve"` remains for command tests if you keep those selectors.

- [ ] **Step 2: Run to verify fail**

Run: `pnpm exec vitest run apps/cms/test/operator-approvals.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement FieldDiff, OperatorApprovals, `pendingApprovals()`, page**

- [ ] **Step 4: Run tests plus existing `apps/cms/test/dashboard-commands.test.tsx` if resolve helpers moved**

Run: `pnpm exec vitest run apps/cms/test/operator-approvals.test.tsx apps/cms/test/dashboard-commands.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git commit -m "$(cat <<'EOF'
feat(cms): add operator approvals inbox with field diffs

Operators decide against structured before/after, not a JSON details dump.
EOF
)"
```

---

### Task 5: Chart window read + Recharts wrapper

**Files:**

- Create: `packages/db/src/operator-charts.ts`
- Create: `packages/db/test/operator-charts.test.ts`
- Modify: `packages/db/src/dashboard-store.ts` — `applicationChartWindow(applicationId, range)`
- Create: `apps/cms/src/operator-ui/chart.tsx`
- Create: `apps/cms/test/operator-chart.test.tsx`
- Modify: `apps/cms/package.json` — add `recharts`
- Modify: `THIRD_PARTY.md` — Recharts entry (MIT, version pinned from package.json, used only in `chart.tsx`)

**Interfaces:**

- Consumes: `metric_observations` via existing `PostgresMeasurementStore.listObservations(applicationId)` or a dedicated window SQL; current month spend from the application row (header, not invented daily points)
- Produces:

```ts
export type ChartRange = { start: Date; end: Date; timezone: string };

export type ChartPoint = {
  start: string; // ISO date (bucket start)
  value: number;
  identityCoverage: number | null;
  attributionConfidence: number | null;
};

export type ChartSeries = {
  id: string;
  title: string;
  unit: string;
  points: readonly ChartPoint[];
};

export type ApplicationChartWindow = {
  applicationId: string;
  range: { start: string; end: string; timezone: string };
  spend: ChartSeries | null; // null if no daily spend observations
  metrics: readonly ChartSeries[]; // max 3; omit empty
  collectors: readonly {
    provider: string;
    stream: string;
    status: "never" | "healthy" | "stale" | "failed";
    lastSuccessAt: string | null;
    freshUntil: string | null;
  }[];
};

export function applicationChartWindow(
  this: PostgresDashboardStore,
  applicationId: string,
  range?: { days?: number },
): Promise<ApplicationChartWindow>;
```

Rules to implement in `operator-charts.ts` (unit-testable):

- Throw if `applicationId` is empty.
- Default `days = 28`. Bucket by calendar day in `timezone` (application timezone from the app row).
- A day with no observation is **absent** from `points` (not `value: 0`).
- A series with `points.length === 0` is omitted (`metrics` does not include it; `spend` is `null`).
- At most three metric series (stable order: most recently updated series first).
- Do not invent a daily spend series by dividing `spentMicros` by 28.

`Chart` wrapper:

```tsx
type ChartProps = {
  title: string;
  caption: string;
  series: readonly ChartSeries[];
};
```

If `series.length === 0` or every series has empty points, return `null`.

- [ ] **Step 1: Write failing mapper tests**

```ts
it("omits a series that has no points in range", () => {
  const window = mapChartWindow({
    applicationId: "11111111-1111-4111-8111-111111111111",
    timezone: "UTC",
    rangeDays: 28,
    observations: [],
    collectors: [],
  });
  expect(window.metrics).toEqual([]);
  expect(window.spend).toBeNull();
});

it("does not fill missing days with zero", () => {
  const window = mapChartWindow({
    /* two observations on day 1 and day 4 only */
  });
  expect(window.metrics[0]?.points.map((p) => p.start)).toEqual([
    "2026-08-01",
    "2026-08-04",
  ]);
});
```

- [ ] **Step 2: Run to verify fail**

Run: `pnpm exec vitest run packages/db/test/operator-charts.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement mapper + store method + Chart wrapper**

`pnpm add recharts --filter @lantern/cms`

- [ ] **Step 4: Chart wrapper test — empty series returns null; non-empty includes title and caption**

- [ ] **Step 5: Run tests**

Run: `pnpm exec vitest run packages/db/test/operator-charts.test.ts apps/cms/test/operator-chart.test.tsx`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git commit -m "$(cat <<'EOF'
feat(db): add application chart windows without inventing zeros

Charts can only plot stored observations, so a missing day stays a gap and an empty series never reaches the operator page.
EOF
)"
```

---

### Task 6: Application Overview

**Files:**

- Modify: `packages/db/src/dashboard-store.ts` — `applicationOverview(applicationId)`
- Create: `apps/cms/src/components/OperatorOverview.tsx`
- Create: `apps/cms/src/components/ApplicationWorkspaceHeader.tsx` (shared header + switcher)
- Modify: `apps/cms/src/app/(operator)/applications/[applicationId]/layout.tsx` — header + tab nav
- Modify: `apps/cms/src/app/(operator)/applications/[applicationId]/page.tsx`
- Create: `apps/cms/src/app/(operator)/applications/[applicationId]/not-found.tsx`
- Create: `apps/cms/test/operator-overview.test.tsx`

**Interfaces:**

- Consumes: `applicationOverview(id)`, `applicationChartWindow(id)`, `applicationCards()` for the switcher
- Produces:

```ts
export type ApplicationOverview = {
  id: string;
  name: string;
  slug: string;
  onboardingState: DashboardApplication["onboardingState"];
  controls: DashboardApplication["controls"];
  monthlyLimitMicros: string;
  spentMicros: string;
  reservedMicros: string;
  readiness: DashboardApplication["readiness"];
  latestLearning: DashboardApplication["lifecycle"] extends infer L
    ? L extends { latestLearning: infer X }
      ? X
      : null
    : null;
  topOpportunities: readonly {
    opportunityId: string;
    title: string;
    score: number;
  }[];
  nextDecision: AttentionItem | null;
  support: {
    staleOrFailedCollections: number;
    unreadyDeliverables: number;
    listingSummary: string | null;
    untriagedFeedback: number;
  };
};
```

Throw if `applicationId` is empty. Return `null` from the store if the application does not exist; the page calls `notFound()`.

Header: Activate only when `onboardingState === "valid"`; Pause only when status/onboarding is active; no Archive.

Empty draft (`!latestLearning` and no collections and draft): show readiness issues + link “Finish Setup” to `./setup`. Do not mount `Chart` with empty series.

- [ ] **Step 1: Write failing Overview tests**

- empty draft shows Finish Setup and does not contain `recharts`
- belief card shows `No learning recorded.` when `latestLearning` is null
- top opportunity links to `/applications/:id/learning`
- when `chartWindow.metrics` is empty, no chart title `What moved after the last concluded experiment?`

- [ ] **Step 2: Run to verify fail**

Run: `pnpm exec vitest run apps/cms/test/operator-overview.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implement store method, header, overview, layout tabs**

Tabs: Overview `.`, Learning `./learning`, Campaigns `./campaigns`, Listing `./listing`, Measurement `./measurement`, Setup `./setup`. Stub the not-yet-built tabs with `<h1>` so links work.

- [ ] **Step 4: Run tests**

Run: `pnpm exec vitest run apps/cms/test/operator-overview.test.tsx packages/db/test/dashboard-store.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git commit -m "$(cat <<'EOF'
feat(cms): add application overview as the learning cockpit

Steer one app from belief, ranked opportunities, and the next decision without mounting setup forms.
EOF
)"
```

---

### Task 7: Learning workspace

**Files:**

- Modify: `packages/db/src/dashboard-store.ts` — `applicationLearning(applicationId)` returns `opportunityPlanning` + lifecycle experiment counts + that app’s `productFeedback` (from `PostgresProductFeedbackStore.list`) + variant/review items **only if** they block a decision (failed review on a pending asset). Otherwise omit.
- Create: `apps/cms/src/app/(operator)/applications/[applicationId]/learning/page.tsx`
- Move from `DashboardCommands.tsx`: `OpportunityPlanningControls`, `OpportunityCard`, `ProductFeedbackControls` into `apps/cms/src/components/OperatorLearning.tsx`
- Create: `apps/cms/test/operator-learning.test.tsx`
- Modify: `apps/cms/test/dashboard-commands.test.tsx` — import from new module or keep re-export

**Interfaces:**

- Consumes: existing opportunity commands (`opportunity.ranking.configure`, evaluate, dispose) and product-feedback commands (`product_feedback.submit`, `product_feedback.triage` with `expectedVersion`) already issued by those forms
- Produces: Learning page is the **only** place with ranking weight sliders and product-feedback submit/triage. A 409 from stale `expectedVersion` uses the same “State changed — refresh” rule as Task 4.

- [ ] **Step 1: Write test that weight inputs are on Learning markup and not on OperatorOverview markup**

- [ ] **Step 2: Run to verify fail**

- [ ] **Step 3: Move forms; wire page; empty rankings copy `No ranked opportunities.`; empty feedback copy `No product feedback has been recorded.` (same words as today’s dump, on Learning only). Do not render redacted/deleted rows as triage targets.**

- [ ] **Step 4: Run `apps/cms/test/operator-learning.test.tsx` and opportunity-related dashboard-commands tests**

- [ ] **Step 5: Commit**

```bash
git commit -m "$(cat <<'EOF'
feat(cms): move opportunity planning onto the learning workspace

Keep ranking weights and dispositions next to outcomes instead of repeating them on every application card.
EOF
)"
```

---

### Task 8: Campaigns workspace

**Files:**

- Modify: `dashboard-store.ts` — `applicationCampaigns(applicationId)` returns that app’s campaigns + templates only
- Create: `apps/cms/src/app/(operator)/applications/[applicationId]/campaigns/page.tsx`
- Create: `apps/cms/src/components/OperatorCampaigns.tsx`
- Create: `apps/cms/test/operator-campaigns.test.tsx`

**Interfaces:**

- Consumes: existing campaign commands already on `OperatorCommandService` (create, instantiate, status, calendar). If those forms are not in `DashboardCommands` today, ship **read-only** cards plus links to the public operator API is **not** allowed — only existing Payload commands. If a command UI does not exist yet, cards are read-only (spec: do not invent a campaign engine).
- Produces: plan cards with deliverable `readiness.state` and issues

- [ ] **Step 1: Test a blocked deliverable lists the readiness issue text and does not JSON-dump the brief**

- [ ] **Step 2: Implement read + cards; attach existing commands only if they already exist as client forms**

- [ ] **Step 3: Run tests**

- [ ] **Step 4: Commit**

```bash
git commit -m "$(cat <<'EOF'
feat(cms): show application campaign readiness on its own page

Operators can see blocked deliverables without scrolling a portfolio dump.
EOF
)"
```

---

### Task 9: Listing workspace

**Files:**

- Modify: `dashboard-store.ts` — `applicationListing(applicationId)`
- Create: `apps/cms/src/app/(operator)/applications/[applicationId]/listing/page.tsx`
- Create: `apps/cms/src/components/OperatorListing.tsx`
- Create: `apps/cms/test/operator-listing.test.tsx`

**Interfaces:**

- Consumes: `StoreListingSnapshot`, `StoreListingProposal` (`status: "current" | "stale"`, `diff: JsonDiffEntry[]`)
- Produces: per-platform current snapshot vs proposal; `FieldDiff` for `proposal.diff`; evidence/opportunity ids as `<a href=".../learning">`

**Refusal:** no button whose command would call Apple/Google write APIs. Tests assert the HTML does not contain `store.listing.write` or “Submit to store”.

- [ ] **Step 1: Write tests for current vs stale, FieldDiff usage, no store-write control**

- [ ] **Step 2: Implement**

- [ ] **Step 3: Run tests**

- [ ] **Step 4: Commit**

```bash
git commit -m "$(cat <<'EOF'
feat(cms): add store listing workspace with human diffs

Show current vs proposed listing fields and refuse to pretend store writes exist.
EOF
)"
```

---

### Task 10: Measurement workspace

**Files:**

- Modify: `dashboard-store.ts` — `applicationMeasurement(applicationId)`
- Create: `apps/cms/src/app/(operator)/applications/[applicationId]/measurement/page.tsx`
- Create: `apps/cms/src/components/OperatorMeasurement.tsx`
- Move from `DashboardCommands.tsx`: `Ga4CollectionControls`, `SearchConsoleCollectionControls`, `StoreReportCollectionControls`, connection health buttons that belong to collectors
- Create: `apps/cms/test/operator-measurement.test.tsx`

**Interfaces:**

- Consumes: `applicationMeasurement` + `applicationChartWindow`
- Produces: cursor list + windowed `Chart` for series that have points; privacy controls are **not** mounted here

- [ ] **Step 1: Test that redact/delete copy does not appear; a failed cursor shows `errorMessage`; Chart omitted when window.metrics is empty**

- [ ] **Step 2: Implement**

- [ ] **Step 3: Run tests**

- [ ] **Step 4: Commit**

```bash
git commit -m "$(cat <<'EOF'
feat(cms): move collection freshness and series onto measurement

Keep dangerous privacy actions off the freshness page.
EOF
)"
```

---

### Task 11: Setup workspace

**Files:**

- Modify: `dashboard-store.ts` — `applicationSetup(applicationId)`
- Create: `apps/cms/src/app/(operator)/applications/[applicationId]/setup/page.tsx`
- Create: `apps/cms/src/components/OperatorSetup.tsx`
- Create: `apps/cms/src/operator-ui/confirm.tsx`
- Move remaining `DashboardCommands` forms: configuration, budget, controls, lifecycle (Archive), integrations (non-collector CRUD), schedules, memory rebuild, market-claim, customer-voice privacy. **Do not** move `ProductFeedbackControls` here (Task 7).
- Create: `apps/cms/test/operator-setup.test.tsx`

**Interfaces:**

- Consumes: existing command types those forms already POST
- Produces: grouped sections Profile, Money & controls, Connections, Schedules, Dangerous. Default all `<details>` closed unless `searchParams.section` is set (Home jump for activation uses `?section=profile`).

`Confirm` required before Archive, privacy delete/redact, and turning a kill switch off.

- [ ] **Step 1: Tests — Archive button disabled until confirm; Overview fixture still has no Archive; privacy controls present**

- [ ] **Step 2: Implement**

- [ ] **Step 3: Run setup + dashboard-commands tests (update imports)**

- [ ] **Step 4: Commit**

```bash
git commit -m "$(cat <<'EOF'
feat(cms): confine configuration and dangerous actions to setup

Activation, budgets, and privacy stops repeating on every operational page.
EOF
)"
```

---

### Task 12: Retire the snapshot dump

**Files:**

- Modify: `apps/cms/src/components/DashboardSnapshotView.tsx` — replace body with a short notice + link to `/` **or** delete and point Payload dashboard view at a redirect
- Modify: `apps/cms/payload.config.ts` — `admin.components.views.dashboard` → redirect component to `/`
- Modify: `apps/cms/src/components/LanternDashboard.tsx` — `redirect("/")`
- Modify: `apps/cms/test/dashboard-view.test.ts` — assert redirect or retire tests that required dump sections
- Modify: `packages/db/src/dashboard-store.ts` — if nothing production-calls `snapshot()`, delete it and the giant join; keep host-routing helpers used by `(site)/learn`
- Modify: `docs/architecture.md` Payload operator dashboard section — describe the shell, not the dump
- Modify: `README.md` — root URL is the operator shell, not `/admin`

**Interfaces:**

- Consumes: all Task 3–11 pages as the production UI
- Produces: no production caller of `snapshot()` except tests you intentionally keep

- [ ] **Step 1: Grep for `.snapshot(` and `DashboardSnapshotView`**

Only `LanternDashboard`, tests, and `(site)/learn` host helper should remain. Learn host routing is `applicationSlugForHost` on the same store — **do not delete that**.

- [ ] **Step 2: Redirect Payload dashboard view to `/`. Delete dump sections including Product feedback (`f026426`). Update tests (`dashboard-view.test.ts` feedback cases move to `operator-learning.test.tsx` or die).**

- [ ] **Step 3: Run**

Run: `pnpm exec vitest run apps/cms/test packages/db/test/dashboard-store.test.ts packages/db/test/operator-attention.test.ts packages/db/test/operator-charts.test.ts`
Then: `./scripts/quality.sh`

Expected: PASS. With `LANTERN_INTEGRATION_TESTS=1`, use the guarded normal
`DATABASE_URL` and run `packages/db/test/dashboard-store.integration.test.ts`
**alone** (do not parallelize with other extension-installing suites).

- [ ] **Step 4: Commit**

```bash
git commit -m "$(cat <<'EOF'
feat(cms): retire the operational snapshot dump

The Payload admin home now hands off to the operator shell, which is the only production dashboard read path.
EOF
)"
```

---

## Spec coverage

| Spec section                                                 | Task           |
| ------------------------------------------------------------ | -------------- |
| Shell, nav, nginx, Payload login                             | 1              |
| Agents in new chrome + `/admin/agents` redirect              | 1              |
| Tailwind operator-only                                       | 1              |
| `deriveAttention`, Home strip/queue, snapshot chart payloads | 2–3            |
| Applications cards + create                                  | 3              |
| Approvals + FieldDiff + commands                             | 4              |
| Chart window + Recharts wrapper + no invented zeros          | 5              |
| Overview cockpit + header + 404                              | 6              |
| Learning / Campaigns / Listing / Measurement / Setup         | 7–11           |
| Product feedback attention + Learning intake/triage          | 2, 7           |
| No store writes, privacy on Setup, Paperclip absent          | 9–11           |
| Retire `snapshot()` dump                                     | 12             |
| Testing bar (isolation, 409 key, empty charts)               | 2, 4, 5, 6, 12 |

## Placeholder / consistency notes

- Method names (`portfolioHome`, `applicationChartWindow`, `deriveAttention`) are the names later tasks must use.
- `AttentionKind` is defined in Task 2; do not rename in UI tests.
- Listing proposal statuses are `current` | `stale` only.
- Spend time-series is optional (`null`); header spend is always current month totals from the application row.
