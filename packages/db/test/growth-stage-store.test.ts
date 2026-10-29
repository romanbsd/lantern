import { randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  googlePlayMcpAdapterRevision,
  googlePlayMcpProvider,
  googlePlayListingPublicationCapability,
  googlePlayPublisherScope,
  googlePlayListingWriteScope,
  googlePlayEditCommitScope,
} from "@lantern/contracts";
import { growthStageFixture } from "../../../test-support/growth-stage-fixture.js";
import { PostgresGrowthStageStore } from "../src/growth-stage-store.js";

const reads = vi.hoisted(() => ({
  snapshot: vi.fn(),
  proposals: vi.fn(),
  connections: vi.fn(),
  actions: vi.fn(),
  research: vi.fn(),
  evidence: vi.fn(),
  stopped: vi.fn(),
}));
vi.mock("../src/lifecycle-store.js", () => ({
  PostgresLifecycleStore: class {
    snapshot = reads.snapshot;
  },
}));
vi.mock("../src/store-listing-store.js", () => ({
  PostgresStoreListingStore: class {
    listProposals = reads.proposals;
  },
  StoreListingConflictError: class extends Error {},
}));
vi.mock("../src/integration-connection-store.js", () => ({
  PostgresIntegrationConnectionStore: class {
    list = reads.connections;
  },
}));
vi.mock("../src/external-action-store.js", () => ({
  PostgresExternalActionStore: class {
    list = reads.actions;
  },
}));
vi.mock("../src/run-store.js", () => ({
  PostgresRunStore: class {
    listRecentCompleted = reads.research;
  },
}));
vi.mock("../src/evidence-store.js", () => ({
  PostgresEvidenceStore: class {
    getManyForModel = reads.evidence;
  },
}));
vi.mock("../src/platform-emergency-stop-store.js", () => ({
  PostgresPlatformEmergencyStopStore: class {
    isStopped = reads.stopped;
  },
}));

function setup() {
  const fixture = growthStageFixture();
  const { review, configuration, researchRunId } = fixture;
  const observationId = randomUUID(),
    opportunityId = randomUUID();
  const experiment = structuredClone(review.experiment!);
  const proposal = structuredClone(review.proposal!);
  const application = {
    company_id: review.companyId,
    company_status: "active",
    status: "active",
    configuration,
    publishing_enabled: true,
    external_actions_enabled: true,
  };
  const context = {
    experiments: [experiment],
    hypotheses: [
      {
        applicationId: review.applicationId,
        id: experiment.hypothesisId,
        opportunityIds: [opportunityId],
        statement: "Clear verified wording may improve conversion.",
        falsificationCondition:
          "No observed improvement with adequate traffic.",
      },
    ],
    opportunities: [
      {
        id: opportunityId,
        applicationId: review.applicationId,
        observationIds: [observationId],
      },
    ],
    observations: [
      {
        id: observationId,
        applicationId: review.applicationId,
        evidenceIds: [review.evidence[0]!.id],
      },
    ],
  };
  const connection = {
    id: review.connectionId,
    applicationId: review.applicationId,
    companyId: review.companyId,
    scope: "application",
    provider: googlePlayMcpProvider,
    enabled: true,
    health: { status: "healthy" },
    secretRef: "LANTERN_STAGE_FIXTURE_CREDENTIAL",
    manifestRevision: googlePlayMcpAdapterRevision,
    capabilities: [googlePlayListingPublicationCapability],
    grantedScopes: [
      googlePlayPublisherScope,
      googlePlayListingWriteScope,
      googlePlayEditCommitScope,
    ],
    accountIdentity: "applications/org.example.grow",
  };
  const research = {
    id: researchRunId,
    applicationId: review.applicationId,
    companyId: review.companyId,
    output: {
      summary: "One sampled review suggests a wording test, not a proven win.",
      lifecycleCandidates: { hypotheses: [{ key: "positioning" }] },
    },
  };
  const evidence = review.evidence.map((item) => ({
    ...item,
    applicationId: review.applicationId,
    companyId: review.companyId,
    content: { summary: item.summary },
  }));
  reads.snapshot.mockResolvedValue(context);
  reads.proposals.mockResolvedValue([proposal]);
  reads.connections.mockResolvedValue([connection]);
  reads.actions.mockResolvedValue([]);
  reads.research.mockResolvedValue([research]);
  reads.evidence.mockResolvedValue(evidence);
  reads.stopped.mockResolvedValue(false);
  const query = vi.fn(async () => [application]);
  const load = () =>
    new PostgresGrowthStageStore(query as unknown as Sql).review(
      review.applicationId,
    );
  return {
    ...fixture,
    experiment,
    proposal,
    application,
    context,
    connection,
    research,
    evidence,
    query,
    load,
  };
}

