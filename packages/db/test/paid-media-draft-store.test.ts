import type { PaidMediaDraftSpec } from "@lantern/contracts";
import type { PaidMediaSimulation } from "@lantern/core";
import type { Sql } from "postgres";
import { describe, expect, it } from "vitest";
import type { BudgetQuote } from "../src/budget-store.js";
import {
  PaidMediaDraftConflictError,
  PaidMediaDraftNotFoundError,
  PaidMediaDraftStaleRevisionError,
  PostgresPaidMediaDraftStore,
  type PaidMediaDraftRevisionInput,
} from "../src/paid-media-draft-store.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const bindingId = "22222222-2222-4222-8222-222222222222";
const campaignId = "33333333-3333-4333-8333-333333333333";
const assetId = "44444444-4444-4444-8444-444444444444";
const primary = "55555555-5555-4555-8555-555555555555";
const guardrail = "66666666-6666-4666-8666-666666666666";
const createdAt = new Date("2026-09-10T12:00:00.000Z");

type Row = Record<string, unknown>;
type Fragment = PromiseLike<Row[]> & { text: string; values: unknown[] };

/**
 * In-memory stand-in for the draft tables. It interprets exactly the
 * statements the store issues, so the store's own guards (replay, conflict,
 * stale, withdrawn, fixed references, eligible-only) run unmodified.
 */
function harness() {
  const revisions: Row[] = [];
  const simulations = new Map<string, Row>();
  const events: Row[] = [];
  const children: Row[] = [];

  const withState = (row: Row) => ({
    ...row,
    ...simulations.get(row.id as string),
    withdrawn: events.some((event) => event.revision_id === row.id),
    superseded: revisions.some(
      (next) => next.supersedes_revision_id === row.id,
    ),
  });

  function run(text: string, values: unknown[]): Row[] {
    const last = values.at(-1);
    if (text.includes("pg_advisory_xact_lock")) return [];
    if (text.includes("ORDER BY r.revision DESC")) {
      const chain = revisions.filter((row) => row.draft_id === last);
      const current = chain.at(-1);
      return current
        ? [
            {
              ...current,
              withdrawn: events.some((event) => event.draft_id === last),
            },
          ]
        : [];
    }
    if (text.includes("JOIN paid_media_draft_simulations")) {
      let key = "id";
      if (text.includes("r.request_id =")) key = "request_id";
      else if (text.includes("r.draft_id =")) key = "draft_id";
      return revisions.filter((row) => row[key] === last).map(withState);
    }
    if (text.includes("INSERT INTO paid_media_draft_events")) {
      const [app, draft, revisionId, requestId, sha, reason, by] = values;
      const row = {
        application_id: app,
        draft_id: draft,
        revision_id: revisionId,
        request_id: requestId,
        request_sha256: sha,
        reason,
        created_by: by,
        created_at: createdAt,
      };
      events.push(row);
      return [row];
    }
    if (text.includes("FROM paid_media_draft_events")) {
      const key = text.includes("request_id =") ? "request_id" : "draft_id";
      return events.filter((row) => row[key] === last);
    }
    if (text.includes("INSERT INTO paid_media_drafts (")) return [];
    if (text.includes("INSERT INTO paid_media_draft_revisions (")) {
      const [app, id, company, draft, revision, supersedes, binding, campaign] =
        values;
      revisions.push({
        application_id: app,
        id,
        company_id: company,
        draft_id: draft,
        revision,
        supersedes_revision_id: supersedes,
        binding_id: binding,
        campaign_id: campaign,
        request_id: values[9],
        request_sha256: values[10],
        upstream_provider: values[11],
        account_identity: values[12],
        currency: values[13],
        reporting_timezone: values[14],
        spec: values[21],
        simulation_sha256: values[22],
        created_by: values[23],
        created_at: createdAt,
      });
      return [];
    }
    if (text.includes("INSERT INTO paid_media_draft_simulations")) {
      simulations.set(values[1] as string, {
        policy_revision: values[4],
        result: values[10],
        budget_quote: values[11],
        evaluated_at: new Date(values[14] as string),
      });
      return [];
    }
    if (text.includes("INSERT INTO paid_media_draft_revision_")) {
      children.push({ text, values });
      return [];
    }
    if (text.includes("FROM applications a"))
      return [{ company_id: "company-1", status: "active", configuration: {} }];
    if (text.includes("FROM campaigns")) return [];
    if (text.includes("FROM campaign_experiments")) return [{ one: 1 }];
    if (text.includes("FROM assets a"))
      return [
        {
          id: assetId,
          status: "approved",
          content_sha256: "a".repeat(64),
          approval_status: null,
        },
      ];
    if (text.includes("FROM metric_series m"))
      return [
        {
          id: primary,
          normalized_at: createdAt,
          fresh_until: null,
        },
      ];
    throw new Error(`Unexpected paid-media draft query: ${text}`);
  }

  const query = (strings: TemplateStringsArray, ...raw: unknown[]) => {
    let text = strings[0] ?? "";
    const values: unknown[] = [];
    raw.forEach((value, index) => {
      const nested = value as Partial<Fragment> | null;
      if (nested && typeof nested.text === "string") {
        text += nested.text;
        values.push(...(nested.values ?? []));
      } else values.push(value);
      text += strings[index + 1] ?? "";
    });
    const fragment: Fragment = {
      text,
      values,
      then: (resolve, reject) =>
        Promise.resolve()
          .then(() => run(text, values))
          .then(resolve, reject),
    };
    return fragment;
  };
  const sql = query as unknown as Sql;
  sql.begin = (async (callback: (transaction: Sql) => Promise<unknown>) =>
    callback(sql)) as unknown as typeof sql.begin;
  sql.json = ((value: unknown) => value) as Sql["json"];
  return {
    store: new PostgresPaidMediaDraftStore(sql),
    revisions,
    events,
    children,
  };
}

