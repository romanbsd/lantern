import { describe, expect, it, vi } from "vitest";
import {
  parseCompanyDefinition,
  type Run,
  type AgentResult,
} from "@lantern/company-model";
import {
  growthMissionCapability,
  GrowthMissionStatusSchema,
  publicPlayEvidenceCapability,
  type GrowthMissionRequest,
} from "@lantern/contracts";
import { createLogger } from "@lantern/observability";
import { randomUUID } from "node:crypto";
import {
  createGrowthMissionHandler,
  mapGrowthMissionTracking,
} from "../src/growth-mission.js";
import type { MissionCollectionIntent } from "../src/growth-mission-readiness.js";
import {
  constrainGrowthMissionResult,
  growthMissionEvidenceIds,
} from "../src/growth-mission-policy.js";
import type { ApplicationExecutionState } from "../src/application-execution-state.js";
import type { AgentExecutionContext } from "../src/worker-runtime.js";
import type { CreateRunRequest } from "../src/coordinator.js";

const appId = "22222222-2222-4222-8222-222222222222";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const missionId = "44444444-4444-4444-8444-444444444444";
const now = new Date("2026-10-27T09:00:00.000Z");
const input = {
  missionId,
  startedAt: now.toISOString(),
  intervalDays: 7,
  objective: "Improve verified Mycologist Google Play positioning",
};
const logger = createLogger({ service: "mission-test", level: "silent" });
function reportingCoverage(
  sourceState:
    "unknown" | "covered" | "source_unavailable" | "processing_mismatch",
) {
  return {
    asOf: now.toISOString(),
    sourceState,
    discoveryCursorId: null,
    lastAttemptAt: now.toISOString(),
    lastAttemptStatus: "completed",
    lastAttemptErrorCode: null,
    lastSuccessAt: null,
    latestReportingDay:
      sourceState === "processing_mismatch" ? "2026-10-24" : null,
    latestReportingArtifactId:
      sourceState === "processing_mismatch" ? randomUUID() : null,
    latestCanonicalDay: null,
    latestCanonicalArtifactId: null,
    latestCanonicalObservationIds: [],
    nextNeededClosedDay: "2026-10-25" as string | null,
  };
}

function run(extra: Partial<Run> = {}): Run {
  return parseCompanyDefinition<Run>("Run", {
    id: randomUUID(),
    type: "run",
    schemaVersion: "1.0.0",
    applicationId: appId,
    companyId,
    createdAt: now.toISOString(),
    createdBy: { kind: "service", id: "growth-mission" },
    traceId: missionId,
    causationId: missionId,
    correlationId: missionId,
    provenance: [],
    role: "growth-mission",
    capability: growthMissionCapability,
    status: "running",
    input,
    output: null,
    error: null,
    parentRunId: null,
    roleRevision: null,
    startedAt: now.toISOString(),
    completedAt: null,
    ...extra,
  });
}

