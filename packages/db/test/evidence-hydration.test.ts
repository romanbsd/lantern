import type { Sql } from "postgres";
import { describe, expect, it, vi } from "vitest";
import {
  MODEL_EVIDENCE_BATCH_LIMIT,
  PostgresEvidenceStore,
} from "../src/evidence-store.js";

describe("canonical evidence hydration bound", () => {
  it("keeps the existing 200-ID boundary, deduplicating before it truncates", async () => {
    const query = vi.fn<(...args: unknown[]) => Promise<never[]>>(
      async () => [],
    );
    const store = new PostgresEvidenceStore(query as unknown as Sql);
    const ids = Array.from(
      { length: 201 },
      (_, index) =>
        `${index.toString(16).padStart(8, "0")}-1111-4111-8111-111111111111`,
    );
    const applicationId = "11111111-1111-4111-8111-111111111111";
    await expect(
      store.getManyForModel(applicationId, [ids[0]!, ...ids]),
    ).resolves.toEqual([]);
    expect(MODEL_EVIDENCE_BATCH_LIMIT).toBe(200);
    expect(query).toHaveBeenCalledOnce();
    expect(query.mock.calls[0]?.slice(1)).toEqual([
      applicationId,
      ids.slice(0, 200),
      ids.slice(0, 200),
    ]);
  });
  it("does not issue a database query for an empty selection", async () => {
    const query = vi.fn(async () => []);
    await expect(
      new PostgresEvidenceStore(query as unknown as Sql).getManyForModel(
        "11111111-1111-4111-8111-111111111111",
        [],
      ),
    ).resolves.toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });
});
