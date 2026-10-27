import { beforeEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "@lantern/observability";
const captured = vi.hoisted(() => ({
  options: {} as Record<string, unknown>,
  on: vi.fn(),
}));
vi.mock("pg-boss", () => ({
  PgBoss: class {
    on = captured.on;
    constructor(options: Record<string, unknown>) {
      captured.options = options;
    }
  },
}));
import { PgBossAgentTransport } from "../src/pg-boss-transport.js";
beforeEach(() => vi.clearAllMocks());
describe("least-privilege queue diagnostics", () => {
  it("does not request daily diagnostic DDL under non-migrating runtime credentials", () => {
    PgBossAgentTransport.fromConnectionString(
      "postgres://fixture",
      createLogger({ service: "test", level: "silent" }),
      { migrate: false },
    );
    expect(captured.options).toMatchObject({
      migrate: false,
      persistQueueStats: false,
      persistWarnings: false,
      monitorIntervalSeconds: 60,
    });
    expect(captured.on).toHaveBeenCalledWith("error", expect.any(Function));
    expect(captured.on).toHaveBeenCalledWith("warning", expect.any(Function));
  });
  it("retains SQL diagnostic persistence for explicit migration-identity operation", () => {
    PgBossAgentTransport.fromConnectionString(
      "postgres://fixture",
      createLogger({ service: "test", level: "silent" }),
      { migrate: true },
    );
    expect(captured.options).toMatchObject({
      persistQueueStats: true,
      persistWarnings: true,
    });
  });
});
