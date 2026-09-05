import type { AgentResult, Run } from "@lantern/company-model";
import type { AgentRunCoordinator } from "./coordinator.js";
import { schemaHash } from "./coordinator.js";
import {
  marketingRolePackRegistry,
  type MarketingRolePackRegistry,
} from "./marketing-role-packs.js";

type DelegationCandidate = AgentResult["delegationCandidates"][number];

export interface DelegationEvidencePort {
  requireAll(
    applicationId: string,
    evidenceIds: readonly string[],
  ): Promise<void>;
}

export class RoleDelegationPolicyError extends Error {
  override readonly name = "RoleDelegationPolicyError";
}

export class RoleDelegationService {
  constructor(
    private readonly coordinator: Pick<AgentRunCoordinator, "create">,
    private readonly evidence: DelegationEvidencePort,
    private readonly roles: MarketingRolePackRegistry = marketingRolePackRegistry,
  ) {}

  async createChildren(
    parent: Run,
    candidates: readonly DelegationCandidate[],
  ): Promise<Run[]> {
    const parentPack = this.roles.requireCapability(parent.capability);
    if (parent.roleRevision !== parentPack.revision) {
      throw new RoleDelegationPolicyError(
        `Run ${parent.id} does not carry the current ${parentPack.id} role revision`,
      );
    }
    const parentDepth = delegationDepth(parent.input);
    if (parentDepth >= parentPack.maxDelegationDepth && candidates.length > 0) {
      throw new RoleDelegationPolicyError(
        `Run ${parent.id} reached delegation depth ${String(parentDepth)}`,
      );
    }
    const keys = new Set<string>();
    const prepared: Array<{
      candidate: DelegationCandidate;
      childPack: ReturnType<MarketingRolePackRegistry["assertDelegation"]>;
      input: Record<string, unknown>;
    }> = [];
    for (const candidate of candidates) {
      if (keys.has(candidate.key)) {
        throw new RoleDelegationPolicyError(
          `Duplicate delegation key: ${candidate.key}`,
        );
      }
      keys.add(candidate.key);
      const childPack = this.roles.assertDelegation(
        parentPack.id,
        candidate.roleId,
        candidate.capability,
      );
      await this.evidence.requireAll(
        parent.applicationId,
        candidate.evidenceIds,
      );
      const input = {
        objective: candidate.objective,
        evidenceIds: candidate.evidenceIds,
        delegatedByRunId: parent.id,
        delegationKey: candidate.key,
        delegationDepth: parentDepth + 1,
        rolePackRevision: childPack.revision,
      };
      prepared.push({ candidate, childPack, input });
    }

    const children: Run[] = [];
    for (const { candidate, childPack, input } of prepared) {
      children.push(
        await this.coordinator.create({
          companyId: parent.companyId,
          applicationId: parent.applicationId,
          role: childPack.id,
          roleRevision: childPack.revision,
          capability: candidate.capability,
          input,
          requestedBy: { kind: "agent", id: parentPack.id },
          recipient: `eve:${childPack.id}`,
          idempotencyKey: `delegate:${parent.id}:${candidate.key}`,
          schemaRef: childPack.inputSchemaRef,
          schemaHash: schemaHash({ schemaRef: childPack.inputSchemaRef }),
          parentRunId: parent.id,
          traceId: parent.traceId,
          causationId: parent.id,
          correlationId: parent.correlationId ?? parent.id,
          deadline: null,
        }),
      );
    }
    return children;
  }
}

function delegationDepth(input: unknown): number {
  if (!input || typeof input !== "object" || !("delegationDepth" in input))
    return 0;
  const value = (input as { delegationDepth?: unknown }).delegationDepth;
  if (!Number.isInteger(value) || (value as number) < 0) {
    throw new RoleDelegationPolicyError(
      "delegationDepth must be a non-negative integer",
    );
  }
  return value as number;
}
