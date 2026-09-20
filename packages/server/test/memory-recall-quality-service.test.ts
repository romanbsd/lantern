import { describe, expect, it } from "vitest";
import type {
  MemoryRecallEventInput,
  MemoryRecallQualityStore,
} from "@lantern/db";
import { MemoryRecallQualityService } from "../src/memory-recall-quality-service.js";

describe("MemoryRecallQualityService", () => {
  it("replaces raw recall input with a deterministic digest at the store seam", async () => {
    let recorded: MemoryRecallEventInput | undefined;
    const store: MemoryRecallQualityStore = {
      record: async (input) => {
        recorded = input;
        return { id: input.id } as never;
      },
      assess: async () => {
        throw new Error("not used");
      },
      summary: async () => {
        throw new Error("not used");
      },
    };
    const service = new MemoryRecallQualityService(store);

    await service.record({
      companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      applicationId: "11111111-1111-4111-8111-111111111111",
      runId: "22222222-2222-4222-8222-222222222222",
      requestId: "33333333-3333-4333-8333-333333333333",
      query: { text: "sensitive search terms", intent: "WHY" },
      intent: "WHY",
      diagnostics: {
        backend: "mnemon",
        candidateIds: ["44444444-4444-4444-8444-444444444444"],
        returnedIds: [],
      },
      returnedMemoryIds: [],
      observedAt: "2026-09-20T12:00:00.000Z",
    });

    expect(recorded?.querySha256).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(recorded)).not.toContain("sensitive search terms");
  });
});