function harness() {
  let clock = now;
  const rows = new Map<string, Run>();
  const app = {
    id: appId,
    companyId,
    status: "active",
    controls: {
      modelActionsEnabled: true,
      externalActionsEnabled: true,
      publishingEnabled: false,
    },
    configuration: { stores: { googlePlayPackage: "com.example.mycologist" } },
  } as ApplicationExecutionState;
  const create = vi.fn(async (request: CreateRunRequest) => {
    const prior = rows.get(request.idempotencyKey);
    if (prior) return prior;
    const child = run({
      input: (request.input ?? null) as Run["input"],
      role: request.role,
      capability: request.capability,
      parentRunId: request.parentRunId ?? null,
      id: randomUUID(),
      status: "queued",
      createdBy: request.requestedBy,
    });
    rows.set(request.idempotencyKey, child);
    return child;
  });
  const runs = {
    listMissionRuns: vi.fn(async () => [...rows.values()]),
    getByIdempotency: vi.fn(
      async (_app: string, _cap: string, key: string) => rows.get(key) ?? null,
    ),
  };
  const dependencies = {
    runs,
    coordinator: { create },
    loadApplication: vi.fn(async () => app),
    measurements: vi.fn(async () => ({ count: 0, signature: "none" })),
    prepareListingObservationPlan: vi.fn(
      async (): Promise<
        NonNullable<
          Parameters<
            typeof createGrowthMissionHandler
          >[0]["prepareListingObservationPlan"]
        > extends (...args: never[]) => infer R
          ? Awaited<R>
          : never
      > => ({
        plan: null,
        evidenceId: null,
        notReadyReasons: ["no_csv_observations"] as string[],
      }),
    ),
    readiness: vi.fn(async () => ({
      requests: [] as GrowthMissionRequest[],
      collections: [] as MissionCollectionIntent[],
    })),
    hasActiveStoreConversionPlans: vi.fn(async () => false),
    trackStoreConversions: vi.fn<
      NonNullable<
        Parameters<
          typeof createGrowthMissionHandler
        >[0]["trackStoreConversions"]
      >
    >(async () => []),
    trackListingIntents: vi.fn(async () => 0),
    prepareExperiment: vi.fn(async () => ({
      requests: [] as GrowthMissionRequest[],
      listingProposalId: null as string | null,
      experimentId: null as string | null,
    })),
    approveStage: vi.fn(async (): Promise<unknown> => null),
    isStopped: vi.fn(async () => false),
    logger,
    now: () => clock,
  };
  const context: AgentExecutionContext = {
    run: run(),
    progress: vi.fn(),
    isCancellationRequested: vi.fn(async () => false),
  };
  const tick = () => createGrowthMissionHandler(dependencies)(context);
  const finish = (stage: string, output: NonNullable<Run["output"]> | null) => {
    const child = rows.get(`mission:${missionId}:0:${stage}`)!;
    child.status = "completed";
    child.output = output;
  };
  return {
    tick,
    rows,
    app,
    create,
    runs,
    context,
    dependencies,
    finish,
    setClock: (value: Date) => {
      clock = value;
    },
  };
}