const simulation = {
  decision: "eligible",
  delivering: true,
  scheduledDays: 3,
  effectiveWorstCaseSpendMicros: "60000000",
  projectedBindingMonthSpendMicros: "63000000",
  simulatorRevision: "paid-media-simulator@1",
  digest: "d".repeat(64),
} as unknown as PaidMediaSimulation;

const spec = {
  bindingId,
  campaignId,
  experimentId: null,
  creatives: [{ assetId, contentSha256: "a".repeat(64) }],
  primaryMetricSeriesId: primary,
  guardrailMetricSeriesIds: [guardrail],
  startsAt: "2026-09-11T00:00:00.000Z",
  endsAt: "2026-09-14T00:00:00.000Z",
  dailyBudgetMicros: "10000000",
  lifetimeBudgetMicros: null,
  maxAuthorizedSpendMicros: "60000000",
  spendSemanticsRevision: "google@2026-09-conservative",
} as unknown as PaidMediaDraftSpec;

function input(
  overrides: Partial<PaidMediaDraftRevisionInput> = {},
): PaidMediaDraftRevisionInput {
  return {
    applicationId,
    companyId: "company-1",
    requestId: "request-1",
    requestSha256: "1".repeat(64),
    upstreamProvider: "google",
    accountIdentity: "adport://google/accounts/123",
    currency: "USD",
    reportingTimezone: "UTC",
    spec,
    simulation,
    policyRevision: "paid-media-draft-policy@1",
    budgetQuote: {
      observedAt: "2026-09-10T11:59:00.000Z",
      expiresAt: "2026-09-10T12:14:00.000Z",
    } as BudgetQuote,
    evaluatedAt: "2026-09-10T12:00:00.000Z",
    createdBy: "operator-1",
    ...overrides,
  };
}

