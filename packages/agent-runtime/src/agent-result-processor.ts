import { createHash } from "node:crypto";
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
} from "@lantern/db";
import {
  assertMemoryRetentionAllowed,
  type CompanyMemory,
} from "@lantern/memory";
import { NonRetryableAgentError } from "./execution-error.js";

export type AgentResultProcessingReport = {
  proposedActions: number;
  retainedMemories: number;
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
    private readonly clock: () => Date = () => new Date(),
    private readonly riskPolicy: ActionRiskPolicy = () => 2,
  ) {}

  async recallForRun(run: Run): Promise<readonly MemoryRecord[]> {
    return this.memory.recall({
      companyId: run.companyId,
      applicationId: run.applicationId,
      includeCompanyMemory: false,
      permittedSensitivity: ["public", "internal", "confidential"],
      limit: 20,
    });
  }

  async process(
    run: Run,
    rawResult: AgentResult,
    source: { responseId: string; model: string },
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

    try {
      for (const memory of memories) {
        assertMemoryRetentionAllowed(memory);
        await this.evidence.requireAll(run.applicationId, memory.evidenceIds);
      }
      for (const proposal of result.proposedActions) {
        this.assertValidRiskClass(proposal.riskClass, proposal.capability);
      }
      // Retain memory before proposing actions: a retention failure must not
      // leave orphaned action proposals behind. Both phases are idempotent by
      // run-scoped key, so an interrupted second phase converges on replay.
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
    } catch (error) {
      if (error instanceof NonRetryableAgentError) throw error;
      throw new NonRetryableAgentError(
        `Agent result failed deterministic policy materialization: ${
          error instanceof Error ? error.message : "unknown policy error"
        }`,
        { cause: error },
      );
    }

    return {
      proposedActions: result.proposedActions.length,
      retainedMemories: memories.length,
    };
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

function deterministicUuid(seed: string): string {
  const bytes = createHash("sha256")
    .update(seed, "utf8")
    .digest()
    .subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
