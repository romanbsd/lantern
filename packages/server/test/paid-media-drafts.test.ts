import { randomUUID } from "node:crypto";
import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Evidence } from "@lantern/company-model";
import type { PaidMediaDraftSpec } from "@lantern/contracts";
import {
  PaidMediaDraftConflictError,
  PaidMediaDraftNotFoundError,
  PaidMediaDraftStaleRevisionError,
  type BudgetQuote,
  type PaidMediaBinding,
  type PaidMediaDraftHydration,
  type PaidMediaDraftRevision,
  type PaidMediaDraftWithdrawal,
  type PaidMediaReportRevision,
} from "@lantern/db";
import { classifyHttpError } from "../src/http-errors.js";
import { AdportError } from "@lantern/adapters";
import {
  PaidMediaDraftService,
  PaidMediaProviderPreviewUnavailableError,
  type PaidMediaDraftDependencies,
} from "../src/paid-media-draft-service.js";
import { createPaidMediaDraftRouter } from "../src/routes/paid-media-drafts.js";
import { testOperatorCommands } from "./helpers/command-services.js";

const applicationA = "11111111-1111-4111-8111-111111111111";
const applicationB = "66666666-6666-4666-8666-666666666666";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const bindingId = "77777777-7777-4777-8777-777777777777";
const campaignId = "88888888-8888-4888-8888-888888888888";
const assetId = "99999999-9999-4999-8999-999999999999";
const primarySeries = "12121212-1212-4212-8212-121212121212";
const guardrailSeries = "13131313-1313-4313-8313-131313131313";
const digest = "a".repeat(64);
const NOW = new Date("2026-09-10T12:00:00.000Z");

const binding: PaidMediaBinding = {
  id: bindingId,
  companyId,
  applicationId: applicationA,
  connectionId: "55555555-5555-4555-8555-555555555555",
  upstreamProvider: "google",
  providerAccountId: "1234567890",
  accountIdentity: "adport://google/accounts/1234567890",
  currency: "USD",
  reportingTimezone: "America/New_York",
  attributionModel: "data_driven",
  attributionWindow: "30d_click_1d_view",
  allowedCampaignIds: ["111"],
  monthlySpendCeilingMicros: 100_000_000,
  ceilingWarningPercent: 80,
  enabled: true,
  createdBy: "operator-1",
};

function spec(overrides: Partial<PaidMediaDraftSpec> = {}): PaidMediaDraftSpec {
  return {
    experimentId: null,
    lifetimeBudgetMicros: null,
    bidCeilingMicros: null,
    bindingId,
    campaignId,
    objective: "app_install",
    audience: {
      countries: ["US"],
      languages: ["en"],
      platforms: ["ios"],
      ageMin: 18,
      ageMax: null,
      estimatedSizeMin: 1000,
      estimatedSizeMax: 50000,
    },
    creatives: [{ assetId, contentSha256: digest }],
    landingUrl: "https://example.com/start",
    tracking: {
      utmContent: null,
      utmTerm: null,
      utmSource: "google",
      utmMedium: "cpc",
      utmCampaign: "launch-2026",
    },
    conversionEvent: "signup_completed",
    primaryMetricSeriesId: primarySeries,
    guardrailMetricSeriesIds: [guardrailSeries],
    startsAt: "2026-09-11T04:00:00.000Z",
    endsAt: "2026-09-14T04:00:00.000Z",
    currency: "USD",
    dailyBudgetMicros: "10000000",
    maxAuthorizedSpendMicros: "60000000",
    bidStrategy: "maximize_conversions",
    spendSemanticsRevision: "google@2026-09-conservative",
    assumptions: ["Installs convert at the trailing baseline rate."],
    killConditions: ["Stop if install CPA exceeds 20 USD."],
    ...overrides,
  };
}

function hydration(
  overrides: Partial<PaidMediaDraftHydration> = {},
): PaidMediaDraftHydration {
  return {
    application: {
      companyId,
      status: "active",
      configuration: {
        productSummary: "Paid-media fixture",
        hosts: { primary: "example.com", additional: [] },
        analytics: {
          posthogEventSchema: { version: "1", events: ["signup_completed"] },
        },
      },
    },
    campaign: { name: "Launch", status: "draft" },
    experimentInCampaign: false,
    creatives: [
      {
        assetId,
        status: "approved",
        contentSha256: digest,
        latestApprovalStatus: "approved",
      },
    ],
    metrics: [
      {
        seriesId: primarySeries,
        latestNormalizedAt: "2026-09-10T06:00:00.000Z",
        latestFreshUntil: "2026-09-11T06:00:00.000Z",
      },
      {
        seriesId: guardrailSeries,
        latestNormalizedAt: "2026-09-10T06:00:00.000Z",
        latestFreshUntil: "2026-09-11T06:00:00.000Z",
      },
    ],
    ...overrides,
  };
}

function reconciliation(): PaidMediaReportRevision[] {
  // 2026-08-31 .. 2026-09-09 closed at 1 USD/day, plus today's partial.
  const days = [
    "2026-08-31",
    ...Array.from({ length: 9 }, (_, index) => `2026-09-0${String(index + 1)}`),
  ];
  return [
    ...days.map((reportDate) => revision(reportDate, "closed")),
    revision("2026-09-10", "partial"),
  ];
}

function revision(
  reportDate: string,
  reportState: "closed" | "partial",
): PaidMediaReportRevision {
  return {
    id: randomUUID(),
    applicationId: applicationA,
    companyId,
    bindingId,
    reportDate,
    reportState,
    contentSha256: digest,
    rawArtifactId: randomUUID(),
    currency: "USD",
    reportingTimezone: "America/New_York",
    rowCount: 1,
    noData: false,
    spendMicros: "1000000",
    unboundCampaignIds: [],
    attributionModel: "data_driven",
    attributionWindow: "30d_click_1d_view",
    attributionCaveat: "provider-attributed",
    adapterRevision: "adport@1",
    collectedAt: "2026-09-10T06:00:00.000Z",
  };
}

