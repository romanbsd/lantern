import { describe, expect, it, vi } from "vitest";
import type {
  CollectionCursor,
  IntegrationConnection,
  Run,
} from "@lantern/company-model";
import type { MeasurementIngestion } from "@lantern/db";
import { PosthogCollectorError } from "@lantern/adapters";
import {
  createPosthogCollectionHandler,
  registerPosthogCollectionCapability,
  type PosthogMeasurementStore,
} from "../src/posthog-collection.js";
import { isNonRetryableAgentError } from "../src/execution-error.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const connectionId = "55555555-5555-4555-8555-555555555555";
const connection: IntegrationConnection = {
  id: connectionId,
  type: "integration_connection",
  schemaVersion: "1.0.0",
  companyId,
  applicationId,
  createdAt: "2026-09-01T00:00:00Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "44444444-4444-4444-8444-444444444444",
  causationId: null,
  correlationId: null,
  provenance: [],
  scope: "application",
  provider: "posthog",
  displayName: "Spore PostHog",
  capabilities: ["measurement.collect.posthog"],
  secretRef: "SPORE_POSTHOG_API_KEY",
  grantedScopes: ["query:read", "project:read"],
  accountIdentity: "12345",
  manifestRevision: "v1",
  enabled: true,
  health: { status: "healthy", code: null, message: null, retryAt: null },
  lastCheckedAt: "2026-09-02T00:00:00Z",
  updatedAt: "2026-09-02T00:00:00Z",
};
const run = {
  id: "22222222-2222-4222-8222-222222222222",
  type: "run",
  schemaVersion: "1.0.0",
  companyId,
  applicationId,
  createdAt: "2026-09-21T08:00:00Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "44444444-4444-4444-8444-444444444444",
  causationId: null,
  correlationId: null,
  provenance: [],
  status: "running",
  parentRunId: null,
  startedAt: null,
  completedAt: null,
  role: "analytics-collector",
  capability: "measurement.collect.posthog",
  input: {
    connectionId,
    stream: "activation",
    event: "onboarding_completed",
    metric: "onboarding_completions",
    lookbackDays: 3,
    freshnessHours: 48,
    consentCaveat: "Only opted-in events.",
    coverageCaveat: "Anonymous events may be omitted.",
  },
} as Run;

function setup(
  connectionValue: IntegrationConnection | null = connection,
  runValue: Run = run,
  withClock = true,
  configuration: unknown = {
    productSummary: "Spore",
    analytics: {
      posthogEventSchema: {
        version: "spore-events-v1",
        events: ["onboarding_completed", "session_started"],
      },
    },
  },
) {
  const ingestions: Parameters<PosthogMeasurementStore["ingest"]>[0][] = [];
  const failures: CollectionCursor[] = [];
  const store: PosthogMeasurementStore = {
    getCursor: vi.fn(async () => null),
    ingest: vi.fn(async (input: MeasurementIngestion) => {
      ingestions.push(input);
      return {
        artifact: input.artifact,
        series: input.series,
        observations: input.observations,
        cursor: input.cursor,
      };
    }),
    recordCollectionFailure: vi.fn(async (cursor: CollectionCursor) => {
      failures.push(cursor);
      return cursor;
    }),
  };
  const collect = vi.fn(async () => ({
    points: [{ day: "2026-09-20", value: "7" }],
    aggregateBody: '{"points":[{"day":"2026-09-20","value":"7"}]}',
  }));
  const collectRetention = vi.fn(async () => ({
    points: [{ day: "2026-09-19", cohortSize: "10", retained: "4" }],
    aggregateBody:
      '{"points":[{"day":"2026-09-19","cohortSize":"10","retained":"4"}]}',
  }));
  const collectFunnel = vi.fn(async () => ({
    steps: [
      { event: "onboarding_completed", count: "10" },
      { event: "session_started", count: "4" },
    ],
    aggregateBody:
      '{"kind":"posthog_ordered_funnel_d1_aggregate","steps":[{"event":"onboarding_completed","count":"10"},{"event":"session_started","count":"4"}]}',
  }));
  const auditEventDefinitions = vi.fn(async () => ({
    status: "complete" as const,
    observedEvents: ["onboarding_completed"],
    unseenEvents: ["session_started"],
    pagesRead: 1,
  }));
  const handler = createPosthogCollectionHandler({
    connections: { get: vi.fn(async () => connectionValue) },
    measurements: store,
    loadConfiguration: vi.fn(async () => configuration),
    collectorFor: () => ({
      collect,
      collectRetention,
      collectFunnel,
      auditEventDefinitions,
    }),
    ...(withClock ? { now: () => new Date("2026-09-21T08:05:00.000Z") } : {}),
  });
  const invoke = () =>
    handler({
      run: runValue,
      progress: vi.fn(async () => undefined),
      isCancellationRequested: vi.fn(async () => false),
    } as never);
  return {
    invoke,
    collect,
    collectRetention,
    collectFunnel,
    auditEventDefinitions,
    ingestions,
    failures,
    store,
  };
}

