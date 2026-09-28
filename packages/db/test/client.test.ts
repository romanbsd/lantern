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

  it("encodes jsonb binds after Drizzle installs identity serializers", async () => {
    const database = createDatabaseClient(
      "postgresql://fixture:fixture@127.0.0.1:1/fixture",
    );
    const serialize = database.sql.options.serializers[3802];
    expect(serialize?.({ monthlyLimitMicros: "5000000" })).toBe(
      '{"monthlyLimitMicros":"5000000"}',
    );
    expect(serialize?.(["aso.market.collect.app_market"])).toBe(
      '["aso.market.collect.app_market"]',
    );
    expect(serialize?.("plain text")).toBe('"plain text"');
    expect(serialize?.('{"already":"encoded"}')).toBe(
      '"{\\"already\\":\\"encoded\\"}"',
    );
    expect(valueOf(database.sql.json({ ok: true }))).toEqual({ ok: true });

    const serializeTimestamp = database.sql.options.serializers[1184];
    const parseTimestamp = database.sql.options.parsers[1184];
    const instant = "2026-09-28T11:00:00.000Z";
    expect(serializeTimestamp?.(new Date(instant))).toBe(instant);
    expect(serializeTimestamp?.(instant)).toBe(instant);
    const parsed = parseTimestamp?.(instant);
    expect(parsed).toBeInstanceOf(Date);
    expect((parsed as Date).toISOString()).toBe(instant);
    await database.close();
  });
});

function valueOf(parameter: unknown): unknown {
  return (parameter as { value: unknown }).value;
}
