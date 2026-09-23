import { parseCompanyDefinition, type Evidence } from "@lantern/company-model";
import {
  ApplicationIdSchema,
  type OperatorApplication,
  LifecycleAudienceDryRunRequestSchema,
  LifecycleAudienceDryRunEvidenceContentSchema,
  type LifecycleAudienceDryRunRequest,
  type LifecycleAudienceDryRunResult,
  type LifecycleDryRunIssue,
  lifecycleEngagementCapability,
  DeliveryGateEvaluationRequestSchema,
  DeliveryGateEvidenceContentSchema,
  EvidenceIdSchema,
  type DeliveryGateBaseline,
  type DeliveryGateEvaluationRequest,
  type DeliveryGateEvaluationResult,
  LifecycleMeasurementPlanRecordRequestSchema,
  LifecycleMeasurementPlanRecordResultSchema,
  LifecycleMeasurementPortfolioSchema,
  type LifecycleMeasurementPlanRecordRequest,
  type LifecycleMeasurementPlanRecordResult,
  type LifecycleMeasurementPortfolio,
  type LifecycleMeasurementResult,
  type LifecycleMeasurementResultIngestRequest,
} from "@lantern/contracts";
import {
  IntegrationConnectionNotFoundError,
  type ApplicationStore,
  type IntegrationConnectionStore,
  canonicalSha256,
  deriveIdempotentEvidenceId,
  EvidenceIdempotencyConflictError,
  type PostgresEvidenceStore,
  type LifecycleMeasurementStore,
  ingestLifecycleMeasurementResult,
} from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { randomUUID } from "node:crypto";
import {
  buildDeliveryGateEvidenceContent,
  buildLifecycleAudienceDryRunEvidenceContent,
  DELIVERY_GATE_EVIDENCE_SOURCE,
  evaluateDeliveryGate,
  evaluateLifecycleDryRun,
  finalizeLifecycleDryRunDecision,
} from "@lantern/core";
import {
  LIFECYCLE_MEASUREMENT_PLAN_REQUEST_NAMESPACE,
  missingApplication,
} from "./operator-command-helpers.js";

export class LifecycleOpsCommandService {
  constructor(
    private readonly applications: ApplicationStore,
    private readonly audit: AuditRecorder,
    private readonly integrationConnections?: IntegrationConnectionStore,
    private readonly lifecycleEngagementEvidence?: Pick<
      PostgresEvidenceStore,
      "record" | "get"
    >,
    private readonly deliveryGateEvidence?: Pick<
      PostgresEvidenceStore,
      "record" | "get"
    >,
    private readonly lifecycleMeasurement?: LifecycleMeasurementStore,
  ) {}
  private integrationStore(): IntegrationConnectionStore {
    if (!this.integrationConnections)
      throw new Error("Integration connections are unavailable");
    return this.integrationConnections;
  }
  private lifecycleMeasurementStore(): LifecycleMeasurementStore {
    if (!this.lifecycleMeasurement)
      throw new Error("Lifecycle measurement is unavailable");
    return this.lifecycleMeasurement;
  }