describe("persistent growth mission", () => {
  it("surfaces precise missing prospective inputs without stopping the acquisition mission or starting a new experiment", async () => {
    const h = harness();
    h.dependencies.prepareListingObservationPlan.mockResolvedValue({
      plan: { status: "draft" },
      evidenceId: randomUUID(),
      notReadyReasons: [],
      prospective: {
        decision: {
          status: "collect_baseline",
          nextStep:
            "Refresh three intent CSVs: 4 complete days, 80 visitor-days; need 7 and 100.",
          rationale:
            "Intent is not acquisition; conservative planning heuristics.",
        },
      },
    });
    expect(await h.tick()).toMatchObject({
      state: "collecting",
      requests: [],
      futureMeasurementAdvisories: [
        {
          kind: "user_input",
          question: expect.stringContaining("4 complete days"),
          reason: expect.stringContaining("not acquisition"),
        },
      ],
    });
    expect(h.dependencies.prepareExperiment).not.toHaveBeenCalled();
    expect(h.create).toHaveBeenCalledTimes(1);
  });

  it("prepares a ready draft protocol within the existing mission cadence", async () => {
    const h = harness();
    const evidenceId = randomUUID();
    h.dependencies.prepareListingObservationPlan.mockResolvedValue({
      plan: { status: "draft" },
      evidenceId,
      notReadyReasons: [],
    });
    expect(await h.tick()).toMatchObject({ state: "collecting" });
    expect(h.dependencies.prepareListingObservationPlan).toHaveBeenCalledWith(
      appId,
    );
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.create.mock.calls[0]?.[0].capability).toBe(
      publicPlayEvidenceCapability,
    );
  });

  it("shows an optional future CSV input advisory without changing tracking or requests", async () => {
    const h = harness();
    h.dependencies.prepareListingObservationPlan.mockResolvedValue({
      plan: null,
      evidenceId: null,
      notReadyReasons: ["source_stale"],
    });
    expect(await h.tick()).toMatchObject({
      state: "collecting",
      requests: [],
      futureMeasurementAdvisories: [
        expect.objectContaining({
          key: "future_intent_observation",
          kind: "user_input",
          reason: expect.stringContaining(
            "does not satisfy the existing acquisition experiment baseline",
          ),
        }),
      ],
    });
    expect(h.create).toHaveBeenCalledTimes(1);
  });

  it("preserves existing acquisition requests when future preparation needs input", async () => {
    const h = harness();
    const requiredRequest: GrowthMissionRequest = {
      key: "measurement_baseline",
      action: "measurement",
      kind: "awaiting_data",
      question: "Complete the frozen acquisition baseline.",
      reason: "Existing experiment prerequisite.",
    };
    h.dependencies.readiness.mockResolvedValue({
      requests: [requiredRequest],
      collections: [],
    });
    h.dependencies.prepareListingObservationPlan.mockResolvedValue({
      plan: null,
      evidenceId: null,
      notReadyReasons: ["source_attestation_required"],
    });
    expect(await h.tick()).toMatchObject({
      state: "collecting",
      requests: [requiredRequest],
      futureMeasurementAdvisories: [
        expect.objectContaining({ kind: "user_input" }),
      ],
    });
  });

  it("reports optional preparation errors without converting them into mission blockers", async () => {
    const h = harness();
    h.dependencies.prepareListingObservationPlan.mockRejectedValue(
      new Error("database unavailable"),
    );
    expect(await h.tick()).toMatchObject({
      state: "collecting",
      requests: [],
      futureMeasurementAdvisories: [
        expect.objectContaining({ kind: "system_failure" }),
      ],
    });
    expect(h.create).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])(
    "requires human approval=%s before advancing a prepared stage",
    async (requireStageApproval) => {
      const h = harness();
      h.app.configuration.growthMission = { requireStageApproval };
      await h.tick();
      h.finish("collect", {
        evidenceId: randomUUID(),
        signalSha256: "a".repeat(64),
      });
      await h.tick();
      h.finish("research", { summary: "Scoped research" });
      await h.tick();
      h.finish("draft", { summary: "Verified draft" });
      const prepared = {
        requests: [],
        listingProposalId: randomUUID(),
        experimentId: randomUUID(),
      };
      h.dependencies.prepareExperiment.mockResolvedValue(prepared);
      h.dependencies.approveStage.mockResolvedValue({ actionId: randomUUID() });
      expect(await h.tick()).toMatchObject({
        state: requireStageApproval ? "approval_ready" : "observing",
      });
      expect(h.dependencies.approveStage).toHaveBeenCalledTimes(
        requireStageApproval ? 0 : 1,
      );
      if (!requireStageApproval)
        expect(h.dependencies.approveStage).toHaveBeenCalledWith(appId, {
          listingProposalId: prepared.listingProposalId,
          experimentId: prepared.experimentId,
        });
    },
  );
  it.each([true, false])(
    "keeps failed plan preparation blocked with human approval=%s",
    async (requireStageApproval) => {
      const h = harness();
      h.app.configuration.growthMission = { requireStageApproval };
      await h.tick();
      h.finish("collect", {
        evidenceId: randomUUID(),
        signalSha256: "a".repeat(64),
      });
      await h.tick();
      h.finish("research", { summary: "Research" });
      await h.tick();
      h.finish("draft", { summary: "Draft" });
      h.dependencies.prepareExperiment.mockResolvedValue({
        requests: [
          {
            key: "measurement_baseline",
            action: "measurement",
            kind: "system_failure",
            question: "Measurement plan failed validation.",
            reason: "System maintenance must inspect the saved experiment.",
          },
        ],
        listingProposalId: randomUUID(),
        experimentId: randomUUID(),
      });
      expect(await h.tick()).toMatchObject({
        state: "blocked",
        requests: [expect.objectContaining({ kind: "system_failure" })],
      });
      expect(h.dependencies.approveStage).not.toHaveBeenCalled();
    },
  );
  it("does not approve an automatic stage if cancellation arrives during preparation", async () => {
    const h = harness();
    h.app.configuration.growthMission = { requireStageApproval: false };
    await h.tick();
    h.finish("collect", {
      evidenceId: randomUUID(),
      signalSha256: "a".repeat(64),
    });
    await h.tick();
    h.finish("research", { summary: "Research" });
    await h.tick();
    h.finish("draft", { summary: "Draft" });
    let cancelled = false;
    h.context.isCancellationRequested = vi.fn(async () => cancelled);
    h.dependencies.prepareExperiment.mockImplementation(async () => {
      cancelled = true;
      return {
        requests: [],
        listingProposalId: randomUUID(),
        experimentId: randomUUID(),
      };
    });
    expect(await h.tick()).toMatchObject({ state: "paused" });
    expect(h.dependencies.approveStage).not.toHaveBeenCalled();
  });
  it("collects newly available prerequisites with stable retry identity and resumes without restarting", async () => {
    const h = harness();
    const request: GrowthMissionRequest = {
      key: "verified_claims",
      action: "setup",
      question: "Confirm features",
      reason: "Claims are not verified",
    };
    h.dependencies.readiness.mockResolvedValue({
      requests: [request],
      collections: [
        {
          key: "baseline:connection",
          capability: "measurement.collect.ga4",
          input: { connectionId: randomUUID() },
        },
      ],
    });
    expect(await h.tick()).toMatchObject({
      state: "preparing",
      requests: [request],
    });
    const [first] = h.create.mock.calls;
    expect(first?.[0].idempotencyKey).toBe(
      `mission:${missionId}:0:baseline:connection`,
    );
    await h.tick();
    expect(h.create).toHaveBeenCalledTimes(1);
    h.finish("baseline:connection", { observationCount: 0 });
    const empty = await h.tick();
    expect(empty).toMatchObject({
      requests: expect.arrayContaining([
        expect.objectContaining({ key: "measurement_baseline" }),
      ]),
    });
    expect(h.create).toHaveBeenCalledTimes(2); // public collection can proceed without a private baseline
    h.dependencies.readiness.mockResolvedValue({
      requests: [],
      collections: [],
    });
    expect(await h.tick()).toMatchObject({ requests: [] });
  });
  it("classifies provider-stage failure and malformed completed receipts as system attention, not setup questions", async () => {
    for (const malformed of [false, true]) {
      const h = harness();
      await h.tick();
      const child = [...h.rows.values()][0]!;
      if (malformed) h.finish("collect", { unexpected: "provider payload" });
      else child.status = "dead_letter";
      const outcome = GrowthMissionStatusSchema.parse(await h.tick());
      expect(outcome).toMatchObject({
        state: "blocked",
        requests: [
          expect.objectContaining({
            kind: "system_failure",
            action: "run",
            runId: child.id,
          }),
        ],
      });
      expect(
        outcome.requests.some((request) => request.kind === "user_input"),
      ).toBe(false);
      expect(h.create).toHaveBeenCalledTimes(1);
    }
  });

  it("keeps missing credentials distinct from a completed empty report and a safety pause", async () => {
    const h = harness();
    h.dependencies.readiness.mockResolvedValue({
      requests: [
        {
          key: "analytics_access",
          action: "setup",
          question: "Select this app's GA4 property",
          reason: "No usable credential",
        },
      ],
      collections: [],
    });
    expect(await h.tick()).toMatchObject({
      requests: [expect.objectContaining({ kind: "user_input" })],
    });
    const empty = harness();
    empty.dependencies.readiness.mockResolvedValue({
      requests: [],
      collections: [
        {
          key: "baseline:connection",
          capability: "measurement.collect.ga4",
          input: {},
        },
      ],
    });
    await empty.tick();
    empty.finish("baseline:connection", { observationCount: 0 });
    expect(await empty.tick()).toMatchObject({
      requests: [expect.objectContaining({ kind: "awaiting_data" })],
    });
    const paused = harness();
    paused.app.controls.externalActionsEnabled = false;
    expect(await paused.tick()).toMatchObject({
      state: "paused",
      requests: [expect.objectContaining({ kind: "safety_pause" })],
    });
  });

  it.each(["measurement.collect.ga4", "measurement.collect.store_reports"])(
    "classifies empty versus unusable %s receipts from recorded counts",
    async (capability) => {
      for (const [output, kind] of [
        [{ observationCount: 0 }, "awaiting_data"],
        [{ observationCount: 3 }, "system_failure"],
        [{ unexpected: "private provider payload" }, "system_failure"],
      ] as const) {
        const h = harness();
        h.dependencies.readiness.mockResolvedValue({
          requests: [],
          collections: [{ key: "baseline:connection", capability, input: {} }],
        });
        await h.tick();
        h.finish("baseline:connection", output);
        const result = GrowthMissionStatusSchema.parse(await h.tick());
        expect(result.requests).toMatchObject([
          expect.objectContaining({ key: "measurement_baseline", kind }),
        ]);
        expect(JSON.stringify(result.requests)).not.toContain(
          "private provider payload",
        );
        expect(h.create).toHaveBeenCalledTimes(2);
      }
    },
  );

  it("advances from real evidence to research to concrete draft across reconstructed handlers, without publishing", async () => {
    const h = harness();
    expect(await h.tick()).toMatchObject({ state: "collecting" });
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(await h.tick()).toMatchObject({ state: "collecting" });
    expect(h.create).toHaveBeenCalledTimes(1);
    h.finish("collect", {
      evidenceId: randomUUID(),
      signalSha256: "a".repeat(64),
    });
    expect(await h.tick()).toMatchObject({ state: "researching" });
    h.finish("research", {
      summary: "Evidence-backed production listing research",
    });
    expect(await h.tick()).toMatchObject({ state: "drafting" });
    expect(h.create.mock.calls[2]?.[0]).toMatchObject({
      capability: "marketing.aso",
      input: { research: "Evidence-backed production listing research" },
      parentRunId: null,
      correlationId: missionId,
    });
    h.finish("draft", {
      summary: "Current and proposed copy with prerequisites",
    });
    expect(await h.tick()).toMatchObject({
      state: "draft_ready",
      blockers: [expect.stringContaining("No canonical measurement")],
    });
    expect(h.create).toHaveBeenCalledTimes(3);
    expect([...h.rows.values()].map((r) => r.capability)).toEqual([
      publicPlayEvidenceCapability,
      "marketing.research",
      "marketing.aso",
    ]);
  });

  it("refreshes evidence next week but does not repeat paid work on unchanged signals", async () => {
    const h = harness();
    await h.tick();
    h.finish("collect", {
      evidenceId: randomUUID(),
      signalSha256: "a".repeat(64),
    });
    await h.tick();
    h.finish("research", { summary: "research" });
    await h.tick();
    h.finish("draft", { summary: "draft" });
    h.setClock(new Date(now.getTime() + 7 * 86_400_000));
    expect(await h.tick()).toMatchObject({ state: "collecting", cycle: 1 });
    const fresh = h.rows.get(`mission:${missionId}:1:collect`)!;
    fresh.status = "completed";
    fresh.output = { evidenceId: randomUUID(), signalSha256: "a".repeat(64) };
    expect(await h.tick()).toMatchObject({ state: "observing", cycle: 1 });
    expect(h.create).toHaveBeenCalledTimes(4);
    h.dependencies.measurements.mockResolvedValue({
      count: 1,
      signature: "new-measurement",
    });
    expect(await h.tick()).toMatchObject({ state: "researching" });
    expect(h.create).toHaveBeenCalledTimes(5);
  });

  it("refreshes a bound conversion export once per UTC day and skips marketing turns", async () => {
    const h = harness();
    const connectionId = randomUUID();
    const collectionKey = `mission:${missionId}:store-conversion:${connectionId}:2026-10-27`;
    h.dependencies.hasActiveStoreConversionPlans.mockResolvedValue(true);
    h.dependencies.readiness.mockResolvedValue({
      requests: [],
      collections: [
        {
          key: `conversion:${connectionId}`,
          capability: "measurement.collect.store_reports",
          input: { connectionId, reportKind: "discovery" },
        },
      ],
    });
    expect(await h.tick()).toMatchObject({ state: "preparing" });
    expect(h.create.mock.calls[0]?.[0].idempotencyKey).toBe(collectionKey);
    await h.tick();
    expect(h.create).toHaveBeenCalledTimes(1);
    h.rows.get(collectionKey)!.status = "completed";
    h.rows.get(collectionKey)!.output = { observationCount: 3 };
    expect(await h.tick()).toMatchObject({ state: "collecting" });
    h.finish("collect", {
      evidenceId: randomUUID(),
      signalSha256: "a".repeat(64),
    });
    h.dependencies.trackStoreConversions.mockResolvedValue([
      {
        experimentId: randomUUID(),
        proposalId: randomUUID(),
        status: "collecting",
        outcome: null,
        coveredDays: 1,
        requiredDays: 28,
        blocker: null,
      },
    ]);
    expect(await h.tick()).toMatchObject({ state: "observing" });
    expect(h.create).toHaveBeenCalledTimes(2);
    expect(h.dependencies.measurements).not.toHaveBeenCalled();
    expect([...h.rows.values()].map((child) => child.capability)).not.toContain(
      "marketing.research",
    );
    expect([...h.rows.values()].map((child) => child.capability)).not.toContain(
      "marketing.aso",
    );
  });

  it("keeps acquisition tracking active when optional intent readout fails, with scoped logging", async () => {
    const h = harness();
    await h.tick();
    h.finish("collect", {
      evidenceId: randomUUID(),
      signalSha256: "a".repeat(64),
    });
    h.dependencies.trackListingIntents.mockRejectedValue(
      new Error("Intent source unavailable"),
    );
    h.dependencies.trackStoreConversions.mockResolvedValue([
      {
        experimentId: randomUUID(),
        proposalId: randomUUID(),
        status: "collecting",
        outcome: null,
        coveredDays: 1,
        requiredDays: 28,
        blocker: null,
      },
    ]);
    const warn = vi.spyOn(logger, "warn");
    try {
      expect(await h.tick()).toMatchObject({ state: "observing" });
      expect(h.dependencies.trackStoreConversions).toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: "growth_mission.intent_readout_failed",
          applicationId: h.context.run.applicationId,
          runId: h.context.run.id,
          err: expect.any(Object),
        }),
        expect.any(String),
      );
    } finally {
      warn.mockRestore();
    }
  });
  it.each([
    ["unknown", "awaiting_data"],
    ["source_unavailable", "awaiting_data"],
    ["processing_mismatch", "system_failure"],
  ] as const)(
    "surfaces %s reporting coverage as %s without starting research",
    async (sourceState, kind) => {
      const h = harness();
      await h.tick();
      h.finish("collect", {
        evidenceId: randomUUID(),
        signalSha256: "a".repeat(64),
      });
      h.dependencies.trackStoreConversions.mockResolvedValue([
        {
          experimentId: randomUUID(),
          proposalId: randomUUID(),
          status: "collecting",
          outcome: null,
          coveredDays: 1,
          requiredDays: 28,
          blocker: null,
          reportingCoverage: reportingCoverage(sourceState),
        },
      ]);
      const result = await h.tick();
      expect(result).toMatchObject({
        state: "observing",
        requests: [{ key: "measurement_reporting", kind }],
      });
      expect(result.requests[0]?.reason).toContain("Next needed reporting day");
      expect(h.create).toHaveBeenCalledTimes(1);
      expect(
        [...h.rows.values()].map((child) => child.capability),
      ).not.toContain("marketing.research");
    },
  );
  it("clears reporting request on the next tick when coverage recovers", async () => {
    const h = harness();
    await h.tick();
    h.finish("collect", {
      evidenceId: randomUUID(),
      signalSha256: "a".repeat(64),
    });
    h.dependencies.trackStoreConversions.mockResolvedValue([
      {
        experimentId: randomUUID(),
        proposalId: randomUUID(),
        status: "collecting",
        outcome: null,
        coveredDays: 1,
        requiredDays: 28,
        blocker: null,
        reportingCoverage: reportingCoverage("source_unavailable"),
      },
    ]);
    expect((await h.tick()).requests).toHaveLength(1);
    h.dependencies.trackStoreConversions.mockResolvedValue([
      {
        experimentId: randomUUID(),
        proposalId: randomUUID(),
        status: "collecting",
        outcome: null,
        coveredDays: 28,
        requiredDays: 28,
        blocker: null,
        reportingCoverage: reportingCoverage("covered"),
      },
    ]);
    expect(await h.tick()).toMatchObject({ state: "observing", requests: [] });
    expect(h.create).toHaveBeenCalledTimes(1);
  });
  it("prioritizes a later processing mismatch over an earlier unavailable feed", async () => {
    const h = harness();
    await h.tick();
    h.finish("collect", {
      evidenceId: randomUUID(),
      signalSha256: "a".repeat(64),
    });
    h.dependencies.trackStoreConversions.mockResolvedValue([
      {
        experimentId: randomUUID(),
        proposalId: randomUUID(),
        status: "collecting",
        outcome: null,
        coveredDays: 1,
        requiredDays: 28,
        blocker: null,
        reportingCoverage: reportingCoverage("source_unavailable"),
      },
      {
        experimentId: randomUUID(),
        proposalId: randomUUID(),
        status: "collecting",
        outcome: null,
        coveredDays: 1,
        requiredDays: 28,
        blocker: null,
        reportingCoverage: reportingCoverage("processing_mismatch"),
      },
    ]);
    const result = await h.tick();
    expect(result.requests).toHaveLength(1);
    expect(result.requests[0]).toMatchObject({
      key: "measurement_reporting",
      kind: "system_failure",
    });
    expect(result.requests[0]?.reason).toContain(
      "canonical observations do not match",
    );
    expect(h.create).toHaveBeenCalledTimes(1);
  });
  it("retains readiness and preparation requests alongside current reporting coverage", async () => {
    const h = harness();
    await h.tick();
    h.finish("collect", {
      evidenceId: randomUUID(),
      signalSha256: "a".repeat(64),
    });
    h.dependencies.readiness.mockResolvedValue({
      requests: [
        {
          key: "external_reads",
          action: "setup",
          kind: "safety_pause",
          question: "Review external read permission.",
          reason: "This safety control is off.",
        },
        {
          key: "measurement_baseline",
          action: "measurement",
          kind: "system_failure",
          question: "Inspect the previous measurement preparation receipt.",
          reason: "Retain this preparation diagnostic.",
        },
      ],
      collections: [],
    });
    h.dependencies.trackStoreConversions.mockResolvedValue([
      {
        experimentId: randomUUID(),
        proposalId: randomUUID(),
        status: "collecting",
        outcome: null,
        coveredDays: 1,
        requiredDays: 28,
        blocker: null,
        reportingCoverage: reportingCoverage("source_unavailable"),
      },
    ]);
    const result = await h.tick();
    expect(result.state).toBe("observing");
    expect(result.requests[0]).toMatchObject({
      key: "external_reads",
      kind: "safety_pause",
    });
    expect(result.requests[1]).toMatchObject({
      key: "measurement_baseline",
      kind: "system_failure",
    });
    expect(result.requests[2]).toMatchObject({
      key: "measurement_reporting",
      kind: "awaiting_data",
    });
    expect(result.summary).toContain("waiting for current reporting coverage");
    expect(result.summary).not.toContain("reporting needs system attention");
    expect(result.requests).toHaveLength(3);
    expect(h.create).toHaveBeenCalledTimes(1);
  });
  it("marks incomplete reporting coverage without a receipt as unverified", async () => {
    const h = harness();
    await h.tick();
    h.finish("collect", {
      evidenceId: randomUUID(),
      signalSha256: "a".repeat(64),
    });
    h.dependencies.trackStoreConversions.mockResolvedValue([
      {
        experimentId: randomUUID(),
        proposalId: randomUUID(),
        status: "collecting",
        outcome: null,
        coveredDays: 1,
        requiredDays: 28,
        blocker: null,
      },
    ]);
    const result = await h.tick();
    expect(result.requests).toMatchObject([
      { key: "measurement_reporting", kind: "awaiting_data" },
    ]);
    expect(result.requests[0]?.reason).toContain(
      "Provider reporting availability is unverified.",
    );
    expect(result.requests[0]?.reason).not.toMatch(
      /reporting day: \d{4}-\d{2}-\d{2}/,
    );
    expect(h.create).toHaveBeenCalledTimes(1);
  });
  it("does not report gaps for experiment days that are not closed yet", async () => {
    const h = harness();
    await h.tick();
    h.finish("collect", {
      evidenceId: randomUUID(),
      signalSha256: "a".repeat(64),
    });
    const coverage = reportingCoverage("source_unavailable");
    coverage.nextNeededClosedDay = null;
    h.dependencies.trackStoreConversions.mockResolvedValue([
      {
        experimentId: randomUUID(),
        proposalId: randomUUID(),
        status: "collecting",
        outcome: null,
        coveredDays: 1,
        requiredDays: 28,
        blocker: null,
        reportingCoverage: coverage,
      },
    ]);
    expect(await h.tick()).toMatchObject({ state: "observing", requests: [] });
  });
  it("maps reporting coverage from the canonical readout in the registration mapper", () => {
    const coverage = reportingCoverage("source_unavailable");
    expect(
      mapGrowthMissionTracking({
        id: randomUUID(),
        storeConversionPlan: { durationDays: 28, binding: {} },
        storeConversionReadout: {
          status: "collecting",
          outcome: null,
          coveredDays: 1,
          window: { durationDays: 28 },
          blocker: null,
          reportingCoverage: coverage,
        },
      }),
    ).toMatchObject({ reportingCoverage: coverage });
  });
  it.each(["failed", "dead_letter", "cancelled", "waiting"] as const)(
    "does not replay a %s child in a later cycle",
    async (status) => {
      const h = harness();
      await h.tick();
      const child = [...h.rows.values()][0]!;
      child.status = status;
      h.setClock(new Date(now.getTime() + 8 * 86_400_000));
      expect(await h.tick()).toMatchObject({
        state: "blocked",
        runIds: [child.id],
      });
      expect(h.create).toHaveBeenCalledTimes(1);
    },
  );

  it("refuses foreign children and a mismatched company before dispatch", async () => {
    const h = harness();
    h.runs.listMissionRuns.mockResolvedValue([
      run({ applicationId: randomUUID() }),
    ]);
    await expect(h.tick()).rejects.toThrow("child scope mismatch");
    h.app.companyId = randomUUID();
    await expect(h.tick()).rejects.toThrow("application scope mismatch");
    expect(h.create).not.toHaveBeenCalled();
  });

  it("honors kill switches, platform stop, cancellation and missing package without I/O", async () => {
    const h = harness();
    h.app.controls.externalActionsEnabled = false;
    expect(await h.tick()).toMatchObject({ state: "paused" });
    h.app.controls.externalActionsEnabled = true;
    h.dependencies.isStopped.mockResolvedValue(true);
    expect(await h.tick()).toMatchObject({ state: "paused" });
    h.dependencies.isStopped.mockResolvedValue(false);
    h.context.isCancellationRequested = async () => true;
    expect(await h.tick()).toMatchObject({ state: "paused" });
    h.context.isCancellationRequested = async () => false;
    h.app.configuration.stores.googlePlayPackage = null;
    expect(await h.tick()).toMatchObject({
      state: "awaiting_input",
      requests: [
        expect.objectContaining({ kind: "user_input", key: "listing_access" }),
      ],
    });
    expect(h.create).not.toHaveBeenCalled();
  });

  it("preserves collection but does not admit a model with the model switch off", async () => {
    const h = harness();
    await h.tick();
    h.finish("collect", {
      evidenceId: randomUUID(),
      signalSha256: "a".repeat(64),
    });
    h.app.controls.modelActionsEnabled = false;
    expect(await h.tick()).toMatchObject({ state: "paused" });
    expect(h.create).toHaveBeenCalledTimes(1);
  });

  it("drops mutation/delegation proposals deterministically and requires valid pinned evidence", () => {
    const child = run({ input: { evidenceIds: [appId] } });
    const modelResult = {
      proposedActions: [{ capability: "publish" }],
      delegationCandidates: [{ role: "director" }],
      summary: "Draft",
    } as unknown as AgentResult;
    expect(constrainGrowthMissionResult(child, modelResult)).toMatchObject({
      proposedActions: [],
      delegationCandidates: [],
      summary: "Draft",
    });
    expect(growthMissionEvidenceIds(child)).toEqual([appId]);
    expect(() => growthMissionEvidenceIds(run({ input: {} }))).toThrow();
    const humanRun = run({ createdBy: { kind: "human", id: "operator" } });
    expect(constrainGrowthMissionResult(humanRun, modelResult)).toBe(
      modelResult,
    );
  });
});
