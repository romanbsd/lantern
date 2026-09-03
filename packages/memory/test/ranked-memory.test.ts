import { createLogger } from "@lantern/observability";
import { describe, expect, it, vi } from "vitest";
import { RankedCompanyMemory } from "../src/ranked-memory.js";

const query = {
  companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  applicationId: "11111111-1111-4111-8111-111111111111",
  text: "activation insight",
  limit: 2,
};

describe("RankedCompanyMemory", () => {
  it("hydrates ranked IDs through PostgreSQL policy", async () => {
    const records = [{ id: "authorized" }];
    const authoritative = {
      hydrate: vi.fn(async () => records),
      recall: vi.fn(),
    };
    const derived = { recall: vi.fn(async () => ["authorized", "stale"]) };
    const memory = new RankedCompanyMemory(
      authoritative as never,
      derived as never,
      createLogger({ service: "test", level: "silent" }),
    );
    await expect(memory.recall(query)).resolves.toBe(records);
    expect(authoritative.hydrate).toHaveBeenCalledWith(
      ["authorized", "stale"],
      query,
    );
    expect(authoritative.recall).not.toHaveBeenCalled();
  });

  it("falls back without losing recall when Mnemon is unavailable", async () => {
    const fallback = [{ id: "canonical" }];
    const authoritative = {
      hydrate: vi.fn(),
      recall: vi.fn(async () => fallback),
    };
    const derived = {
      recall: vi.fn(async () => {
        throw new Error("offline");
      }),
    };
    const logger = createLogger({ service: "test", level: "silent" });
    const warn = vi.spyOn(logger, "warn");
    const memory = new RankedCompanyMemory(
      authoritative as never,
      derived as never,
      logger,
    );
    await expect(memory.recall(query)).resolves.toBe(fallback);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "memory.recall.fallback" }),
      expect.any(String),
    );
  });
});
