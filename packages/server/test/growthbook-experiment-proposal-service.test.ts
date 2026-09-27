import { describe, expect, it } from "vitest";
import { GrowthBookProposalConflictError } from "@lantern/db";
import type { ExternalAction } from "@lantern/company-model";
import { canonicalSha256 } from "@lantern/core";
import {
  GrowthBookExperimentMutationSchema,
  type GrowthBookFeatureExperimentSnapshot,
} from "@lantern/contracts";
import { assignmentDigest } from "@lantern/core";
import { classifyHttpError } from "../src/http-errors.js";
import {
  GrowthBookExperimentProposalService,
  GrowthBookProposalError,
} from "../src/growthbook-experiment-proposal-service.js";

const applicationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const connectionId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const evidenceId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function snapshot(): GrowthBookFeatureExperimentSnapshot {
  const variations = [
    { id: "var_control", key: "control", name: "Control", value: "off" },
    { id: "var_treatment", key: "treatment", name: "Treatment", value: "on" },
  ];
  const activePhase = {
    coverage: 0.2,
    dateEnded: null,
    dateStarted: "2026-09-01T00:00:00.000Z",
    hashAttribute: "id",
    hashVersion: 2 as const,
    name: "main",
    targetingCondition: '{"country":{"$eq":"US"}}',
    trafficSplit: [
      { variationId: "var_control", weight: 0.5 },
      { variationId: "var_treatment", weight: 0.5 },
    ],
  };
  const status = "running" as const;
  return {
    activePhase,
    environmentEnabled: true,
    featureValueType: "string",
    historicalPhases: [],
    identity: {
      applicationId: applicationId as never,
      assignmentConfigurationSha256: assignmentDigest({
        experimentId: "exp_1",
        featureId: "checkout",
        phase: activePhase,
        status,
        variations,
      }),
      environmentId: "production",
      experimentId: "exp_1",
      featureId: "checkout",
      integrationConnectionId: connectionId as never,
      projectId: "prj_1",
      providerRevision: 4,
    },
    observedAt: "2026-09-24T00:00:00.000Z",
    providerResponseDigest: "ab".repeat(32),
    rollbackRevisions: [2, 3],
    status,
    variations,
  };
}

function absentSnapshot(): GrowthBookFeatureExperimentSnapshot {
  const current = snapshot();
  const status = "absent" as const;
  return {
    ...current,
    activePhase: null,
    environmentEnabled: false,
    identity: {
      ...current.identity,
      assignmentConfigurationSha256: assignmentDigest({
        experimentId: null,
        featureId: "checkout",
        phase: null,
        status,
        variations: current.variations,
      }),
      experimentId: null,
      providerRevision: 0,
    },
    rollbackRevisions: [],
    status,
  };
}

function mutation(operation: "stop_experiment" | "change_allocation") {
  const current = snapshot();
  return GrowthBookExperimentMutationSchema.parse({
    beforeSnapshotEvidenceId: evidenceId,
    expectedAssignmentDigest: current.identity.assignmentConfigurationSha256,
    expectedProviderRevision: 4,
    guardrailMetrics: ["refund_rate"],
    hypothesis: "Treatment increases purchase rate",
    idempotencyKey: "idem-key-001-okay",
    killCriteria: "Stop if refund rate rises",
    measurementPlanId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    operation,
    plannedEnd: "2026-10-01T00:00:00.000Z",
    plannedStart: "2026-09-24T00:00:00.000Z",
    primaryMetric: "purchase_rate",
    rationale: "Bounded canary",
    requestId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    rollbackCriteria: "Revert if guardrail trips",
    rollbackOwner: "operator-1",
    ...(operation === "stop_experiment"
      ? { reason: "guardrail", results: "lost" }
      : {
          coverage: 0.5,
          phaseChange: "add_phase",
          phaseName: "scale",
          phaseStartedAt: "2026-09-24T00:00:00.000Z",
          trafficSplit: [
            { variationId: "var_control", weight: 0.2 },
            { variationId: "var_treatment", weight: 0.8 },
          ],
        }),
  });
}

