import type {
  AgentResult,
  ExternalAction,
  MemoryRecord,
  Provenance,
  Run,
} from "@lantern/company-model";
import { parseCompanyDefinition } from "@lantern/company-model";
import {
  canonicalSha256,
  type PostgresEvidenceStore,
  type PostgresExternalActionStore,
  type PostgresLifecycleStore,
} from "@lantern/db";
import {
  HypothesisSchema,
  ObservationSchema,
  OpportunitySchema,
  type Hypothesis,
  type Observation,
  type Opportunity,
} from "@lantern/contracts";
import {
  assertMemoryRetentionAllowed,
  type CompanyMemory,
} from "@lantern/memory";
import { NonRetryableAgentError } from "./execution-error.js";
import { deterministicUuid } from "./deterministic-id.js";

export type AgentResultProcessingReport = {
  proposedActions: number;
  citedMemories: number;
  retainedMemories: number;
  materializedObservations: number;
  materializedOpportunities: number;
  materializedHypotheses: number;
};

// Deterministic risk floor per capability. Approval gating never trusts the
// model's own riskClass: an LLM can understate risk, so the effective risk is
// the maximum of this policy and the model's claim. Unknown capabilities fail
// closed and require approval.
export type ActionRiskPolicy = (capability: string) => number;

const MIN_RISK_CLASS = 0;
const MAX_RISK_CLASS = 4;

export class AgentResultProcessor {
  constructor(
    private readonly actions: PostgresExternalActionStore,
    private readonly evidence: PostgresEvidenceStore,
    private readonly memory: CompanyMemory,
    private readonly lifecycle: PostgresLifecycleStore,
    private readonly clock: () => Date = () => new Date(),
    private readonly riskPolicy: ActionRiskPolicy = () => 2,
  ) {}

  async recallForRun(run: Run): Promise<readonly MemoryRecord[]> {
    return this.memory.recall({
      companyId: run.companyId,
      applicationId: run.applicationId,
      includeCompanyMemory: false,
      permittedSensitivity: ["public", "internal"],
      limit: 20,
      text: JSON.stringify(run.input).slice(0, 8_000),
    });
  }

  async process(
    run: Run,
    rawResult: AgentResult,
    source: {
      responseId: string;
      model: string;
      recalledMemoryIds?: readonly string[];
    },
  ): Promise<AgentResultProcessingReport> {
    const now = this.clock().toISOString();
    let result: AgentResult;
    try {
      result = parseCompanyDefinition<AgentResult>("AgentResult", rawResult);
    } catch (error) {
      // The provider already billed us for this output; a malformed result
      // will not improve on retry, so fail permanently instead of re-invoking.
      throw new NonRetryableAgentError(
        `Agent returned a result that deterministic policy cannot materialize: ${
          error instanceof Error ? error.message : "unknown schema error"
        }`,
        { cause: error },
      );
    }
    const resultSha256 = canonicalSha256(result);
    const authorizedMemoryIds = new Set(source.recalledMemoryIds ?? []);
    for (const memoryId of result.memoryCitations) {
      if (!authorizedMemoryIds.has(memoryId)) {
        throw new NonRetryableAgentError(
          `Agent cited memory ${memoryId} that was not recalled for this run`,
        );
      }
    }
    const provenance: readonly Provenance[] = [
      {
        kind: "model",
        source: `openai-response:${source.responseId}`,
        observedAt: now,
        contentSha256: resultSha256,
        revision: source.model,
      },
    ];
    const memories = result.memoryCandidates.map((candidate, index) =>
      parseCompanyDefinition<MemoryRecord>("MemoryRecord", {
        id: deterministicUuid(`${run.id}:memory:${String(index)}`),
        type: "memory_record",
        schemaVersion: "1.0.0",
        companyId: run.companyId,
        applicationId: run.applicationId,
        createdAt: now,
        createdBy: { kind: "agent", id: run.role },
        traceId: run.traceId,
        causationId: run.id,
        correlationId: run.correlationId,
        provenance,
        memoryClass: candidate.memoryClass,
        scope: "application",
        scopeId: run.applicationId,
        sensitivity: "internal",
        content: candidate.content,
        confidence: candidate.confidence,
        validFrom: now,
        validUntil: null,
        evidenceIds: candidate.evidenceIds,
        supersedesId: null,
        invalidatedAt: null,
      }),
    );
    const lifecycle = this.resolveLifecycleCandidates(
      run,
      result.lifecycleCandidates,
      now,
    );

    try {
      for (const memory of memories) {
        assertMemoryRetentionAllowed(memory);
        await this.evidence.requireAll(run.applicationId, memory.evidenceIds);
      }
      for (const proposal of result.proposedActions) {
        this.assertValidRiskClass(proposal.riskClass, proposal.capability);
      }
      // Each materializer is independently idempotent by a deterministic
      // run-scoped identity, so an interruption between phases converges on
      // replay without another provider call.
      const lifecycleReport = await this.lifecycle.materializeAgentCandidates({
        applicationId: run.applicationId,
        runId: run.id,
        resultSha256,
        responseId: source.responseId,
        model: source.model,
        memoryCitationIds: result.memoryCitations,
        ...lifecycle,
      });
      for (const memory of memories) await this.memory.retain(memory);
      for (const [index, proposal] of result.proposedActions.entries()) {
        const riskClass = this.effectiveRiskClass(
          proposal.capability,
          proposal.riskClass,
        );
        const actionId = deterministicUuid(`${run.id}:action:${String(index)}`);
        const approvalId =
          riskClass > 0
            ? deterministicUuid(`${run.id}:action-approval:${String(index)}`)
            : null;
        const action = parseCompanyDefinition<ExternalAction>(
          "ExternalAction",
          {
            id: actionId,
            type: "external_action",
            schemaVersion: "1.0.0",
            companyId: run.companyId,
            applicationId: run.applicationId,
            createdAt: now,
            createdBy: { kind: "agent", id: run.role },
            traceId: run.traceId,
            causationId: run.id,
            correlationId: run.correlationId,
            provenance,
            runId: run.id,
            capability: proposal.capability,
            riskClass,
            status: riskClass > 0 ? "pending_approval" : "approved",
            request: proposal.request,
            requestSha256: canonicalSha256(proposal.request),
            idempotencyKey: `${run.id}:action:${String(index)}`,
            approvalId,
            providerReference: null,
          },
        );
        await this.actions.propose(action);
      }
      return {
        proposedActions: result.proposedActions.length,
        citedMemories: result.memoryCitations.length,
        retainedMemories: memories.length,
        materializedObservations: lifecycleReport.observationIds.length,
        materializedOpportunities: lifecycleReport.opportunityIds.length,
        materializedHypotheses: lifecycleReport.hypothesisIds.length,
      };
    } catch (error) {
      if (error instanceof NonRetryableAgentError) throw error;
      throw new NonRetryableAgentError(
        `Agent result failed deterministic policy materialization: ${
          error instanceof Error ? error.message : "unknown policy error"
        }`,
        { cause: error },
      );
    }
  }