function quote(expiresAt = "2026-09-10T12:15:00.000Z"): BudgetQuote {
  return {
    dimensions: {
      applicationId: applicationA,
      agentId: "paid-media",
      experimentId: null,
      toolId: "paid_media.google",
    },
    billingMonth: "2026-09",
    observedAt: NOW.toISOString(),
    expiresAt,
    limits: [
      {
        applicationId: applicationA as never,
        scope: "application",
        scopeId: applicationA,
        monthlyLimitMicros: "500000000" as never,
        warningPercent: 80,
        enabled: true,
        updatedAt: NOW.toISOString(),
      },
    ],
    usages: [{ scope: "application", scopeId: applicationA, usedMicros: "0" }],
  };
}

/** In-memory draft store honoring the same chain/idempotency contract. */
function memoryDrafts() {
  const revisions: PaidMediaDraftRevision[] = [];
  const withdrawals: PaidMediaDraftWithdrawal[] = [];
  const requests = new Map<
    string,
    {
      sha: string;
      revision?: PaidMediaDraftRevision;
      withdrawal?: PaidMediaDraftWithdrawal;
    }
  >();
  let draftHydration = hydration();
  const chain = (app: string, draftId: string) =>
    revisions.filter((r) => r.applicationId === app && r.draftId === draftId);
  const refreshStates = () => {
    for (const item of revisions) {
      const superseded = revisions.some(
        (next) => next.supersedesRevisionId === item.revisionId,
      );
      const withdrawn = withdrawals.some(
        (w) => w.revisionId === item.revisionId,
      );
      item.state = withdrawn
        ? "withdrawn"
        : superseded
          ? "superseded"
          : "current";
    }
  };
  type Drafts = PaidMediaDraftDependencies["drafts"];
  const insert = (
    input: Parameters<PaidMediaDraftDependencies["drafts"]["create"]>[0],
    draftId: string,
    number: number,
    supersedes: string | null,
  ) => {
    const stored: PaidMediaDraftRevision = {
      applicationId: input.applicationId,
      companyId: input.companyId,
      draftId,
      revisionId: randomUUID(),
      revision: number,
      supersedesRevisionId: supersedes,
      state: "current",
      bindingId: input.spec.bindingId,
      campaignId: input.spec.campaignId,
      requestId: input.requestId,
      requestSha256: input.requestSha256,
      upstreamProvider: input.upstreamProvider,
      accountIdentity: input.accountIdentity,
      currency: input.currency,
      reportingTimezone: input.reportingTimezone,
      spec: input.spec,
      simulation: input.simulation,
      simulationSha256: input.simulation.digest,
      policyRevision: input.policyRevision,
      budgetQuote: input.budgetQuote,
      evaluatedAt: input.evaluatedAt,
      createdBy: input.createdBy,
      createdAt: NOW.toISOString(),
    };
    revisions.push(stored);
    requests.set(`${input.applicationId}:${input.requestId}`, {
      sha: input.requestSha256,
      revision: stored,
    });
    refreshStates();
    return { revision: stored, replayed: false };
  };
  const current = (app: string, draftId: string, expected: number) => {
    const items = chain(app, draftId);
    const last = items[items.length - 1];
    if (!last) throw new Error("not found");
    if (withdrawals.some((w) => w.draftId === draftId))
      throw new PaidMediaDraftConflictError("withdrawn");
    if (last.revision !== expected)
      throw new PaidMediaDraftStaleRevisionError(expected, last.revision);
    return last;
  };
  const drafts: PaidMediaDraftDependencies["drafts"] = {
    hydrate: vi.fn(async (app: string) =>
      app === applicationA
        ? draftHydration
        : { ...draftHydration, application: null },
    ),
    findRequest: vi.fn(async (app: string, requestId: string) => {
      const found = requests.get(`${app}:${requestId}`);
      if (!found) return null;
      return found.revision
        ? {
            kind: "revision" as const,
            requestSha256: found.sha,
            revision: found.revision,
          }
        : {
            kind: "withdrawal" as const,
            requestSha256: found.sha,
            withdrawal: found.withdrawal!,
          };
    }),
    create: vi.fn(async (input: Parameters<Drafts["create"]>[0]) =>
      insert(input, randomUUID(), 1, null),
    ),
    append: vi.fn(async (input: Parameters<Drafts["append"]>[0]) => {
      const last = current(
        input.applicationId,
        input.draftId,
        input.expectedCurrentRevision,
      );
      return insert(input, input.draftId, last.revision + 1, last.revisionId);
    }),
    withdraw: vi.fn(async (input: Parameters<Drafts["withdraw"]>[0]) => {
      const prior = requests.get(`${input.applicationId}:${input.requestId}`);
      if (prior?.withdrawal && prior.sha === input.requestSha256)
        return { withdrawal: prior.withdrawal, replayed: true };
      const last = current(
        input.applicationId,
        input.draftId,
        input.expectedCurrentRevision,
      );
      const withdrawal: PaidMediaDraftWithdrawal = {
        applicationId: input.applicationId,
        draftId: input.draftId,
        revisionId: last.revisionId,
        requestId: input.requestId,
        requestSha256: input.requestSha256,
        reason: input.reason,
        createdBy: input.createdBy,
        createdAt: NOW.toISOString(),
      };
      withdrawals.push(withdrawal);
      requests.set(`${input.applicationId}:${input.requestId}`, {
        sha: input.requestSha256,
        withdrawal,
      });
      refreshStates();
      return { withdrawal, replayed: false };
    }),
    history: vi.fn(async (app: string, draftId: string) => chain(app, draftId)),
    listSummaries: vi.fn(async (app: string, limit: number) =>
      revisions
        .filter(
          (revision) =>
            revision.applicationId === app && revision.state !== "superseded",
        )
        .slice(0, limit)
        .map((revision) => ({
          applicationId: revision.applicationId,
          draftId: revision.draftId,
          revisionId: revision.revisionId,
          revision: revision.revision,
          state: revision.state,
          bindingId: revision.bindingId,
          campaignId: revision.campaignId,
          currency: revision.currency,
          startsAt: revision.spec.startsAt,
          endsAt: revision.spec.endsAt,
          maxAuthorizedSpendMicros: revision.spec.maxAuthorizedSpendMicros,
          effectiveWorstCaseSpendMicros:
            revision.simulation.effectiveWorstCaseSpendMicros ??
            revision.spec.maxAuthorizedSpendMicros,
          scheduledDays: revision.simulation.scheduledDays ?? 0,
          createdAt: revision.createdAt,
        })),
    ),
    withdrawal: vi.fn(
      async (app: string, draftId: string) =>
        withdrawals.find(
          (w) => w.applicationId === app && w.draftId === draftId,
        ) ?? null,
    ),
  };
  return {
    drafts,
    revisions,
    setHydration: (value: PaidMediaDraftHydration) => {
      draftHydration = value;
    },
  };
}

