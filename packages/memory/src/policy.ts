import type { MemoryRecord } from "@lantern/company-model";

const sensitivityOrder: Record<MemoryRecord["sensitivity"], number> = {
  public: 0,
  internal: 1,
  confidential: 2,
  restricted: 3,
};

export type MemoryRetentionPolicy = {
  maximumSensitivity: MemoryRecord["sensitivity"];
  forbiddenContentPatterns: readonly RegExp[];
  requireEvidenceFor: readonly MemoryRecord["memoryClass"][];
};

export const DefaultMemoryRetentionPolicy: MemoryRetentionPolicy = {
  maximumSensitivity: "confidential",
  forbiddenContentPatterns: [
    /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
    /\b(?:user|device|advertising)[_-]?id\s*[:=]/i,
    /\bjournal entry\b/i,
    /\b\d+(?:\.\d+)?\s*(?:mg|mcg|grams?|g)\b/i,
  ],
  requireEvidenceFor: ["semantic", "decision"],
};

export class MemoryPolicyError extends Error {
  override readonly name = "MemoryPolicyError";
}

export function assertMemoryRetentionAllowed(
  record: MemoryRecord,
  policy: MemoryRetentionPolicy = DefaultMemoryRetentionPolicy,
): void {
  if (
    sensitivityOrder[record.sensitivity] >
    sensitivityOrder[policy.maximumSensitivity]
  ) {
    throw new MemoryPolicyError(
      `Memory sensitivity ${record.sensitivity} exceeds retention policy`,
    );
  }
  if (record.scope === "company" && record.applicationId !== null) {
    throw new MemoryPolicyError(
      "Company memory cannot retain an application identifier",
    );
  }
  if (record.scope !== "company" && record.applicationId === null) {
    throw new MemoryPolicyError(
      `${record.scope} memory requires an application identifier`,
    );
  }
  if (
    policy.requireEvidenceFor.includes(record.memoryClass) &&
    record.evidenceIds.length === 0
  ) {
    throw new MemoryPolicyError(
      `${record.memoryClass} memory requires supporting evidence`,
    );
  }
  for (const pattern of policy.forbiddenContentPatterns) {
    pattern.lastIndex = 0;
    if (pattern.test(record.content)) {
      throw new MemoryPolicyError(
        `Memory content is prohibited by retention policy: ${pattern.source}`,
      );
    }
  }
}
