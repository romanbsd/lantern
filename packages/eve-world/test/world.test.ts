import { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { createWorld } from "../src/index.js";

const logger = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn() }));
vi.mock("@lantern/observability", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createLogger: () => logger,
}));

describe("role world configuration refuses before dispatch", () => {
  it.each(["", "foreign-role", "director;RESET ALL"])(
    "refuses %s",
    async (roleKey) => {
      await expect(createWorld({ roleKey })).rejects.toThrow("known Eve role");
    },
  );
  it.each([
    "",
    "https://invalid.test/db",
    "postgres://localhost/",
    "postgres:///lantern_test",
  ])("refuses DB %s", async (databaseUrl) => {
    await expect(
      createWorld({ roleKey: "director", databaseUrl }),
    ).rejects.toThrow("PostgreSQL DATABASE_URL");
  });
  it("does not adopt a shared pool configured for another role", async () => {
    const pool = new Pool({ options: "-c lantern.workflow_role=researcher" });
    try {
      await expect(createWorld({ roleKey: "director", pool })).rejects.toThrow(
        "matching role options",
      );
    } finally {
      await pool.end();
    }
  });
  it("retains a wrapped SQLSTATE without logging private provider details", async () => {
    const pool = new Pool({ options: "-c lantern.workflow_role=director" });
    const cause = Object.assign(new Error("private database credentials"), {
      code: "42501",
    });
    vi.spyOn(pool, "query").mockRejectedValueOnce(
      new Error("private provider response", { cause }),
    );
    try {
      await expect(createWorld({ roleKey: "director", pool })).rejects.toThrow(
        "initialization refused",
      );
      const fields = logger.error.mock.lastCall?.[0];
      expect(fields).toMatchObject({
        eventType: "eve.world.refused",
        roleKey: "director",
        errorCode: "42501",
      });
      expect(JSON.stringify(fields)).not.toContain("private");
    } finally {
      await pool.end();
    }
  });
});