function service(options: {
  capabilities: string[];
  decision?: {
    action: "stop" | "continue" | "scale";
    verdict: "accepted" | "refused";
    createdAt: string;
    experimentId?: string;
  } | null;
  binding?: boolean;
  canonicalExperimentExists?: boolean;
  remoteAbsent?: boolean;
}) {
  const proposals: unknown[] = [];
  const actions: ExternalAction[] = [];
  const evidence: Array<{ content: unknown; contentSha256: string }> = [];
  return {
    actions,
    evidence,
    proposals,
    svc: new GrowthBookExperimentProposalService({
      audit: async () => {},
      canonicalExperimentExists: async () =>
        options.canonicalExperimentExists ?? true,
      evidence: {
        record: async (item) => {
          evidence.push(item);
          return item;
        },
      },
      externalActions: {
        findByIdempotencyKey: async () => actions[0] ?? null,
        propose: async (action, _notBefore, guard) => {
          await guard?.({} as never);
          actions.push(action);
          return action;
        },
      },
      loadApplication: async () => ({
        companyId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
        externalActionsEnabled: true,
        status: "active",
      }),
      loadConnection: async () => ({
        accountIdentity: "prj_1/production",
        applicationId,
        capabilities: options.capabilities,
        companyId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
        enabled: true,
        healthStatus: "healthy",
        id: connectionId,
        provider: "growthbook",
      }),
      loadDecision: async () =>
        options.decision
          ? {
              action: options.decision.action,
              createdAt: options.decision.createdAt,
              experimentId:
                options.decision.experimentId ??
                "11111111-1111-4111-8111-111111111111",
              id: "99999999-9999-4999-8999-999999999999",
              measurementEvidenceId: evidenceId,
              verdict: options.decision.verdict,
            }
          : null,
      measurementPlanExists: async () => ({
        exists: true,
        primaryMetricMatches: true,
      }),
      now: () => new Date("2026-09-24T12:00:00.000Z"),
      proposals: {
        findByIdempotencyKey: async () => null,
        getBinding: async () =>
          options.binding
            ? {
                applicationId,
                lanternExperimentId: "11111111-1111-4111-8111-111111111111",
                integrationConnectionId: connectionId,
                providerExperimentId: "exp_1",
                projectId: "prj_1",
                environmentId: "production",
                featureId: "checkout",
                createdByActionId: "33333333-3333-4333-8333-333333333333",
              }
            : null,
        insertProposal: async (input) => {
          proposals.push(input);
        },
        insertSnapshot: async () => {},
      },
      readSnapshot: async () =>
        options.remoteAbsent ? absentSnapshot() : snapshot(),
    }),
  };
}

const writeCapabilities = [
  "growthbook.experiments.read",
  "growthbook.experiments.write",
  "growthbook.features.read",
  "growthbook.features.write",
];

