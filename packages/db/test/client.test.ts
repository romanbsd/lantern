import { describe, expect, it } from "vitest";
import { createDatabaseClient } from "../src/client.js";

describe("database client resources", () => {
  it("reuses one lazy pg compatibility pool and closes it with the client", async () => {
    const database = createDatabaseClient(
      "postgresql://fixture:fixture@127.0.0.1:1/fixture",
    );

    expect(database.pool).toBe(database.pool);
    await expect(database.close()).resolves.toBeUndefined();
  });

  it("rejects non-PostgreSQL connection strings", () => {
    expect(() => createDatabaseClient("https://example.com/database")).toThrow(
      /must use postgres/,
    );
  });
});
