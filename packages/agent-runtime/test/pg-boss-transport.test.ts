import { createLogger } from "@lantern/observability";
import type { Db } from "pg-boss";
import { describe, expect, it, vi } from "vitest";
import {
  AgentRunQueue,
  PgBossAgentTransport,
} from "../src/pg-boss-transport.js";

describe("PgBossAgentTransport recovery", () => {
  it("only applies an explicit queue lease override, leaving production defaults to pg-boss", async () => {
    const boss = { on: vi.fn(), start: vi.fn(), createQueue: vi.fn() };
    const logger = createLogger({ service: "test", level: "silent" });
    await new PgBossAgentTransport(boss as never, logger).start();
    expect(boss.createQueue.mock.calls[1]?.[1]).not.toHaveProperty(
      "expireInSeconds",
    );
    boss.createQueue.mockClear();
    await new PgBossAgentTransport(boss as never, logger, 10).start();
    expect(boss.createQueue.mock.calls[1]?.[1]).toHaveProperty(
      "expireInSeconds",
      10,
    );
  });
  it("replays a failed job through the caller's transaction", async () => {
    const boss = {
      on: vi.fn(),
      retry: vi.fn(async () => ({ affected: 1 })),
    };
    const unsafe = vi.fn(async () => [{ id: "row-1" }]);
    const transport = new PgBossAgentTransport(
      boss as never,
      createLogger({ service: "test", level: "silent" }),
    );

    await expect(
      transport.replayDeadLetter({ unsafe } as never, "run-1"),
    ).resolves.toBe(true);
    expect(boss.retry).toHaveBeenCalledWith(
      AgentRunQueue,
      "run-1",
      expect.objectContaining({ db: expect.any(Object) }),
    );
    const call = boss.retry.mock.calls[0];
    if (!call) throw new Error("Expected pg-boss retry call");
    const db = call[2].db as Db;
    await expect(db.executeSql("SELECT $1", [42])).resolves.toEqual({
      rows: [{ id: "row-1" }],
    });
    expect(unsafe).toHaveBeenCalledWith("SELECT $1", [42]);
  });

  it("does not claim a replay when pg-boss changed no failed job", async () => {
    const boss = {
      on: vi.fn(),
      retry: vi.fn(async () => ({ affected: 0 })),
    };
    const transport = new PgBossAgentTransport(
      boss as never,
      createLogger({ service: "test", level: "silent" }),
    );

    await expect(
      transport.replayDeadLetter({ unsafe: vi.fn() } as never, "run-1"),
    ).resolves.toBe(false);
  });
});