describe("PostHog collection capability", () => {
  it("ingests scoped ordered funnel steps without replaying daily event collection", async () => {
    const funnelRun = {
      ...run,
      input: {
        ...(run.input as Record<string, unknown>),
        funnelSteps: ["session_started"],
      },
    } as Run;
    const context = setup(connection, funnelRun);
    const result = await context.invoke();
    expect(context.collectFunnel).toHaveBeenCalledWith({
      projectId: "12345",
      events: ["onboarding_completed", "session_started"],
      startDate: "2026-09-17",
      endDate: "2026-09-19",
    });
    expect(context.collect).not.toHaveBeenCalled();
    expect(context.collectRetention).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      stream: `activation.funnel-d1.${connectionId}`,
      noData: false,
      funnel: { status: "measured" },
    });
    expect(context.ingestions[0]?.series).toHaveLength(2);
    expect(
      context.ingestions[0]?.series.map((series) => [
        series.metric,
        series.dimensions.step_index,
      ]),
    ).toEqual([
      ["onboarding_completions_step_1", "1"],
      ["onboarding_completions_step_2", "2"],
    ]);
    expect(
      context.ingestions[0]?.observations.map(
        (observation) => observation.value,
      ),
    ).toEqual(["10", "4"]);
    expect(context.ingestions[0]?.cursor.status).toBe("healthy");
  });

  it("keeps an empty funnel cohort stale, without zero-valued observations", async () => {
    const funnelRun = {
      ...run,
      input: {
        ...(run.input as Record<string, unknown>),
        funnelSteps: ["session_started"],
      },
    } as Run;
    const context = setup(connection, funnelRun);
    context.collectFunnel.mockResolvedValueOnce({
      steps: [],
      aggregateBody:
        '{"kind":"posthog_ordered_funnel_d1_aggregate","steps":[]}',
    });
    const result = await context.invoke();
    expect(result).toMatchObject({
      noData: true,
      funnel: { status: "no_cohort" },
    });
    expect(context.ingestions[0]?.observations).toEqual([]);
    expect(context.ingestions[0]?.cursor).toMatchObject({
      status: "stale",
      errorCode: "posthog.no_cohort",
    });
  });

  it("rejects funnel events absent from the application event schema", async () => {
    const funnelRun = {
      ...run,
      input: {
        ...(run.input as Record<string, unknown>),
        funnelSteps: ["unapproved_event"],
      },
    } as Run;
    const context = setup(connection, funnelRun);
    await expect(context.invoke()).rejects.toThrow("not declared");
    expect(context.collectFunnel).not.toHaveBeenCalled();
  });

  it("revalidates managed funnel order before querying PostHog", async () => {
    const managedRun = {
      ...run,
      input: {
        ...(run.input as Record<string, unknown>),
        funnelSteps: ["session_started"],
        funnelKey: "activation",
      },
    } as Run;
    const configured = {
      productSummary: "Spore",
      analytics: {
        posthogEventSchema: {
          version: "spore-events-v2",
          events: ["onboarding_completed", "session_started"],
          funnels: [
            {
              key: "activation",
              steps: ["onboarding_completed", "session_started"],
            },
          ],
        },
      },
    };
    const valid = setup(connection, managedRun, true, configured);
    await valid.invoke();
    expect(valid.collectFunnel).toHaveBeenCalledOnce();
    const removed = setup(connection, managedRun);
    await expect(removed.invoke()).rejects.toThrow("no longer matches");
    expect(removed.collectFunnel).not.toHaveBeenCalled();
    const reordered = setup(connection, managedRun, true, {
      ...configured,
      analytics: {
        posthogEventSchema: {
          ...configured.analytics.posthogEventSchema,
          funnels: [
            {
              key: "activation",
              steps: ["session_started", "onboarding_completed"],
            },
          ],
        },
      },
    });
    await expect(reordered.invoke()).rejects.toThrow("no longer matches");
    expect(reordered.collectFunnel).not.toHaveBeenCalled();
  });

  it("records observed firing without claiming a complete window from partial buckets", async () => {
    const context = setup();
    const result = await context.invoke();
    expect(result).toMatchObject({
      eventSchemaVersion: "spore-events-v1",
      eventSchemaSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      eventFiring: {
        status: "observed",
        totalCount: "7",
        expectedDays: 3,
        measuredDays: 1,
        positiveDays: 1,
        windowComplete: false,
      },
    });
    expect(JSON.parse(context.ingestions[0]!.artifact.content!)).toMatchObject({
      eventFiring: {
        status: "observed",
        startDate: "2026-09-18",
        endDate: "2026-09-20",
      },
    });
  });

  it("distinguishes measured zero from incomplete and missing trend buckets", async () => {
    const observed = setup();
    observed.collect.mockResolvedValueOnce({
      points: [
        { day: "2026-09-18", value: "0" },
        { day: "2026-09-19", value: "2" },
        { day: "2026-09-20", value: "3" },
      ],
      aggregateBody: '{"points":[]}',
    });
    expect(await observed.invoke()).toMatchObject({
      eventFiring: {
        status: "observed",
        totalCount: "5",
        measuredDays: 3,
        positiveDays: 2,
        windowComplete: true,
      },
    });

    const zero = setup();
    zero.collect.mockResolvedValueOnce({
      points: ["2026-09-18", "2026-09-19", "2026-09-20"].map((day) => ({
        day,
        value: "0",
      })),
      aggregateBody: '{"points":[]}',
    });
    expect(await zero.invoke()).toMatchObject({
      noData: false,
      eventFiring: {
        status: "not_observed",
        totalCount: "0",
        measuredDays: 3,
        windowComplete: true,
      },
    });
    expect(zero.ingestions[0]!.observations).toHaveLength(3);

    const partial = setup();
    partial.collect.mockResolvedValueOnce({
      points: [{ day: "2026-09-20", value: "0" }],
      aggregateBody: '{"points":[]}',
    });
    expect(await partial.invoke()).toMatchObject({
      noData: false,
      eventFiring: {
        status: "incomplete",
        totalCount: "0",
        measuredDays: 1,
        windowComplete: false,
      },
    });

    const missing = setup();
    missing.collect.mockResolvedValueOnce({
      points: [],
      aggregateBody: '{"points":[]}',
    });
    expect(await missing.invoke()).toMatchObject({
      noData: true,
      eventFiring: {
        status: "no_data",
        totalCount: null,
        measuredDays: 0,
        windowComplete: false,
      },
    });
    expect(missing.ingestions[0]!.cursor.status).toBe("stale");
  });

  it("persists scoped catalog coverage without treating an unseen event as zero", async () => {
    const scoped = setup({
      ...connection,
      grantedScopes: [...connection.grantedScopes, "event_definition:read"],
    });
    const result = await scoped.invoke();
    expect(result).toMatchObject({ eventCoverage: { status: "complete" } });
    expect(scoped.auditEventDefinitions).toHaveBeenCalledWith("12345", [
      "onboarding_completed",
      "session_started",
    ]);
    expect(result).toMatchObject({
      eventCoverage: { status: "complete", unseenEvents: ["session_started"] },
    });
    const content = JSON.parse(scoped.ingestions[0]!.artifact.content!);
    expect(content.eventCoverage).toEqual({
      status: "complete",
      observedEvents: ["onboarding_completed"],
      unseenEvents: ["session_started"],
      pagesRead: 1,
    });
    expect(scoped.ingestions[0]!.observations).toHaveLength(1);
  });

  it("records unverified coverage when catalog scope is absent", async () => {
    const unscoped = setup();
    const result = await unscoped.invoke();
    expect(unscoped.auditEventDefinitions).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      eventCoverage: { status: "not_authorized" },
    });
  });

  it("keeps valid measurements and records unknown audit status on catalog failure", async () => {
    const scoped = setup({
      ...connection,
      grantedScopes: [...connection.grantedScopes, "event_definition:read"],
    });
    scoped.auditEventDefinitions.mockRejectedValueOnce(
      new PosthogCollectorError("rate limited", "rate_limited", true),
    );
    const result = await scoped.invoke();
    expect(result).toMatchObject({
      eventCoverage: { status: "unavailable", reason: "rate_limited" },
    });
    expect(scoped.ingestions).toHaveLength(1);
    expect(
      JSON.parse(scoped.ingestions[0]!.artifact.content!).eventCoverage,
    ).toEqual({
      status: "unavailable",
      reason: "rate_limited",
    });
  });

  it("requires declared application events before provider dispatch", async () => {
    const unconfigured = setup(connection, run, true, {
      productSummary: "Spore",
    });
    await expect(unconfigured.invoke()).rejects.toThrow(
      "event schema is not configured",
    );
    expect(unconfigured.collect).not.toHaveBeenCalled();

    const unknown = setup(connection, {
      ...run,
      input: { ...(run.input as Record<string, unknown>), event: "unknown" },
    });
    await expect(unknown.invoke()).rejects.toThrow(
      "not declared in this application's event schema",
    );
    expect(unknown.collect).not.toHaveBeenCalled();

    const unknownReturn = setup(connection, {
      ...run,
      input: {
        ...(run.input as Record<string, unknown>),
        returningEvent: "unknown",
      },
    });
    await expect(unknownReturn.invoke()).rejects.toThrow(
      "not declared in this application's event schema",
    );
    expect(unknownReturn.collectRetention).not.toHaveBeenCalled();
  });

  it("fingerprints changed event contracts even when the version is reused", async () => {
    const first = setup();
    const changed = setup(connection, run, true, {
      productSummary: "Spore",
      analytics: {
        posthogEventSchema: {
          version: "spore-events-v1",
          events: ["onboarding_completed", "session_started", "dose_logged"],
        },
      },
    });
    await first.invoke();
    await changed.invoke();
    const firstBody = JSON.parse(first.ingestions[0]!.artifact.content);
    const changedBody = JSON.parse(changed.ingestions[0]!.artifact.content);
    expect(firstBody.eventSchemaVersion).toBe(changedBody.eventSchemaVersion);
    expect(firstBody.eventSchemaSha256).not.toBe(changedBody.eventSchemaSha256);
    expect(first.ingestions[0]?.series[0]?.id).not.toBe(
      changed.ingestions[0]?.series[0]?.id,
    );
  });

  it("persists D7 with isolated identity and a mature-cohort watermark", async () => {
    const context = setup(connection, {
      ...run,
      input: {
        ...(run.input as Record<string, string | number>),
        returningEvent: "session_started",
        retentionDays: 7,
        lookbackDays: 14,
        metric: "retained_users",
      },
    });
    context.collectRetention.mockResolvedValueOnce({
      points: [{ day: "2026-09-13", cohortSize: "10", retained: "4" }],
      aggregateBody: "{}",
    });
    await context.invoke();
    expect(context.collectRetention).toHaveBeenCalledWith(
      expect.objectContaining({ retentionDays: 7 }),
    );
    expect(context.ingestions[0]?.cursor).toMatchObject({
      stream: `activation.retention-d7.${connectionId}`,
      watermarkAt: "2026-09-13T23:59:59.999Z",
    });
    expect(context.ingestions[0]?.series[1]?.dimensions).toMatchObject({
      interval: "d7",
      role: "retained_d7",
    });
    expect(context.ingestions[0]?.observations[0]?.normalizationRevision).toBe(
      "posthog-retention-d7-v1",
    );
  });

  it("refuses malformed trend buckets before ingestion", async () => {
    const context = setup();
    context.collect.mockResolvedValueOnce({
      points: [{ day: "2026-09-20", cohortSize: "10", retained: "4" }] as never,
      aggregateBody: "{}",
    });
    await expect(context.invoke()).rejects.toThrow(
      "trend buckets are invalid for firing coverage",
    );
    expect(context.ingestions).toEqual([]);
  });

  it("registers the production worker capability and supports the default clock", async () => {
    const register = vi.fn();
    registerPosthogCollectionCapability(
      { register } as never,
      { sql: vi.fn() } as never,
      {},
      5_000,
      { child: vi.fn() } as never,
    );
    expect(register).toHaveBeenCalledWith(
      "measurement.collect.posthog",
      expect.any(Function),
    );
    const context = setup(connection, run, false);
    await context.invoke();
    expect(context.ingestions[0]?.artifact.createdAt).toMatch(
      /^\d{4}-\d{2}-\d{2}T/,
    );
  });

  it("persists only mature D1 retention cohort and retained counts", async () => {
    const context = setup(connection, {
      ...run,
      input: {
        ...(run.input as Record<string, string | number>),
        returningEvent: "session_started",
        metric: "d1_retained_users",
      },
    });
    const result = await context.invoke();
    expect(result).toMatchObject({ eventFiring: null });
    expect(context.collect).not.toHaveBeenCalled();
    expect(context.collectRetention).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "12345",
        event: "onboarding_completed",
        returningEvent: "session_started",
      }),
    );
    const saved = context.ingestions[0]!;
    expect(JSON.parse(saved.artifact.content)).toMatchObject({
      eventSchemaVersion: "spore-events-v1",
      eventSchemaSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(saved.series.map((series) => series.metric)).toEqual([
      "d1_retained_users_cohort_size",
      "d1_retained_users",
    ]);
    expect(saved.observations.map((observation) => observation.value)).toEqual([
      "10",
      "4",
    ]);
    expect(
      saved.observations.every(
        (observation) => observation.attributionConfidence === 0,
      ),
    ).toBe(true);
    expect(saved.cursor).toMatchObject({
      status: "healthy",
      watermarkAt: "2026-09-19T23:59:59.999Z",
    });
    expect(saved.cursor.cursor).toMatchObject({
      eventSchemaVersion: "spore-events-v1",
      eventSchemaSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(result).toMatchObject({ observationCount: 2, noData: false });
  });

  it("does not turn an immature-only retention response into healthy zero", async () => {
    const context = setup(connection, {
      ...run,
      input: {
        ...(run.input as Record<string, string | number>),
        returningEvent: "session_started",
        metric: "d1_retained_users",
      },
    });
    context.collectRetention.mockResolvedValueOnce({
      points: [],
      aggregateBody: '{"points":[]}',
    });
    const result = await context.invoke();
    expect(context.ingestions[0]?.observations).toEqual([]);
    expect(context.ingestions[0]?.cursor).toMatchObject({
      status: "stale",
      errorCode: "posthog.no_data",
      watermarkAt: null,
    });
    expect(result).toMatchObject({ noData: true });
  });

  it("persists application-scoped aggregate evidence and non-causal daily observations", async () => {
    const context = setup();
    const result = await context.invoke();
    expect(context.collect).toHaveBeenCalledWith({
      projectId: "12345",
      event: "onboarding_completed",
      startDate: "2026-09-18",
      endDate: "2026-09-20",
    });
    expect(context.ingestions).toHaveLength(1);
    const saved = context.ingestions[0]!;
    expect(saved.artifact).toMatchObject({
      applicationId,
      provider: "posthog",
      sensitivity: "internal",
    });
    expect(saved.series[0]).toMatchObject({
      applicationId,
      metric: "onboarding_completions",
      unit: "count",
    });
    expect(saved.observations[0]).toMatchObject({
      applicationId,
      value: "7",
      identityCoverage: 0,
      attributionConfidence: 0,
      rawArtifactId: saved.artifact.id,
    });
    expect(saved.cursor).toMatchObject({
      status: "healthy",
      watermarkAt: "2026-09-20T23:59:59.999Z",
    });
    expect(result).toMatchObject({ observationCount: 1, noData: false });
  });

  it("records empty provider data as stale, not a healthy zero", async () => {
    const context = setup();
    context.collect.mockResolvedValueOnce({
      points: [],
      aggregateBody: '{"points":[]}',
    });
    await context.invoke();
    expect(context.ingestions[0]?.observations).toEqual([]);
    expect(context.ingestions[0]?.cursor).toMatchObject({
      status: "stale",
      errorCode: "posthog.no_data",
      watermarkAt: null,
    });
  });

  it("rejects cross-application and missing read grant before provider dispatch", async () => {
    for (const invalid of [
      { ...connection, applicationId: "99999999-9999-4999-8999-999999999999" },
      { ...connection, grantedScopes: [] },
      { ...connection, grantedScopes: ["query:read"] },
    ]) {
      const context = setup(invalid);
      await expect(context.invoke()).rejects.toSatisfy(
        isNonRetryableAgentError,
      );
      expect(context.collect).not.toHaveBeenCalled();
    }
  });

  it("records failure cursor and makes nonretryable provider errors final", async () => {
    const context = setup();
    context.collect.mockRejectedValueOnce(
      new PosthogCollectorError(
        "Invalid provider response",
        "invalid_response",
        false,
      ),
    );
    await expect(context.invoke()).rejects.toSatisfy(isNonRetryableAgentError);
    expect(context.failures[0]).toMatchObject({
      status: "failed",
      errorCode: "posthog.invalid_response",
    });
    expect(context.ingestions).toHaveLength(0);
  });

  it("preserves retryability for provider rate limits after recording the failure cursor", async () => {
    const context = setup();
    context.collect.mockRejectedValueOnce(
      new PosthogCollectorError("Rate limited", "rate_limited", true),
    );
    await expect(context.invoke()).rejects.toMatchObject({
      kind: "rate_limited",
      retryable: true,
    });
    expect(context.failures[0]).toMatchObject({
      status: "failed",
      errorCode: "posthog.rate_limited",
    });
    expect(context.ingestions).toHaveLength(0);
  });
});
