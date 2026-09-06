import { describe, expect, it } from "vitest";
import { boundedRecalledMemory } from "../src/bounded-recall.js";
import type { RecalledMemory } from "../src/types.js";

function memoryRecord(overrides: Partial<RecalledMemory> = {}): RecalledMemory {
  return {
    id: "66666666-6666-4666-8666-666666666666",
    type: "memory_record",
    schemaVersion: "1.0.0",
    companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    applicationId: "11111111-1111-4111-8111-111111111111",
    createdAt: "2026-09-06T12:00:00.000Z",
    createdBy: { kind: "agent", id: "researcher" },
    traceId: "22222222-2222-4222-8222-222222222222",
    causationId: "22222222-2222-4222-8222-222222222222",
    correlationId: "22222222-2222-4222-8222-222222222222",
    provenance: [],
    memoryClass: "semantic",
    scope: "application",
    scopeId: "11111111-1111-4111-8111-111111111111",
    sensitivity: "internal",
    content: "activation insight",
    confidence: 0.8,
    validFrom: "2026-09-06T12:00:00.000Z",
    validUntil: null,
    evidenceIds: [],
    supersedesId: null,
    invalidatedAt: null,
    ...overrides,
  };
}

describe("boundedRecalledMemory", () => {
  it("projects recall signals only for records Mnemon ranked", () => {
    const bounded = boundedRecalledMemory([
      memoryRecord({
        recall: {
          score: 0.91,
          intent: "WHY",
          matchedVia: "hybrid",
          signals: { keyword: 0.2, entity: 0.1, similarity: 0.8, graph: 0.4 },
        },
      }),
      memoryRecord(),
    ]);
    expect(bounded[0]).toMatchObject({
      id: "66666666-6666-4666-8666-666666666666",
      recall: { score: 0.91, intent: "WHY", matchedVia: "hybrid" },
    });
    expect(bounded[1]).not.toHaveProperty("recall");
  });

  it("truncates and drops records that exceed the context budget", () => {
    const bounded = boundedRecalledMemory([
      memoryRecord({ content: "x".repeat(100) }),
      memoryRecord({ content: "y".repeat(11_950) }),
      memoryRecord({ content: "z".repeat(500) }),
    ]);
    expect(bounded).toHaveLength(2);
    expect(bounded[0]?.content).toBe("x".repeat(100));
    expect(bounded[1]?.content).toBe("y".repeat(11_900));
  });
});