function fixture(
  options: {
    hydration?: PaidMediaDraftHydration;
    binding?: Partial<PaidMediaBinding>;
    reports?: PaidMediaReportRevision[];
    previewConnection?: {
      enabled?: boolean;
      grantedScopes?: string[];
      accountIdentity?: string;
    };
  } = {},
) {
  const memory = memoryDrafts();
  if (options.hydration) memory.setHydration(options.hydration);
  const audit = vi.fn(async () => undefined);
  const logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn() };
  const budgets = { quote: vi.fn(async () => quote()) };
  const bindings = {
    getBinding: vi.fn(async (app: string, id: string) =>
      app === applicationA && id === bindingId
        ? { ...binding, ...options.binding }
        : null,
    ),
    latestRevisions: vi.fn(async () => options.reports ?? reconciliation()),
  };
  const providerPreview = vi.fn(async () => ({
    summary: "Create paused shell",
    changes: ["+ campaign PAUSED"],
    coercions: [],
    budgetDeltas: [{ target: "daily", toMicros: 10_000_000 }],
    serverValidated: true,
  }));
  const previewEvidence = new Map<string, Evidence[]>();
  const evidence = {
    record: vi.fn(async (item: Evidence) => {
      const items = previewEvidence.get(item.applicationId) ?? [];
      items.push(item);
      previewEvidence.set(item.applicationId, items);
      return item;
    }),
    listPaidMediaProviderPreviews: vi.fn(
      async (applicationId: string, draftId: string) =>
        (previewEvidence.get(applicationId) ?? [])
          .filter(
            (item) => (item.content as { draftId: string }).draftId === draftId,
          )
          .reverse(),
    ),
  };
  const connections = {
    get: vi.fn(async (app: string, id: string) =>
      app === applicationA && id === binding.connectionId
        ? {
            scope: "application",
            applicationId: applicationA,
            provider: "adport",
            enabled: options.previewConnection?.enabled ?? true,
            capabilities: ["measurement.collect.paid_media"],
            grantedScopes: options.previewConnection?.grantedScopes ?? [
              "paid_media:read",
            ],
            accountIdentity:
              options.previewConnection?.accountIdentity ??
              binding.accountIdentity,
            secretRef: "TEST_ADPORT_CREDENTIAL",
            manifestRevision: "adport@0.6.1+lantern.1",
          }
        : null,
    ),
  };
  const service = new PaidMediaDraftService({
    evidence,
    drafts: memory.drafts,
    bindings,
    budgets,
    connections: connections as never,
    previewClientFor: () => ({ previewPausedCampaignShell: providerPreview }),
    audit,
    logger: logger as never,
    now: () => NOW,
  });
  const app = express();
  app.use(express.json());
  app.use((_request, response, next) => {
    response.locals.operator = {
      id: "operator-1",
      email: "o@example.com",
      name: "O",
    };
    next();
  });
  app.use(
    "/api/applications/:applicationId/paid-media/drafts",
    createPaidMediaDraftRouter(service),
  );
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const errors: ErrorRequestHandler = (error, _request, response, _next) => {
    const known = classifyHttpError(error);
    response
      .status(known?.status ?? 500)
      .json(known?.body ?? { error: "internal" });
  };
  app.use(errors);
  return {
    app,
    service,
    audit,
    logger,
    budgets,
    bindings,
    connections,
    providerPreview,
    evidence,
    ...memory,
  };
}

const base = (applicationId: string) =>
  `/api/applications/${applicationId}/paid-media/drafts`;

