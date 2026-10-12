import { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { createWorld } from "../src/index.js";

describe("role world configuration refuses before dispatch", () => {
  it.each(["", "foreign-role", "director;RESET ALL"])(
    "refuses %s",
    async (roleKey) => {
      await expect(createWorld({ roleKey })).rejects.toThrow("known Eve role");
    },
  );
  it.each(["", "https://invalid.test/db", "postgres://localhost/"])(
    "refuses DB %s",
    async (databaseUrl) => {
      await expect(
        createWorld({ roleKey: "director", databaseUrl }),
      ).rejects.toThrow("PostgreSQL DATABASE_URL");
    },
  );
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
});