  private async requireApplication(
    applicationId: string,
  ): Promise<OperatorApplication> {
    const application = (await this.applications.list()).find(
      (candidate) => candidate.id === applicationId,
    );
    if (!application) throw missingApplication(applicationId);
    return application;
  }
  async evaluateLifecycleAudienceDryRun(
    rawApplicationId: string,
    rawRequest: LifecycleAudienceDryRunRequest,
    actorId: string,
  ): Promise<LifecycleAudienceDryRunResult> {
    if (!this.lifecycleEngagementEvidence) {
      throw new Error("Lifecycle engagement evidence store is not configured");
    }
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    await this.requireApplication(applicationId);
    const request = LifecycleAudienceDryRunRequestSchema.parse(rawRequest);
    const companyId = await this.applications.companyId(applicationId);
    if (!companyId) throw missingApplication(applicationId);

    const connection = await this.integrationStore().get(
      applicationId,
      request.journey.connectionId,
    );
    if (!connection) {
      throw new IntegrationConnectionNotFoundError(
        `Integration connection ${request.journey.connectionId} was not found for application ${applicationId}`,
      );
    }

    const evidenceId = deriveIdempotentEvidenceId(
      applicationId,
      "lifecycle:audience_dry_run",
      request.idempotencyKey,
    );
    const existing = await this.lifecycleEngagementEvidence.get(
      applicationId,
      evidenceId,
    );
    if (existing) {
      const existingContent =
        LifecycleAudienceDryRunEvidenceContentSchema.parse(existing.content);
      const requestDigest = canonicalSha256({
        journey: request.journey,
        dryRun: request.dryRun,
      });
      const existingDigest = canonicalSha256({
        journey: existingContent.journey,
        dryRun: existingContent.dryRun,
      });
      if (requestDigest !== existingDigest) {
        throw new EvidenceIdempotencyConflictError(
          `Lifecycle audience dry run ${evidenceId} already exists with different content`,
        );
      }
      return { evidenceId: existing.id, decision: existingContent.decision };
    }

    const evaluatedAt = new Date().toISOString();
    const baseDecision = evaluateLifecycleDryRun(
      request.journey,
      request.dryRun,
      evaluatedAt,
    );
    const issues: LifecycleDryRunIssue[] = [...baseDecision.issues];
    if (!connection.enabled) {
      issues.push({
        code: "connection.disabled",
        path: "journey.connectionId",
        message: "Integration connection is disabled",
      });
    }
    if (!connection.capabilities.includes(lifecycleEngagementCapability)) {
      issues.push({
        code: "connection.capability_missing",
        path: "journey.connectionId",
        message:
          "Integration connection lacks the lifecycle engagement capability",
      });
    }
    if (connection.health.status !== "healthy") {
      issues.push({
        code: "connection.not_healthy",
        path: "journey.connectionId",
        message: `Integration connection health is ${connection.health.status}; healthy is required`,
      });
    }
    const decision = finalizeLifecycleDryRunDecision(request.dryRun, issues);

    const connectionUsable =
      connection.enabled &&
      connection.capabilities.includes(lifecycleEngagementCapability) &&
      connection.health.status === "healthy";
    if (!connectionUsable) {
      await this.audit({
        eventType: "lifecycle.audience_dry_run.blocked",
        message: "Lifecycle audience dry run blocked by connection state",
        companyId,
        applicationId,
        actor: { kind: "human", id: actorId },
        metadata: {
          journeyKey: request.journey.journeyKey,
          revision: request.journey.revision,
          connectionId: request.journey.connectionId,
          idempotencyKey: request.idempotencyKey,
          selected: decision.selected,
          excluded: decision.excluded,
          ready: decision.ready,
        },
      });
    }

    const content = buildLifecycleAudienceDryRunEvidenceContent({
      journey: request.journey,
      dryRun: request.dryRun,
      decision,
    });
    const contentSha256 = canonicalSha256(content);
    const now = new Date().toISOString();
    const evidence = parseCompanyDefinition<Evidence>("Evidence", {
      id: evidenceId,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: now,
      createdBy: { kind: "human", id: actorId },
      traceId: request.traceId ?? randomUUID(),
      causationId: request.causationId ?? null,
      correlationId: request.correlationId ?? null,
      provenance: [
        {
          kind: "upstream",
          source: `integration:${connection.provider}:${connection.id}`,
          observedAt: request.dryRun.observedAt,
          contentSha256: request.dryRun.sourceSha256,
          revision: String(request.journey.revision),
        },
      ],
      source: "lifecycle:audience_dry_run",
      observedAt: request.dryRun.observedAt,
      content,
      contentSha256,
      confidence: 1,
      sensitivity: "internal",
      artifactId: null,
      expiresAt: null,
    });

    const stored = await this.lifecycleEngagementEvidence.record(evidence);

    await this.audit({
      eventType: connectionUsable
        ? "lifecycle.audience_dry_run.recorded"
        : "lifecycle.audience_dry_run.blocked_recorded",
      message: connectionUsable
        ? "Lifecycle audience dry run recorded"
        : "Blocked lifecycle audience dry run recorded",
      companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        journeyKey: request.journey.journeyKey,
        revision: request.journey.revision,
        connectionId: request.journey.connectionId,
        evidenceId: stored.id,
        idempotencyKey: request.idempotencyKey,
        selected: decision.selected,
        excluded: decision.excluded,
        ready: decision.ready,
      },
    });