describe("canonical pilot stage projection", () => {
  beforeEach(() => vi.resetAllMocks());
  it("shows only hypothesis-linked research and hydrated source facts for the selected application", async () => {
    const f = setup();
    reads.research.mockResolvedValue([
      { ...f.research, applicationId: randomUUID() },
      { ...f.research, companyId: randomUUID() },
      {
        ...f.research,
        id: randomUUID(),
        output: {
          summary: "Unrelated latest report",
          lifecycleCandidates: { hypotheses: [{ key: "positioning" }] },
        },
      },
      f.research,
    ]);
    const result = await f.load();
    expect(result).toMatchObject({
      state: "awaiting_approval",
      requireStageApproval: true,
      proposal: { id: f.proposal.id },
      blockers: [],
      research: [
        { runId: f.researchRunId, summary: f.research.output.summary },
      ],
      evidence: [
        { id: f.evidence[0]!.id, summary: f.evidence[0]!.content.summary },
      ],
    });
    expect(result?.rationale).toEqual([
      f.context.hypotheses[0]!.statement,
      `What would disprove this: ${f.context.hypotheses[0]!.falsificationCondition}`,
    ]);
    expect(reads.evidence).toHaveBeenCalledWith(f.review.applicationId, [
      f.evidence[0]!.id,
    ]);
    expect(reads.research).toHaveBeenCalledWith(
      f.review.applicationId,
      "marketing.research",
    );
  });
  it("binds the reviewed digest to configuration and explicit human-approval policy", async () => {
    const f = setup();
    const initial = await f.load();
    f.application.configuration = {
      ...f.configuration,
      productSummary: "Changed verified product context",
    };
    expect((await f.load())?.stageSha256).not.toBe(initial?.stageSha256);
    f.application.configuration = {
      ...f.configuration,
      growthMission: { requireStageApproval: false },
    };
    expect(await f.load()).toMatchObject({
      state: "awaiting_approval",
      requireStageApproval: false,
    });
    expect((await f.load())?.stageSha256).not.toBe(initial?.stageSha256);
  });
  it("refuses current safety controls, stale baselines and missing authoritative evidence", async () => {
    const f = setup();
    f.application.company_status = "paused";
    f.application.status = "paused";
    f.application.publishing_enabled = false;
    f.application.external_actions_enabled = false;
    reads.stopped.mockResolvedValue(true);
    f.experiment.storeConversionPlan!.baseline.freshUntil =
      "2000-01-01T00:00:00Z";
    reads.evidence.mockResolvedValue([]);
    const result = await f.load();
    expect(result?.state).toBe("blocked");
    for (const text of [
      "workspace is paused",
      "application is not active",
      "External actions are disabled",
      "Publishing is off",
      "emergency stop",
      "baseline expired",
      "supporting evidence",
    ])
      expect(result?.blockers.some((reason) => reason.includes(text))).toBe(
        true,
      );
    expect(result?.evidence).toEqual([]);
  });
  it("does not authorize an invalid, foreign, incomplete or unpinned publication connection", async () => {
    const f = setup();
    for (const connection of [
      { ...f.connection, accountIdentity: "not-an-account" },
      { ...f.connection, applicationId: randomUUID() },
      { ...f.connection, companyId: randomUUID() },
      { ...f.connection, accountIdentity: "applications/org.example.foreign" },
      { ...f.connection, manifestRevision: "unreviewed" },
      { ...f.connection, grantedScopes: [googlePlayPublisherScope] },
      { ...f.connection, health: { status: "unhealthy" } },
    ]) {
      reads.connections.mockResolvedValue([connection]);
      expect(await f.load()).toMatchObject({
        state: "blocked",
        connectionId: null,
        blockers: expect.arrayContaining([
          expect.stringContaining("least-privilege"),
        ]),
      });
    }
  });
  it("refuses future or cross-company supporting evidence and ambiguous reviewed experiments", async () => {
    const f = setup();
    for (const evidence of [
      { ...f.evidence[0]!, companyId: randomUUID() },
      { ...f.evidence[0]!, observedAt: "2099-01-01T00:00:00Z" },
    ]) {
      reads.evidence.mockResolvedValue([evidence]);
      expect(await f.load()).toMatchObject({
        state: "blocked",
        blockers: expect.arrayContaining([
          expect.stringContaining("supporting evidence"),
        ]),
      });
    }
    reads.evidence.mockResolvedValue(f.evidence);
    f.context.experiments.push({
      ...f.experiment,
      id: randomUUID() as typeof f.experiment.id,
    });
    expect(await f.load()).toMatchObject({
      state: "blocked",
      blockers: expect.arrayContaining([
        expect.stringContaining("same creation time"),
      ]),
    });
  });
  it("has no stage or dependent reads when the scoped application is missing", async () => {
    const f = setup();
    f.query.mockResolvedValue([]);
    expect(await f.load()).toBeNull();
    expect(reads.snapshot).not.toHaveBeenCalled();
    expect(reads.evidence).not.toHaveBeenCalled();
  });
  it("projects durable execution and observation without mistaking unrelated actions for this stage", async () => {
    const f = setup();
    const action = {
      id: randomUUID(),
      applicationId: f.review.applicationId,
      companyId: f.review.companyId,
      capability: googlePlayListingPublicationCapability,
      request: {
        connectionId: f.connection.id,
        packageName: "org.example.grow",
        proposal: f.proposal,
        previewDiff: f.proposal.diff,
      },
      status: "approved",
    };
    for (const [status, state] of [
      ["approved", "executing"],
      ["executing", "executing"],
      ["reconciling", "executing"],
      ["succeeded", "awaiting_publication"],
    ]) {
      reads.actions.mockResolvedValue([
        { ...action, companyId: randomUUID() },
        { ...action, request: { untrusted: true } },
        { ...action, status },
      ]);
      expect(await f.load()).toMatchObject({
        state,
        actionId: action.id,
        actionStatus: status,
      });
    }
    reads.actions.mockResolvedValue([{ ...action, status: "rejected" }]);
    expect(await f.load()).toMatchObject({
      state: "blocked",
      blockers: expect.arrayContaining([
        expect.stringContaining("will not be replayed"),
      ]),
    });
    reads.actions.mockResolvedValue([action, { ...action, id: randomUUID() }]);
    expect(await f.load()).toMatchObject({
      state: "blocked",
      actionId: null,
      blockers: expect.arrayContaining([
        expect.stringContaining("Multiple publication actions"),
      ]),
    });
  });
});