async function reasonsFor(
  options: Parameters<typeof fixture>[0],
  overrides: Partial<PaidMediaDraftSpec> = {},
) {
  const { service } = fixture(options);
  const preview = await service.preview(applicationA, {
    spec: spec(overrides),
  });
  return preview.simulation.reasonCodes;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("paid-media draft service", () => {
  it("routes the operator's saved-shell preview through the same scoped service", async () => {
    const { service, providerPreview, audit } = fixture();
    const commands = testOperatorCommands({ paidMediaDrafts: service });
    const created = await service.create(
      applicationA,
      {
        requestId: randomUUID(),
        spec: spec({
          objective: "web_conversion",
          audience: { ...spec().audience, platforms: ["web"] },
        }),
      },
      "operator-1",
    );
    const result = (await commands.execute(
      {
        type: "paid_media.draft.provider_preview",
        applicationId: applicationA as never,
        draftId: created.revision.draftId,
        input: { expectedRevisionId: created.revision.revisionId },
      },
      "payload-user:1",
    )) as Awaited<ReturnType<typeof service.providerPreview>>;
    expect(result).toMatchObject({
      draftId: created.revision.draftId,
      revisionId: created.revision.revisionId,
      applied: false,
      completeDraftRepresentable: false,
    });
    expect(providerPreview).toHaveBeenCalledOnce();
    const history = (await commands.execute(
      {
        type: "paid_media.draft.provider_preview_history",
        applicationId: applicationA as never,
        draftId: created.revision.draftId,
      },
      "payload-user:1",
    )) as Awaited<ReturnType<typeof service.providerPreviewHistory>>;
    expect(history).toMatchObject({
      currentRevisionId: created.revision.revisionId,
      withdrawn: false,
    });
    expect(history.evidence).toHaveLength(1);
    expect(history.evidence[0]?.id).toBe(result.evidenceId);
    await expect(
      commands.execute(
        {
          type: "paid_media.draft.provider_preview_history",
          applicationId: applicationB as never,
          draftId: created.revision.draftId,
        },
        "payload-user:1",
      ),
    ).rejects.toBeInstanceOf(PaidMediaDraftNotFoundError);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "paid_media.provider_shell_previewed",
        actor: { kind: "human", id: "payload-user:1" },
      }),
    );
    expect(
      classifyHttpError(
        new PaidMediaProviderPreviewUnavailableError("under-scoped"),
      ),
    ).toMatchObject({ status: 422, body: { reason: "under-scoped" } });
    expect(
      classifyHttpError(
        new AdportError("sensitive provider text", "authentication"),
      ),
    ).toMatchObject({
      status: 502,
      body: { error: "AdportPreviewFailed", kind: "authentication" },
    });
    expect(
      JSON.stringify(
        classifyHttpError(
          new AdportError("sensitive provider text", "authentication"),
        )?.body,
      ),
    ).not.toContain("sensitive provider text");
  });
  it("classifies command-path draft refusals without turning them into HTTP 500s", async () => {
    const { service } = fixture();
    const commands = testOperatorCommands({ paidMediaDrafts: service });
    let rejected: unknown;
    try {
      await commands.execute(
        {
          type: "paid_media.draft.create",
          applicationId: applicationA as never,
          input: {
            requestId: randomUUID(),
            spec: spec({ maxAuthorizedSpendMicros: "1" }),
          },
        },
        "operator-1",
      );
    } catch (error) {
      rejected = error;
    }
    expect(classifyHttpError(rejected)).toMatchObject({
      status: 422,
      body: { reasonCodes: ["max_authorized_below_worst_case"] },
    });
    expect(
      classifyHttpError(new PaidMediaDraftStaleRevisionError(2, 1)),
    ).toMatchObject({ status: 409 });
    expect(
      classifyHttpError(new PaidMediaDraftConflictError("changed request")),
    ).toMatchObject({ status: 409 });
    expect(
      classifyHttpError(new PaidMediaDraftNotFoundError("missing")),
    ).toMatchObject({ status: 404 });
  });
  it("routes operator preview and local revision commands through the same service", async () => {
    const { service, audit } = fixture();
    const commands = testOperatorCommands({ paidMediaDrafts: service });
    const input = spec();
    const preview = (await commands.execute(
      {
        type: "paid_media.draft.preview",
        applicationId: applicationA as never,
        input: { spec: input },
      },
      "operator-1",
    )) as Awaited<ReturnType<typeof service.preview>>;
    expect(preview.simulation.decision).toBe("eligible");
    expect(audit).not.toHaveBeenCalled();
    const requestId = randomUUID();
    const createCommand = {
      type: "paid_media.draft.create" as const,
      applicationId: applicationA as never,
      input: { requestId, spec: input },
    };
    const created = (await commands.execute(
      createCommand,
      "operator-1",
    )) as Awaited<ReturnType<typeof service.create>>;
    const replay = (await commands.execute(
      createCommand,
      "operator-1",
    )) as Awaited<ReturnType<typeof service.create>>;
    expect(replay.replayed).toBe(true);
    const draftId = created.revision.draftId;
    await commands.execute(
      {
        type: "paid_media.draft.revise",
        applicationId: applicationA as never,
        draftId,
        input: {
          requestId: randomUUID(),
          expectedCurrentRevision: 1,
          spec: spec({ dailyBudgetMicros: "5000000" }),
        },
      },
      "operator-1",
    );
    await commands.execute(
      {
        type: "paid_media.draft.withdraw",
        applicationId: applicationA as never,
        draftId,
        input: {
          requestId: randomUUID(),
          expectedCurrentRevision: 2,
          reason: "Stop this local plan",
        },
      },
      "operator-1",
    );
    expect(
      (await service.current(applicationA, draftId)).withdrawal?.reason,
    ).toBe("Stop this local plan");
    expect(audit).toHaveBeenCalledTimes(3);
  });
  it("creates, appends, and preserves a full immutable history with authority copied from the binding", async () => {
    const { service, audit, revisions } = fixture();
    const created = await service.create(
      applicationA,
      { requestId: randomUUID(), spec: spec() },
      "operator-1",
    );
    expect(created.replayed).toBe(false);
    expect(created.revision).toMatchObject({
      revision: 1,
      supersedesRevisionId: null,
      upstreamProvider: "google",
      accountIdentity: binding.accountIdentity,
      currency: "USD",
      reportingTimezone: "America/New_York",
    });
    expect(created.revision.simulation).toMatchObject({
      decision: "eligible",
      scheduledDays: 3,
      effectiveWorstCaseSpendMicros: "60000000",
      // MTD = 9 closed September days + today's partial snapshot.
      projectedBindingMonthSpendMicros: "70000000",
      reconciliationFreshness: "fresh",
    });

    const appended = await service.append(
      applicationA,
      created.revision.draftId,
      {
        requestId: randomUUID(),
        expectedCurrentRevision: 1,
        spec: spec({ dailyBudgetMicros: "5000000" }),
      },
      "operator-1",
    );
    expect(appended.revision).toMatchObject({
      revision: 2,
      supersedesRevisionId: created.revision.revisionId,
      state: "current",
    });
    expect(revisions.map((item) => item.state)).toEqual([
      "superseded",
      "current",
    ]);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "paid_media.draft_revised",
        applicationId: applicationA,
        companyId,
        actor: { kind: "human", id: "operator-1" },
      }),
    );
  });

  it("replays an identical request without re-evaluating and refuses requestId reuse", async () => {
    const { service, budgets, drafts } = fixture();
    const requestId = randomUUID();
    const first = await service.create(
      applicationA,
      { requestId, spec: spec() },
      "operator-1",
    );
    const replay = await service.create(
      applicationA,
      { requestId, spec: spec() },
      "operator-1",
    );
    expect(replay).toEqual({ revision: first.revision, replayed: true });
    expect(budgets.quote).toHaveBeenCalledTimes(1);
    expect(drafts.create).toHaveBeenCalledTimes(1);
    await expect(
      service.create(
        applicationA,
        { requestId, spec: spec({ dailyBudgetMicros: "1000000" }) },
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(PaidMediaDraftConflictError);
  });

  it("refuses a binding or campaign change as a conflict before evaluating", async () => {
    const { service, budgets, drafts, logger } = fixture();
    const created = await service.create(
      applicationA,
      { requestId: randomUUID(), spec: spec() },
      "operator-1",
    );
    for (const change of [
      { bindingId: randomUUID() },
      { campaignId: randomUUID() },
    ])
      await expect(
        service.append(
          applicationA,
          created.revision.draftId,
          {
            requestId: randomUUID(),
            expectedCurrentRevision: 1,
            spec: spec(change),
          },
          "operator-1",
        ),
      ).rejects.toBeInstanceOf(PaidMediaDraftConflictError);
    expect(budgets.quote).toHaveBeenCalledTimes(1);
    expect(drafts.append).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("refuses a stale expected revision", async () => {
    const { service } = fixture();
    const created = await service.create(
      applicationA,
      { requestId: randomUUID(), spec: spec() },
      "operator-1",
    );
    await expect(
      service.append(
        applicationA,
        created.revision.draftId,
        { requestId: randomUUID(), expectedCurrentRevision: 2, spec: spec() },
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(PaidMediaDraftStaleRevisionError);
  });

  it("treats cross-application binding, campaign, and application as not found", async () => {
    const { service } = fixture({ hydration: hydration({ campaign: null }) });
    await expect(
      service.preview(applicationA, { spec: spec() }),
    ).rejects.toThrow("Campaign was not found");
    const other = fixture();
    await expect(
      other.service.preview(applicationB, { spec: spec() }),
    ).rejects.toThrow("Application was not found");
    await expect(
      other.service.preview(applicationA, {
        spec: spec({ bindingId: "44444444-4444-4444-8444-444444444444" }),
      }),
    ).rejects.toThrow("Paid-media binding was not found");
  });

  it("rejects cross-application or unready creatives and metrics", async () => {
    // Another application's asset/series is absent from scoped hydration.
    expect(
      await reasonsFor({ hydration: hydration({ creatives: [] }) }),
    ).toEqual(["creative_not_found"]);
    expect(
      await reasonsFor({
        hydration: hydration({ metrics: hydration().metrics.slice(0, 1) }),
      }),
    ).toEqual(["metric_not_found"]);
    expect(
      await reasonsFor({
        hydration: hydration({
          creatives: [
            {
              assetId,
              status: "pending_approval",
              contentSha256: digest,
              latestApprovalStatus: "pending",
            },
          ],
        }),
      }),
    ).toEqual(["creative_not_approved"]);
    expect(
      await reasonsFor({
        hydration: hydration({
          creatives: [
            {
              assetId,
              status: "approved",
              contentSha256: "b".repeat(64),
              latestApprovalStatus: "approved",
            },
          ],
        }),
      }),
    ).toEqual(["creative_stale"]);
  });

  it("rejects inactive applications, disabled bindings, terminal campaigns, and currency mismatch", async () => {
    const inactive = fixture({
      hydration: hydration({
        application: { ...hydration().application!, status: "paused" },
      }),
    });
    const preview = await inactive.service.preview(applicationA, {
      spec: spec(),
    });
    expect(preview.simulation.reasonCodes).toEqual([
      "application_inactive",
      "budget_unavailable",
    ]);
    expect(inactive.budgets.quote).not.toHaveBeenCalled();

    expect(await reasonsFor({ binding: { enabled: false } })).toEqual([
      "binding_disabled",
    ]);
    expect(
      await reasonsFor({
        hydration: hydration({
          campaign: { name: "Launch", status: "cancelled" },
        }),
      }),
    ).toEqual(["campaign_terminal"]);
    expect(await reasonsFor({}, { currency: "EUR" })).toEqual([
      "currency_mismatch",
    ]);
    expect(
      await reasonsFor({
        reports: reconciliation().map((item) => ({ ...item, currency: "EUR" })),
      }),
    ).toEqual(["currency_mismatch"]);
    expect(
      await reasonsFor(
        {},
        { experimentId: "14141414-1414-4414-8414-141414141414" },
      ),
    ).toEqual(["experiment_not_in_campaign"]);
  });

  it("evaluates the schedule in the binding timezone, not the caller's", async () => {
    const { service } = fixture({
      binding: { reportingTimezone: "Asia/Tokyo" },
    });
    const preview = await service.preview(applicationA, { spec: spec() });
    // 04:00Z..04:00Z spans four Tokyo calendar days (13:00 start, 13:00 end).
    expect(preview.authority.reportingTimezone).toBe("Asia/Tokyo");
    expect(preview.simulation.scheduledDays).toBe(4);
  });

  it("rejects missing measurement contract, conversion definition, and stale baselines", async () => {
    const configuration = hydration().application!.configuration as Record<
      string,
      unknown
    >;
    expect(
      await reasonsFor({
        hydration: hydration({
          application: {
            ...hydration().application!,
            configuration: { ...configuration, analytics: {} },
          },
        }),
      }),
    ).toEqual(["measurement_contract_missing"]);
    expect(
      await reasonsFor({}, { conversionEvent: "purchase_completed" }),
    ).toEqual(["conversion_definition_missing"]);
    const [primary, guardrail] = hydration().metrics;
    expect(
      await reasonsFor({
        hydration: hydration({
          metrics: [
            { ...primary!, latestNormalizedAt: null, latestFreshUntil: null },
            guardrail!,
          ],
        }),
      }),
    ).toEqual(["baseline_missing"]);
    expect(
      await reasonsFor({
        hydration: hydration({
          metrics: [
            { ...primary!, latestFreshUntil: "2026-09-10T11:59:59.000Z" },
            guardrail!,
          ],
        }),
      }),
    ).toEqual(["baseline_stale"]);
  });

  it("classifies stale and partial reconciliation from the latest-valid projection", async () => {
    expect(await reasonsFor({ reports: [] })).toEqual([
      "reconciliation_missing",
    ]);
    expect(
      await reasonsFor({
        reports: reconciliation().map((item) => ({
          ...item,
          collectedAt: "2026-09-08T00:00:00.000Z",
        })),
      }),
    ).toEqual(["reconciliation_stale"]);
    expect(
      await reasonsFor({
        reports: reconciliation().filter(
          (item) => item.reportDate !== "2026-09-05",
        ),
      }),
    ).toEqual(["reconciliation_partial"]);
  });

  it("refuses destinations outside the application's hosts", async () => {
    expect(
      await reasonsFor({}, { landingUrl: "https://evil.example.net/start" }),
    ).toEqual(["destination_not_allowed"]);
  });

  it("persists nothing when the simulation is rejected and logs the refusal", async () => {
    const { service, drafts, audit, logger } = fixture();
    await expect(
      service.create(
        applicationA,
        {
          requestId: randomUUID(),
          spec: spec({ maxAuthorizedSpendMicros: "59999999" }),
        },
        "operator-1",
      ),
    ).rejects.toMatchObject({
      name: "PaidMediaDraftRejectedError",
      simulation: { reasonCodes: ["max_authorized_below_worst_case"] },
    });
    expect(drafts.create).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "paid_media.draft_rejected",
        reasonCodes: ["max_authorized_below_worst_case"],
      }),
      expect.any(String),
    );
  });

  it("re-quotes on create so a quote expiring after preview forces re-evaluation", async () => {
    const { service, budgets, drafts } = fixture();
    const preview = await service.preview(applicationA, { spec: spec() });
    expect(preview.simulation.decision).toBe("eligible");
    budgets.quote.mockResolvedValueOnce(quote(NOW.toISOString()));
    await expect(
      service.create(
        applicationA,
        { requestId: randomUUID(), spec: spec() },
        "operator-1",
      ),
    ).rejects.toMatchObject({
      simulation: { reasonCodes: ["budget_quote_expired"] },
    });
    expect(budgets.quote).toHaveBeenCalledTimes(2);
    expect(drafts.create).not.toHaveBeenCalled();
  });

  it("withdraws additively, preserving history, and refuses later revisions", async () => {
    const { service, audit } = fixture();
    const created = await service.create(
      applicationA,
      { requestId: randomUUID(), spec: spec() },
      "operator-1",
    );
    const { draftId } = created.revision;
    const withdraw = {
      requestId: randomUUID(),
      expectedCurrentRevision: 1,
      reason: "Paused",
    };
    await service.withdraw(applicationA, draftId, withdraw, "operator-1");
    const replay = await service.withdraw(
      applicationA,
      draftId,
      withdraw,
      "operator-1",
    );
    expect(replay.replayed).toBe(true);
    const history = await service.history(applicationA, draftId);
    expect(history.revisions).toHaveLength(1);
    expect(
      await service.providerPreviewHistory(applicationA, draftId),
    ).toMatchObject({
      currentRevisionId: created.revision.revisionId,
      withdrawn: true,
      evidence: [],
    });
    expect(history.revisions[0]?.state).toBe("withdrawn");
    expect(history.withdrawal?.reason).toBe("Paused");
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "paid_media.draft_withdrawn",
        companyId,
      }),
    );
    // created + withdrawn; the replay writes no audit event.
    expect(audit).toHaveBeenCalledTimes(2);
    await expect(
      service.append(
        applicationA,
        draftId,
        { requestId: randomUUID(), expectedCurrentRevision: 1, spec: spec() },
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(PaidMediaDraftConflictError);
  });
});