describe("GrowthBook proposal service", () => {
  it("previews a canonical experiment create and refuses an unavailable canonical target", async () => {
    const remote = absentSnapshot();
    const stop = mutation("stop_experiment");
    const create = GrowthBookExperimentMutationSchema.parse({
      beforeSnapshotEvidenceId: stop.beforeSnapshotEvidenceId,
      guardrailMetrics: stop.guardrailMetrics,
      hypothesis: stop.hypothesis,
      idempotencyKey: stop.idempotencyKey,
      killCriteria: stop.killCriteria,
      measurementPlanId: stop.measurementPlanId,
      plannedEnd: stop.plannedEnd,
      plannedStart: stop.plannedStart,
      primaryMetric: stop.primaryMetric,
      rationale: stop.rationale,
      requestId: stop.requestId,
      rollbackCriteria: stop.rollbackCriteria,
      rollbackOwner: stop.rollbackOwner,
      operation: "create_experiment",
      expectedAssignmentDigest: remote.identity.assignmentConfigurationSha256,
      expectedProviderRevision: 0,
      lanternExperimentId: "11111111-1111-4111-8111-111111111111",
      trackingKey: "checkout_canary",
      variations: remote.variations,
      coverage: 0.1,
      hashAttribute: "id",
      hashVersion: 2,
      targetingCondition: "{}",
      valueType: "string",
      defaultValue: "off",
    });
    const accepted = service({
      capabilities: writeCapabilities,
      remoteAbsent: true,
    });
    const result = await accepted.svc.propose(
      applicationId,
      {
        environmentId: "production",
        featureId: "checkout",
        integrationConnectionId: connectionId as never,
        mutation: create,
        projectId: "prj_1",
      },
      "operator-1",
    );
    expect(result.action).toMatchObject({
      riskClass: 3,
      request: {
        experimentId: null,
        mutation: { operation: "create_experiment" },
      },
    });
    expect(accepted.proposals).toMatchObject([
      { status: "previewed", proposal: { preview: { risk: "high" } } },
    ]);

    const missing = service({
      capabilities: writeCapabilities,
      canonicalExperimentExists: false,
      remoteAbsent: true,
    });
    await expect(
      missing.svc.propose(
        applicationId,
        {
          environmentId: "production",
          featureId: "checkout",
          integrationConnectionId: connectionId as never,
          mutation: create,
          projectId: "prj_1",
        },
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "canonical_experiment_unavailable" });
    expect(missing.actions).toHaveLength(0);
  });
  it("refuses a read-only connection before creating an action", async () => {
    const { svc, actions } = service({
      capabilities: ["growthbook.experiments.read", "growthbook.features.read"],
    });
    const result = await svc.propose(
      applicationId,
      {
        environmentId: "production",
        featureId: "checkout",
        integrationConnectionId: connectionId as never,
        mutation: mutation("stop_experiment"),
        projectId: "prj_1",
      },
      "operator-1",
    );
    expect(result.refused).toContain("capability_not_granted");
    expect(result.action).toBeNull();
    expect(actions).toHaveLength(0);
  });

  it("refuses a refused decision and mismatched accepted decision operation", async () => {
    const refused = service({
      capabilities: writeCapabilities,
      decision: {
        action: "stop",
        createdAt: "2026-09-24T00:00:00.000Z",
        verdict: "refused",
      },
    });
    await expect(
      refused.svc.propose(
        applicationId,
        {
          decisionId: "99999999-9999-4999-8999-999999999999",
          environmentId: "production",
          featureId: "checkout",
          integrationConnectionId: connectionId as never,
          mutation: mutation("stop_experiment"),
          projectId: "prj_1",
        },
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(GrowthBookProposalError);

    const scaleOnStop = service({
      capabilities: writeCapabilities,
      decision: {
        action: "stop",
        createdAt: "2026-09-24T00:00:00.000Z",
        verdict: "accepted",
      },
    });
    await expect(
      scaleOnStop.svc.propose(
        applicationId,
        {
          decisionId: "99999999-9999-4999-8999-999999999999",
          environmentId: "production",
          featureId: "checkout",
          integrationConnectionId: connectionId as never,
          mutation: mutation("change_allocation"),
          projectId: "prj_1",
        },
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "decision_operation_mismatch" });

    const unlinked = service({ capabilities: writeCapabilities });
    const result = await unlinked.svc.propose(
      applicationId,
      {
        environmentId: "production",
        featureId: "checkout",
        integrationConnectionId: connectionId as never,
        mutation: mutation("stop_experiment"),
        projectId: "prj_1",
      },
      "operator-1",
    );
    expect(result.action?.status).toBe("pending_approval");
    expect(result.action?.causationId).toBe(result.proposalId);
    expect(result.action?.request).toMatchObject({
      operation: "stop_experiment",
    });
    const recorded = unlinked.proposals[0] as {
      proposal: { preview: { changedPaths: string[] } };
    };
    expect(recorded.proposal.preview.changedPaths).toContain("status");
    expect(canonicalSha256(result.action?.request)).toBe(
      result.action?.requestSha256,
    );
    expect(unlinked.evidence[0]?.contentSha256).toBe(
      canonicalSha256(unlinked.evidence[0]?.content),
    );
  });

  it("refuses a decision without a verified provider experiment binding", async () => {
    const fixture = service({
      capabilities: writeCapabilities,
      decision: {
        action: "stop",
        createdAt: "2026-09-24T00:00:00.000Z",
        experimentId: "22222222-2222-4222-8222-222222222222",
        verdict: "accepted",
      },
    });
    await expect(
      fixture.svc.propose(
        applicationId,
        {
          decisionId: "99999999-9999-4999-8999-999999999999",
          environmentId: "production",
          featureId: "checkout",
          integrationConnectionId: connectionId as never,
          mutation: mutation("stop_experiment"),
          projectId: "prj_1",
        },
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "decision_remote_binding_missing" });
    expect(fixture.actions).toHaveLength(0);
    expect(fixture.proposals).toHaveLength(0);
  });

  it("links an accepted stop decision only through its verified provider binding", async () => {
    const fixture = service({
      binding: true,
      capabilities: writeCapabilities,
      decision: {
        action: "stop",
        createdAt: "2026-09-24T00:00:00.000Z",
        verdict: "accepted",
      },
    });
    const result = await fixture.svc.propose(
      applicationId,
      {
        decisionId: "99999999-9999-4999-8999-999999999999",
        environmentId: "production",
        featureId: "checkout",
        integrationConnectionId: connectionId as never,
        mutation: mutation("stop_experiment"),
        projectId: "prj_1",
      },
      "operator-1",
    );
    expect(result.action?.causationId).toBe(
      "99999999-9999-4999-8999-999999999999",
    );
    expect(fixture.proposals).toMatchObject([
      {
        decisionId: "99999999-9999-4999-8999-999999999999",
      },
    ]);
  });

  it("classifies proposal refusals as client errors", () => {
    const missing = classifyHttpError(
      new GrowthBookProposalError(
        "Experiment decision was not found",
        "decision_missing",
      ),
    );
    expect(missing?.status).toBe(404);
    const refused = classifyHttpError(
      new GrowthBookProposalError(
        "Refused experiment decisions cannot propose provider writes",
        "decision_refused",
      ),
    );
    expect(refused).toMatchObject({
      status: 409,
      body: { code: "decision_refused" },
    });
    expect(
      classifyHttpError(new GrowthBookProposalConflictError("reused key")),
    ).toMatchObject({ status: 409, body: { code: "idempotency_conflict" } });
  });
});
