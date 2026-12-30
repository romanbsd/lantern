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
      findJobs: vi
        .fn<
          (
            queue: string,
            options: { db: Db },
          ) => Promise<{ state: string; data: { runId: string } }[]>
        >()
        .mockResolvedValue([{ state: "failed", data: { runId: "run-1" } }]),
      retry: vi
        .fn<
          (
            queue: string,
            jobId: string,
            options: { db: Db },
          ) => Promise<{ affected: number }>
        >()
        .mockResolvedValue({
          affected: 1,
        }),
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
    const db = call[2].db;
    await expect(db.executeSql("SELECT $1", [42])).resolves.toEqual({
      rows: [{ id: "row-1" }],
    });
    expect(unsafe).toHaveBeenCalledWith("SELECT $1", [42]);
  });

  it("does not claim a replay when pg-boss changed no failed job", async () => {
    const boss = {
      on: vi.fn(),
      findJobs: vi
        .fn<
          (
            queue: string,
            options: { db: Db },
          ) => Promise<{ state: string; data: { runId: string } }[]>
        >()
        .mockResolvedValue([{ state: "failed", data: { runId: "run-1" } }]),
      retry: vi
        .fn<
          (
            queue: string,
            jobId: string,
            options: { db: Db },
          ) => Promise<{ affected: number }>
        >()
        .mockResolvedValue({
          affected: 0,
        }),
    };
    const transport = new PgBossAgentTransport(
      boss as never,
      createLogger({ service: "test", level: "silent" }),
    );

    await expect(
      transport.replayDeadLetter({ unsafe: vi.fn() } as never, "run-1"),
    ).resolves.toBe(false);
  });

  it("replaces a completed envelope transactionally with the same identity", async () => {
    const boss = {
      on: vi.fn(),
      findJobs: vi
        .fn<
          (
            queue: string,
            options: { db: Db },
          ) => Promise<{ state: string; data: { runId: string } }[]>
        >()
        .mockResolvedValue([{ state: "completed", data: { runId: "run-1" } }]),
      deleteJob: vi.fn(async () => ({ affected: 1 })),
      send: vi.fn(async () => "run-1"),
      retry: vi.fn(),
    };
    const transport = new PgBossAgentTransport(
      boss as never,
      createLogger({ service: "test", level: "silent" }),
    );
    expect(
      await transport.replayDeadLetter({ unsafe: vi.fn() } as never, "run-1"),
    ).toBe(true);
    expect(boss.retry).not.toHaveBeenCalled();
    const db = boss.findJobs.mock.calls[0]?.[1]!.db;
    expect(boss.deleteJob).toHaveBeenCalledWith(AgentRunQueue, "run-1", { db });
    expect(boss.send).toHaveBeenCalledWith(
      AgentRunQueue,
      { runId: "run-1" },
      expect.objectContaining({ id: "run-1", db }),
    );
  });

  it.each(["active", "created", "retry", "cancelled", "unknown"])(
    "refuses %s envelopes",
    async (state) => {
      const boss = {
        on: vi.fn(),
        findJobs: vi
          .fn<
            (
              queue: string,
              options: { db: Db },
            ) => Promise<{ state: string; data: { runId: string } }[]>
          >()
          .mockResolvedValue([{ state, data: { runId: "run-1" } }]),
        retry: vi.fn(),
        deleteJob: vi.fn(),
        send: vi.fn(),
      };
      const transport = new PgBossAgentTransport(
        boss as never,
        createLogger({ service: "test", level: "silent" }),
      );
      expect(
        await transport.replayDeadLetter({ unsafe: vi.fn() } as never, "run-1"),
      ).toBe(false);
      expect(boss.retry).not.toHaveBeenCalled();
      expect(boss.deleteJob).not.toHaveBeenCalled();
      expect(boss.send).not.toHaveBeenCalled();
    },
  );

  it("refuses an envelope whose payload points at another run", async () => {
    const boss = {
      on: vi.fn(),
      findJobs: vi
        .fn<
          (
            queue: string,
            options: { db: Db },
          ) => Promise<{ state: string; data: { runId: string } }[]>
        >()
        .mockResolvedValue([
          { state: "completed", data: { runId: "foreign" } },
        ]),
      retry: vi.fn(),
      deleteJob: vi.fn(),
    };
    const transport = new PgBossAgentTransport(
      boss as never,
      createLogger({ service: "test", level: "silent" }),
    );
    expect(
      await transport.replayDeadLetter({ unsafe: vi.fn() } as never, "run-1"),
    ).toBe(false);
    expect(boss.deleteJob).not.toHaveBeenCalled();
  });
});