    return { evidenceId: stored.id, decision };
  }
  async recordLifecycleMeasurementPlan(
    rawApplicationId: string,
    rawRequest: LifecycleMeasurementPlanRecordRequest,
    actorId: string,
  ): Promise<LifecycleMeasurementPlanRecordResult> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    await this.requireApplication(applicationId);
    const request =
      LifecycleMeasurementPlanRecordRequestSchema.parse(rawRequest);
    const companyId = await this.applications.companyId(applicationId);
    if (!companyId) throw missingApplication(applicationId);

    const store = this.lifecycleMeasurementStore();
    const outcome = await store.recordPlanRevision({
      applicationId,
      plan: request.plan,
      // The plan key, revision, and request are the identity of the recording;
      // a retry with the same key and content replays instead of conflicting.
      requestId: deriveIdempotentEvidenceId(
        applicationId,
        LIFECYCLE_MEASUREMENT_PLAN_REQUEST_NAMESPACE,
        request.idempotencyKey,
      ),
      createdBy: actorId,
    });

    await this.audit({
      eventType: outcome.replayed
        ? "lifecycle.measurement_plan.replayed"
        : "lifecycle.measurement_plan.recorded",
      message: "Lifecycle measurement plan revision committed",
      companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        planRevisionId: outcome.revision.id,
        planKey: outcome.revision.planKey,
        revision: outcome.revision.revision,
        connectionId: outcome.revision.connectionId,
        journeyKey: outcome.revision.journeyKey,
        journeyRevision: outcome.revision.journeyRevision,
        eligiblePopulationSha256: outcome.revision.eligiblePopulationSha256,
        planSha256: outcome.revision.planSha256,
        replayed: outcome.replayed,
        // The key is caller-authored text, and an audit row is a log line: a
        // digest identifies the recording for support without putting a
        // possibly recipient-shaped string into durable operational records.
        idempotencyKeySha256: canonicalSha256(request.idempotencyKey),
      },
    });

    return LifecycleMeasurementPlanRecordResultSchema.parse({
      plan: {
        planKey: outcome.revision.planKey,
        revision: outcome.revision.revision,
        connectionId: outcome.revision.connectionId,
        journeyKey: outcome.revision.journeyKey,
        journeyRevision: outcome.revision.journeyRevision,
        eligiblePopulationSha256: outcome.revision.eligiblePopulationSha256,
        createdAt: outcome.revision.createdAt,
      },
      replayed: outcome.replayed,
    });
  }
  async ingestLifecycleMeasurementResult(
    rawApplicationId: string,
    rawRequest: LifecycleMeasurementResultIngestRequest,
    actorId: string,
  ): Promise<LifecycleMeasurementResult> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    await this.requireApplication(applicationId);
    const companyId = await this.applications.companyId(applicationId);
    if (!companyId) throw missingApplication(applicationId);

    const outcome = await ingestLifecycleMeasurementResult(
      { measurements: this.lifecycleMeasurementStore() },
      {
        applicationId,
        request: rawRequest,
        actor: { kind: "human", id: actorId },
      },
    );

    const admitted = outcome.admitted;
    if (admitted) {
      await this.audit({
        eventType:
          admitted.decision.decision === "inconclusive"
            ? "lifecycle.measurement_result.inconclusive"
            : "lifecycle.measurement_result_recorded",
        message: "Lifecycle holdout measurement result admitted",
        companyId,
        applicationId,
        actor: { kind: "human", id: actorId },
        metadata: {
          evidenceId: admitted.evidenceId,
          planRevisionId: admitted.planId,
          planKey: admitted.planKey,
          planRevision: admitted.planRevision,
          journeyKey: admitted.journeyKey,
          journeyRevision: admitted.journeyRevision,
          connectionId: admitted.connectionId,
          provider: admitted.provider,
          providerSnapshotId: admitted.providerSnapshotId,
          status: admitted.status,
          decision: admitted.decision.decision,
          admissible: admitted.decision.admissible,
          issueCodes: admitted.decision.issues.map((entry) => entry.code),
          treatmentExposed: admitted.decision.treatmentExposed,
          holdoutExposed: admitted.decision.holdoutExposed,
        },
      });
    }

    return outcome.result;
  }
  async listLifecycleMeasurements(
    rawApplicationId: string,
  ): Promise<LifecycleMeasurementPortfolio> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    await this.requireApplication(applicationId);
    const store = this.lifecycleMeasurementStore();
    const [plans, snapshots] = await Promise.all([
      store.listPlanRevisions(applicationId),
      store.listSnapshots(applicationId),
    ]);
    return LifecycleMeasurementPortfolioSchema.parse({
      plans: plans.map((plan) => ({
        planKey: plan.planKey,
        revision: plan.revision,
        connectionId: plan.connectionId,
        journeyKey: plan.journeyKey,
        journeyRevision: plan.journeyRevision,
        eligiblePopulationSha256: plan.eligiblePopulationSha256,
        createdAt: plan.createdAt,
      })),
      results: snapshots.map((snapshot) => ({
        evidenceId: snapshot.evidenceId,
        planKey: snapshot.planKey,
        planRevision: snapshot.planRevision,
        journeyKey: snapshot.journeyKey,
        journeyRevision: snapshot.journeyRevision,
        provider: snapshot.provider,
        providerSnapshotId: snapshot.providerSnapshotId,
        observedAt: snapshot.observedAt,
        status: snapshot.status,
        decision: snapshot.decision,
        createdAt: snapshot.createdAt,
      })),
    });
  }
  async evaluateDeliveryGateReport(
    rawApplicationId: string,
    rawRequest: DeliveryGateEvaluationRequest,
    actorId: string,
  ): Promise<DeliveryGateEvaluationResult> {
    if (!this.deliveryGateEvidence) {
      throw new Error("Delivery gate evidence store is not configured");
    }
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    await this.requireApplication(applicationId);
    const { report, policy } =
      DeliveryGateEvaluationRequestSchema.parse(rawRequest);
    const companyId = await this.applications.companyId(applicationId);
    if (!companyId) throw missingApplication(applicationId);

    const evidenceId = deriveIdempotentEvidenceId(
      applicationId,
      DELIVERY_GATE_EVIDENCE_SOURCE,
      report.requestId,
    );
    const existing = await this.deliveryGateEvidence.get(
      applicationId,
      evidenceId,
    );
    if (existing) {
      const existingContent = DeliveryGateEvidenceContentSchema.parse(
        existing.content,
      );
      if (
        canonicalSha256(report) !== existingContent.decision.reportDigest ||
        canonicalSha256(policy) !== existingContent.decision.policyDigest
      ) {
        throw new EvidenceIdempotencyConflictError(
          `Delivery gate evaluation ${evidenceId} already exists with different content`,
        );
      }
      return {
        evidenceId: EvidenceIdSchema.parse(existing.id),
        decision: existingContent.decision,
      };
    }

    const baseline = await this.hydrateDeliveryGateBaseline(
      applicationId,
      policy.baselineEvidenceId,
    );

    const evaluatedAt = new Date().toISOString();
    const decision = evaluateDeliveryGate(
      report,
      policy,
      baseline,
      evaluatedAt,
    );

    const content = buildDeliveryGateEvidenceContent({
      applicationId,
      requestId: report.requestId,
      report,
      policy,
      baseline,
      decision,
    });
    const contentSha256 = canonicalSha256(content);
    const now = new Date().toISOString();
    const evidence = parseCompanyDefinition<Evidence>("Evidence", {
      id: evidenceId,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: now,
      createdBy: { kind: "human", id: actorId },
      traceId: randomUUID(),
      causationId: null,
      correlationId: null,
      provenance: [
        {
          kind: "human",
          source: "operator-api",
          observedAt: now,
          contentSha256,
          revision: String(policy.revision),
        },
      ],
      source: DELIVERY_GATE_EVIDENCE_SOURCE,
      observedAt: now,
      content,
      contentSha256,
      confidence: 1,
      sensitivity: "internal",
      artifactId: null,
      expiresAt: null,
    });

    let stored: Evidence;
    try {
      stored = await this.deliveryGateEvidence.record(evidence);
    } catch (error) {
      if (!(error instanceof EvidenceIdempotencyConflictError)) throw error;
      // A concurrent identical request may have stored non-deterministic
      // fields (evaluatedAt) differently, so the store's content-digest
      // idempotency guard would not match even though the decision is
      // equivalent. Re-read and compare on the deterministic report/policy
      // digests before surfacing the conflict.
      const raced = await this.deliveryGateEvidence.get(
        applicationId,
        evidenceId,
      );
      const racedContent = raced
        ? DeliveryGateEvidenceContentSchema.safeParse(raced.content)
        : null;
      if (
        raced &&
        racedContent?.success &&
        racedContent.data.decision.reportDigest === decision.reportDigest &&
        racedContent.data.decision.policyDigest === decision.policyDigest
      ) {
        return {
          evidenceId: EvidenceIdSchema.parse(raced.id),
          decision: racedContent.data.decision,
        };
      }
      throw error;
    }

    await this.audit({
      eventType: "engineering.delivery_gate.recorded",
      message: "Delivery gate evaluation recorded",
      companyId,
      applicationId,
      actor: { kind: "human", id: actorId },
      metadata: {
        requestId: report.requestId,
        commitSha: report.commitSha,
        policyKey: policy.policyKey,
        policyRevision: policy.revision,
        evidenceId: stored.id,
        status: decision.status,
      },
    });

    return { evidenceId: EvidenceIdSchema.parse(stored.id), decision };
  }
  async getDeliveryGateEvaluation(
    rawApplicationId: string,
    rawEvidenceId: string,
  ): Promise<DeliveryGateEvaluationResult | null> {
    if (!this.deliveryGateEvidence) {
      throw new Error("Delivery gate evidence store is not configured");
    }
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    await this.requireApplication(applicationId);
    const evidenceId = EvidenceIdSchema.parse(rawEvidenceId);
    const evidence = await this.deliveryGateEvidence.get(
      applicationId,
      evidenceId,
    );
    if (evidence?.source !== DELIVERY_GATE_EVIDENCE_SOURCE) {
      return null;
    }
    const content = DeliveryGateEvidenceContentSchema.safeParse(
      evidence.content,
    );
    if (!content.success) return null;
    return {
      evidenceId: EvidenceIdSchema.parse(evidence.id),
      decision: content.data.decision,
    };
  }
  private async hydrateDeliveryGateBaseline(
    applicationId: string,
    baselineEvidenceId: string | null,
  ): Promise<DeliveryGateBaseline | null> {
    if (baselineEvidenceId === null) return null;
    if (!this.deliveryGateEvidence) return null;
    const baselineEvidence = await this.deliveryGateEvidence.get(
      applicationId,
      baselineEvidenceId,
    );
    if (baselineEvidence?.source !== DELIVERY_GATE_EVIDENCE_SOURCE) {
      return null;
    }
    const parsed = DeliveryGateEvidenceContentSchema.safeParse(
      baselineEvidence.content,
    );
    if (!parsed.success) return null;
    return {
      evidenceId: EvidenceIdSchema.parse(baselineEvidence.id),
      contentSha256: baselineEvidence.contentSha256,
      findingFingerprints: parsed.data.findingFingerprints,
    };
  }
}