describe("PostgresPaidMediaDraftStore", () => {
  it("bounds the application catalog and tolerates malformed configuration", async () => {
    const statements: Array<{ text: string; values: unknown[] }> = [];
    const rows = Array.from({ length: 201 }, (_, index) => ({
      id: `record-${String(index)}`,
      name: `Campaign ${String(index)}`,
      status: "draft",
      title: `Creative ${String(index)}`,
      content_sha256: "a".repeat(64),
      metric: `metric_${String(index)}`,
      unit: "ratio",
      fresh_until: null,
    }));
    const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join("?");
      statements.push({ text, values });
      if (text.includes("FROM campaigns")) return Promise.resolve(rows);
      if (text.includes("FROM assets a")) return Promise.resolve(rows);
      if (text.includes("FROM metric_series m")) return Promise.resolve(rows);
      if (text.includes("FROM application_configurations"))
        return Promise.resolve([{ configuration: { malformed: true } }]);
      throw new Error(`Unexpected catalog query: ${text}`);
    }) as unknown as Sql;
    const result = await new PostgresPaidMediaDraftStore(sql).catalog(
      applicationId,
    );
    expect(result.campaigns).toHaveLength(200);
    expect(result.creatives).toHaveLength(200);
    expect(result.metrics).toHaveLength(200);
    expect(result.truncated).toEqual({
      campaigns: true,
      creatives: true,
      metrics: true,
    });
    expect(result.destinationHosts).toEqual([]);
    expect(result.conversionEvents).toEqual([]);
    expect(statements).toHaveLength(4);
    for (const statement of statements) {
      expect(statement.values).toContain(applicationId);
    }
  });

  it("creates revision 1 with its creatives, metrics, and simulation, and replays it", async () => {
    const { store, revisions, children } = harness();
    const created = await store.create(input());
    expect(created.replayed).toBe(false);
    expect(created.revision).toMatchObject({
      revision: 1,
      supersedesRevisionId: null,
      state: "current",
      bindingId,
      simulation,
      policyRevision: "paid-media-draft-policy@1",
      createdAt: createdAt.toISOString(),
    });
    // One creative plus primary and guardrail metric rows.
    expect(children).toHaveLength(3);

    const replay = await store.create(input());
    expect(replay).toEqual({ revision: created.revision, replayed: true });
    expect(revisions).toHaveLength(1);
    await expect(
      store.create(input({ requestSha256: "2".repeat(64) })),
    ).rejects.toBeInstanceOf(PaidMediaDraftConflictError);
  });

  it("appends a superseding revision and marks history states", async () => {
    const { store } = harness();
    const { revision } = await store.create(input());
    const next = await store.append({
      ...input({ requestId: "request-2" }),
      draftId: revision.draftId,
      expectedCurrentRevision: 1,
    });
    expect(next.revision).toMatchObject({
      revision: 2,
      supersedesRevisionId: revision.revisionId,
    });
    const history = await store.history(applicationId, revision.draftId);
    expect(history.map((item) => item.state)).toEqual([
      "superseded",
      "current",
    ]);
  });

  it("refuses stale, missing, re-referenced, and wrong-kind appends", async () => {
    const { store, revisions } = harness();
    const { revision } = await store.create(input());
    const append = (
      overrides: Partial<PaidMediaDraftRevisionInput>,
      expectedCurrentRevision = 1,
      draftId = revision.draftId,
    ) =>
      store.append({ ...input(overrides), draftId, expectedCurrentRevision });

    const stale = await append({ requestId: "request-2" }, 2).catch(
      (error: unknown) => error,
    );
    expect(stale).toBeInstanceOf(PaidMediaDraftStaleRevisionError);
    expect(stale).toMatchObject({ expectedRevision: 2, currentRevision: 1 });
    await expect(
      append({ requestId: "request-3" }, 1, "missing-draft"),
    ).rejects.toBeInstanceOf(PaidMediaDraftNotFoundError);
    await expect(
      append({
        requestId: "request-4",
        spec: { ...spec, campaignId: "other-campaign" },
      }),
    ).rejects.toThrow(/cannot change/);
    expect(revisions).toHaveLength(1);
  });

  it("never persists a rejected simulation", async () => {
    const { store, revisions } = harness();
    for (const rejected of [
      { ...simulation, decision: "rejected" },
      { ...simulation, effectiveWorstCaseSpendMicros: null },
    ])
      await expect(
        store.create(
          input({ simulation: rejected as unknown as PaidMediaSimulation }),
        ),
      ).rejects.toThrow(/Only eligible simulations/);
    expect(revisions).toHaveLength(0);
  });

  it("withdraws additively and terminally, replaying identical requests", async () => {
    const { store, events } = harness();
    const { revision } = await store.create(input());
    const withdraw = {
      applicationId,
      draftId: revision.draftId,
      requestId: "withdraw-1",
      requestSha256: "3".repeat(64),
      expectedCurrentRevision: 1,
      reason: "Paused",
      createdBy: "operator-1",
    };
    const first = await store.withdraw(withdraw);
    expect(first).toMatchObject({
      replayed: false,
      withdrawal: { revisionId: revision.revisionId, reason: "Paused" },
    });
    await expect(store.withdraw(withdraw)).resolves.toEqual({
      withdrawal: first.withdrawal,
      replayed: true,
    });
    expect(events).toHaveLength(1);
    await expect(
      store.withdraw({ ...withdraw, requestSha256: "4".repeat(64) }),
    ).rejects.toBeInstanceOf(PaidMediaDraftConflictError);
    // A revision's requestId cannot be reused for a withdrawal.
    await expect(
      store.withdraw({ ...withdraw, requestId: "request-1" }),
    ).rejects.toBeInstanceOf(PaidMediaDraftConflictError);
    await expect(
      store.append({
        ...input({ requestId: "request-5" }),
        draftId: revision.draftId,
        expectedCurrentRevision: 1,
      }),
    ).rejects.toThrow(/withdrawn/);
    await expect(
      store.withdrawal(applicationId, revision.draftId),
    ).resolves.toEqual(first.withdrawal);
    const [state] = await store.history(applicationId, revision.draftId);
    expect(state?.state).toBe("withdrawn");
    // A withdrawal requestId cannot be replayed as a revision.
    await expect(
      store.create(input({ requestId: "withdraw-1" })),
    ).rejects.toBeInstanceOf(PaidMediaDraftConflictError);
  });

  it("finds requests by kind and returns null for unknown ids", async () => {
    const { store } = harness();
    await expect(store.findRequest(applicationId, "nope")).resolves.toBeNull();
    await expect(store.withdrawal(applicationId, "nope")).resolves.toBeNull();
    await store.create(input());
    await expect(
      store.findRequest(applicationId, "request-1"),
    ).resolves.toMatchObject({
      kind: "revision",
      requestSha256: "1".repeat(64),
    });
  });

  it("hydrates scoped readiness facts and maps missing rows to null", async () => {
    const { store } = harness();
    await expect(
      store.hydrate(applicationId, {
        campaignId,
        experimentId: "experiment-1",
        assetIds: [assetId],
        seriesIds: [primary],
      }),
    ).resolves.toEqual({
      application: {
        companyId: "company-1",
        status: "active",
        configuration: {},
      },
      campaign: null,
      experimentInCampaign: true,
      creatives: [
        {
          assetId,
          status: "approved",
          contentSha256: "a".repeat(64),
          latestApprovalStatus: null,
        },
      ],
      metrics: [
        {
          seriesId: primary,
          latestNormalizedAt: createdAt.toISOString(),
          latestFreshUntil: null,
        },
      ],
    });
  });
});