  private resolveLifecycleCandidates(
    run: Run,
    candidates: AgentResult["lifecycleCandidates"],
    now: string,
  ): {
    observations: readonly Observation[];
    opportunities: readonly Opportunity[];
    hypotheses: readonly Hypothesis[];
  } {
    const observationIds = candidateIds(
      run.id,
      "observation",
      candidates.observations.map((candidate) => candidate.key),
    );
    const opportunityIds = candidateIds(
      run.id,
      "opportunity",
      candidates.opportunities.map((candidate) => candidate.key),
    );
    const hypothesisIds = candidateIds(
      run.id,
      "hypothesis",
      candidates.hypotheses.map((candidate) => candidate.key),
    );
    const observations = candidates.observations.map((candidate) =>
      ObservationSchema.parse({
        id: requireCandidateId(observationIds, candidate.key, "observation"),
        applicationId: run.applicationId,
        observedAt: now,
        sourceType: candidate.sourceType,
        statement: candidate.statement,
        evidenceIds: candidate.evidenceIds,
        confidence: candidate.confidence,
        ...(candidate.expiresAt ? { expiresAt: candidate.expiresAt } : {}),
      }),
    );
    const opportunities = candidates.opportunities.map((candidate) =>
      OpportunitySchema.parse({
        id: requireCandidateId(opportunityIds, candidate.key, "opportunity"),
        applicationId: run.applicationId,
        observedAt: now,
        observationIds: candidate.observationKeys.map((key) =>
          requireCandidateId(observationIds, key, "observation"),
        ),
        audience: candidate.audience,
        topic: candidate.topic,
        whyNow: candidate.whyNow,
        productConnection: candidate.productConnection,
        suggestedHypothesis: candidate.suggestedHypothesis,
        estimatedHalfLifeDays: candidate.estimatedHalfLifeDays,
        confidence: candidate.confidence,
        risk: candidate.risk,
      }),
    );
    const hypotheses = candidates.hypotheses.map((candidate) =>
      HypothesisSchema.parse({
        id: requireCandidateId(hypothesisIds, candidate.key, "hypothesis"),
        applicationId: run.applicationId,
        opportunityIds: candidate.opportunityKeys.map((key) =>
          requireCandidateId(opportunityIds, key, "opportunity"),
        ),
        statement: candidate.statement,
        falsificationCondition: candidate.falsificationCondition,
        audience: candidate.audience,
        confidence: candidate.confidence,
        createdAt: now,
      }),
    );
    return { observations, opportunities, hypotheses };
  }

  private assertValidRiskClass(riskClass: number, capability: string): void {
    if (
      !Number.isInteger(riskClass) ||
      riskClass < MIN_RISK_CLASS ||
      riskClass > MAX_RISK_CLASS
    ) {
      throw new NonRetryableAgentError(
        `Agent proposed invalid risk class ${String(riskClass)} for capability ${capability}`,
      );
    }
  }

  private effectiveRiskClass(
    capability: string,
    modelRiskClass: number,
  ): number {
    return Math.max(this.riskPolicy(capability), modelRiskClass);
  }
}

function candidateIds(
  runId: string,
  kind: "observation" | "opportunity" | "hypothesis",
  keys: readonly string[],
): ReadonlyMap<string, string> {
  const ids = new Map<string, string>();
  for (const key of keys) {
    if (ids.has(key)) {
      throw new NonRetryableAgentError(
        `Agent returned duplicate ${kind} candidate key: ${key}`,
      );
    }
    ids.set(key, deterministicUuid(`${runId}:${kind}:${key}`));
  }
  return ids;
}

function requireCandidateId(
  ids: ReadonlyMap<string, string>,
  key: string,
  kind: string,
): string {
  const id = ids.get(key);
  if (!id) {
    throw new NonRetryableAgentError(
      `Agent referenced unknown ${kind} candidate key: ${key}`,
    );
  }
  return id;
}
