import { describe, expect, it, vi } from "vitest";
import { MemoryProjectionOperations } from "../src/operations.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function sqlFixture(options: { deadRows?: number[] } = {}) {
  const sql = vi.fn(async (parts: TemplateStringsArray) => {
    const query = parts.join(" ");
    if (query.includes("SELECT company_id FROM applications"))
      return [{ company_id: companyId }];
    if (query.includes("oldest_pending_seconds"))
      return [
        {
          pending: 2,
          dead_letters: 1,
          oldest_pending_seconds: 12,
          average_latency_ms: 45,
          last_rebuild_at: new Date("2026-09-03T08:00:00Z"),
        },
      ];
    if (query.includes("SELECT m.id FROM memory_records"))
      return [{ id: "current" }];
    if (query.includes("UPDATE memory_outbox o"))
      return (options.deadRows ?? [1, 2]).map((id) => ({ id }));
    if (query.includes("WITH queued AS")) return [{ count: 1 }];
    throw new Error(`Unexpected SQL: ${query}`);
  }) as ReturnType<typeof vi.fn> & { json: (value: unknown) => unknown };
  sql.json = (value) => value;
  return sql;
}

describe("MemoryProjectionOperations", () => {
  it("reports lag, latency, exact consistency, index size, and last rebuild", async () => {
    const backend = {
      inspect: vi.fn(async () => ({ ids: ["current"], indexSize: 1 })),
      health: vi.fn(async () => ({ ready: true })),
    };
    const operations = new MemoryProjectionOperations(
      sqlFixture() as never,
      backend as never,
    );
    await expect(operations.status(applicationId)).resolves.toEqual({
      pending: 2,
      deadLetters: 1,
      oldestPendingSeconds: 12,
      averageLatencyMs: 45,
      indexSize: 1,
      lastRebuildAt: "2026-09-03T08:00:00.000Z",
      backendReady: true,
      consistent: true,
      missingIds: [],
      staleIds: [],
    });
  });

  it("reports an unavailable derived index and keeps retry/rebuild authoritative", async () => {
    const backend = {
      inspect: vi.fn(async () => {
        throw new Error("offline");
      }),
      health: vi.fn(async () => ({ ready: false, reason: "offline" })),
    };
    const operations = new MemoryProjectionOperations(
      sqlFixture() as never,
      backend as never,
    );
    await expect(operations.status(applicationId)).resolves.toMatchObject({
      backendReady: false,
      consistent: false,
      missingIds: ["current"],
      indexSize: 0,
    });
    await expect(operations.retry(applicationId)).resolves.toEqual({
      retried: 2,
    });
    await expect(operations.rebuild(applicationId)).resolves.toEqual({
      queued: 1,
      scope: { companyId, applicationId },
    });
  });
});