describe("paid-media draft routes", () => {
  it("previews a saved eligible paused shell without exposing an apply token", async () => {
    const { app, providerPreview, audit, evidence } = fixture();
    const created = await request(app)
      .post(base(applicationA))
      .send({
        requestId: randomUUID(),
        spec: spec({
          objective: "web_conversion",
          audience: { ...spec().audience, platforms: ["web"] },
        }),
      });
    expect(created.status).toBe(201);
    const { draftId, revisionId } = created.body.revision as {
      draftId: string;
      revisionId: string;
    };
    const result = await request(app)
      .post(`${base(applicationA)}/${draftId}/provider-preview`)
      .send({ expectedRevisionId: revisionId });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      draftId,
      revisionId,
      applied: false,
      completeDraftRepresentable: false,
      providerPreview: { serverValidated: true },
      draftStateAtResponse: {
        currentRevisionId: revisionId,
        withdrawn: false,
        revisionStillCurrent: true,
      },
    });
    expect(result.body.unmappedFields).toContain("creatives");
    expect(result.body.previewSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(result.body.evidenceId).toMatch(/^[0-9a-f-]{36}$/);
    expect(evidence.record).toHaveBeenCalledWith(
      expect.objectContaining({
        id: result.body.evidenceId,
        applicationId: applicationA,
        source: "paid_media:provider_shell_preview",
        content: expect.objectContaining({
          draftId,
          revisionId,
          previewSha256: result.body.previewSha256,
          applied: false,
        }),
      }),
    );
    const history = await request(app).get(
      `${base(applicationA)}/${draftId}/provider-previews`,
    );
    expect(history.status).toBe(200);
    expect(history.body).toMatchObject({
      currentRevisionId: revisionId,
      withdrawn: false,
    });
    expect(history.body.evidence).toHaveLength(1);
    expect(history.body.evidence[0].id).toBe(result.body.evidenceId);
    const crossApp = await request(app).get(
      `${base(applicationB)}/${draftId}/provider-previews`,
    );
    expect(crossApp.status).toBe(404);
    expect(providerPreview).toHaveBeenCalledWith(
      expect.objectContaining({ account_id: "1234567890", status: "PAUSED" }),
    );
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "paid_media.provider_shell_previewed",
      }),
    );
    expect(JSON.stringify(result.body)).not.toContain("pending_operation_id");
    const withdrawn = await request(app)
      .post(`${base(applicationA)}/${draftId}/withdraw`)
      .send({
        requestId: randomUUID(),
        expectedCurrentRevision: 1,
        reason: "End this plan",
      });
    expect(withdrawn.status).toBe(201);
    const retained = await request(app).get(
      `${base(applicationA)}/${draftId}/provider-previews`,
    );
    expect(retained.status).toBe(200);
    expect(retained.body).toMatchObject({
      currentRevisionId: revisionId,
      withdrawn: true,
      evidence: [{ id: result.body.evidenceId }],
    });
  });

  it("does not report success or write the preview audit when evidence persistence fails", async () => {
    const { service, evidence, audit } = fixture();
    const created = await service.create(
      applicationA,
      {
        requestId: randomUUID(),
        spec: spec({
          objective: "web_conversion",
          audience: { ...spec().audience, platforms: ["web"] },
        }),
      },
      "operator-1",
    );
    evidence.record.mockRejectedValueOnce(new Error("evidence unavailable"));
    await expect(
      service.providerPreview(
        applicationA,
        created.revision.draftId,
        created.revision.revisionId,
        "operator-1",
      ),
    ).rejects.toThrow("evidence unavailable");
    expect(audit).not.toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "paid_media.provider_shell_previewed",
      }),
    );
  });

  it.each(["revise", "withdraw"])(
    "retains a provider observation but marks it historical when the draft is %s during dispatch",
    async (change) => {
      const { service, providerPreview, evidence } = fixture();
      const created = await service.create(
        applicationA,
        {
          requestId: randomUUID(),
          spec: spec({
            objective: "web_conversion",
            audience: { ...spec().audience, platforms: ["web"] },
          }),
        },
        "operator-1",
      );
      const original = created.revision;
      let signalStarted!: () => void;
      let release!: () => void;
      const started = new Promise<void>((resolve) => {
        signalStarted = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      providerPreview.mockImplementationOnce(async () => {
        signalStarted();
        await gate;
        return {
          summary: "Paused shell",
          changes: ["+ campaign PAUSED"],
          coercions: [],
          budgetDeltas: [],
          serverValidated: true,
        };
      });
      const pending = service.providerPreview(
        applicationA,
        original.draftId,
        original.revisionId,
        "operator-1",
      );
      await started;
      let currentRevisionId = original.revisionId;
      if (change === "revise") {
        const revised = await service.append(
          applicationA,
          original.draftId,
          {
            requestId: randomUUID(),
            expectedCurrentRevision: 1,
            spec: spec({
              objective: "web_conversion",
              audience: { ...spec().audience, platforms: ["web"] },
              dailyBudgetMicros: "9000000",
            }),
          },
          "operator-1",
        );
        currentRevisionId = revised.revision.revisionId;
      } else {
        await service.withdraw(
          applicationA,
          original.draftId,
          {
            requestId: randomUUID(),
            expectedCurrentRevision: 1,
            reason: "No longer needed",
          },
          "operator-1",
        );
      }
      release();
      const result = await pending;
      expect(result.draftStateAtResponse).toEqual({
        currentRevisionId,
        withdrawn: change === "withdraw",
        revisionStillCurrent: false,
      });
      expect(evidence.record).toHaveBeenCalledWith(
        expect.objectContaining({
          id: result.evidenceId,
          content: expect.objectContaining({
            draftId: original.draftId,
            revisionId: original.revisionId,
          }),
        }),
      );
      expect(result.applied).toBe(false);
    },
  );

  it("refuses stale, withdrawn, under-scoped, and cross-application provider previews before dispatch", async () => {
    const { app, providerPreview } = fixture({
      previewConnection: { grantedScopes: [] },
    });
    const created = await request(app)
      .post(base(applicationA))
      .send({
        requestId: randomUUID(),
        spec: spec({
          objective: "web_conversion",
          audience: { ...spec().audience, platforms: ["web"] },
        }),
      });
    const { draftId, revisionId } = created.body.revision as {
      draftId: string;
      revisionId: string;
    };
    expect(
      (
        await request(app)
          .post(`${base(applicationA)}/${draftId}/provider-preview`)
          .send({ expectedRevisionId: randomUUID() })
      ).status,
    ).toBe(409);
    expect(
      (
        await request(app)
          .post(`${base(applicationB)}/${draftId}/provider-preview`)
          .send({ expectedRevisionId: revisionId })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .post(`${base(applicationA)}/${draftId}/provider-preview`)
          .send({ expectedRevisionId: revisionId })
      ).status,
    ).toBe(422);
    expect(providerPreview).not.toHaveBeenCalled();
    const withdrawn = await request(app)
      .post(`${base(applicationA)}/${draftId}/withdraw`)
      .send({
        requestId: randomUUID(),
        expectedCurrentRevision: 1,
        reason: "Stop",
      });
    expect(withdrawn.status).toBe(201);
    expect(
      (
        await request(app)
          .post(`${base(applicationA)}/${draftId}/provider-preview`)
          .send({ expectedRevisionId: revisionId })
      ).status,
    ).toBe(409);
  });

  it("previews without side effects and never calls a provider", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const { app, drafts, audit } = fixture();
    const response = await request(app)
      .post(`${base(applicationA)}/preview`)
      .send({ spec: spec() });
    expect(response.status).toBe(200);
    expect(response.body.simulation.decision).toBe("eligible");
    expect(response.body.previewSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(response.body.providerDraftReadiness).toMatchObject({
      provider: "google",
      completeDraftRepresentable: false,
      blockers: expect.arrayContaining(["full_draft_mapping_incomplete"]),
    });
    expect(drafts.create).not.toHaveBeenCalled();
    expect(drafts.append).not.toHaveBeenCalled();
    expect(drafts.withdraw).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("maps create, replay, reads, stale, and rejection to stable statuses", async () => {
    const { app } = fixture();
    const requestId = randomUUID();
    const created = await request(app)
      .post(base(applicationA))
      .send({ requestId, spec: spec() });
    expect(created.status).toBe(201);
    const draftId = created.body.revision.draftId as string;
    const replay = await request(app)
      .post(base(applicationA))
      .send({ requestId, spec: spec() });
    expect(replay.status).toBe(200);
    expect(replay.body.replayed).toBe(true);

    const current = await request(app).get(`${base(applicationA)}/${draftId}`);
    expect(current.status).toBe(200);
    expect(current.body.revision.revision).toBe(1);
    const history = await request(app).get(
      `${base(applicationA)}/${draftId}/revisions`,
    );
    expect(history.body.revisions).toHaveLength(1);

    const stale = await request(app)
      .post(`${base(applicationA)}/${draftId}/revisions`)
      .send({
        requestId: randomUUID(),
        expectedCurrentRevision: 3,
        spec: spec(),
      });
    expect(stale.status).toBe(409);
    expect(stale.body).toEqual({
      error: "PaidMediaDraftStaleRevision",
      expectedRevision: 3,
      currentRevision: 1,
    });

    const rejected = await request(app)
      .post(base(applicationA))
      .send({
        requestId: randomUUID(),
        spec: spec({ maxAuthorizedSpendMicros: "1" }),
      });
    expect(rejected.status).toBe(422);
    expect(rejected.body.reasonCodes).toEqual([
      "max_authorized_below_worst_case",
    ]);

    const reused = await request(app)
      .post(base(applicationA))
      .send({ requestId, spec: spec({ dailyBudgetMicros: "1" }) });
    expect(reused.status).toBe(409);

    const withdrawn = await request(app)
      .post(`${base(applicationA)}/${draftId}/withdraw`)
      .send({
        requestId: randomUUID(),
        expectedCurrentRevision: 1,
        reason: "x",
      });
    expect(withdrawn.status).toBe(201);
  });

  it("lists only application-scoped current local draft summaries", async () => {
    const { app } = fixture();
    const created = await request(app)
      .post(base(applicationA))
      .send({ requestId: randomUUID(), spec: spec() });
    expect(created.status).toBe(201);
    const listed = await request(app).get(`${base(applicationA)}?limit=1`);
    expect(listed.status).toBe(200);
    expect(listed.body.hasMore).toBe(false);
    expect(listed.body.drafts).toMatchObject([
      {
        draftId: created.body.revision.draftId,
        revision: 1,
        state: "current",
      },
    ]);
    expect(listed.text).not.toContain("audience");
    expect((await request(app).get(base(applicationB))).body.drafts).toEqual(
      [],
    );
    expect(
      (await request(app).get(`${base(applicationA)}?limit=0`)).status,
    ).toBe(400);
  });

  it("scopes reads to the application and rejects invalid input with 400", async () => {
    const { app } = fixture();
    const created = await request(app)
      .post(base(applicationA))
      .send({ requestId: randomUUID(), spec: spec() });
    const draftId = created.body.revision.draftId as string;
    expect(
      (await request(app).get(`${base(applicationB)}/${draftId}`)).status,
    ).toBe(404);
    expect(
      (await request(app).get(`${base(applicationA)}/not-a-uuid`)).status,
    ).toBe(400);

    for (const bad of [
      spec({ landingUrl: "http://example.com/start" }),
      spec({ landingUrl: "https://example.com/start?gclid=abc" }),
      spec({ dailyBudgetMicros: "1.5" as never }),
      spec({ dailyBudgetMicros: 10 as never }),
      { ...spec(), audience: { ...spec().audience, emails: ["a@b.c"] } },
      { ...spec(), deviceIds: ["idfa"] },
      spec({
        tracking: {
          utmContent: null,
          utmTerm: null,
          utmSource: "google",
          utmMedium: "cpc",
          utmCampaign: "session-token",
        },
      }),
    ]) {
      const response = await request(app)
        .post(`${base(applicationA)}/preview`)
        .send({ spec: bad });
      expect(response.status).toBe(400);
      expect(response.body.error).toBe("invalid_request");
    }
  });

  it("requires an authenticated operator for mutations", async () => {
    const { service, drafts } = fixture();
    const app = express();
    app.use(express.json());
    app.use(
      "/api/applications/:applicationId/paid-media/drafts",
      createPaidMediaDraftRouter(service),
    );
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const errors: ErrorRequestHandler = (error, _request, response, _next) => {
      const known = classifyHttpError(error);
      response.status(known?.status ?? 500).json(known?.body ?? {});
    };
    app.use(errors);
    const response = await request(app)
      .post(base(applicationA))
      .send({ requestId: randomUUID(), spec: spec() });
    expect(response.status).not.toBe(201);
    expect(drafts.create).not.toHaveBeenCalled();
  });
});
