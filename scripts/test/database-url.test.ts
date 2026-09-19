import { describe, expect, it } from "vitest";
import { databaseUrlForTests } from "../../test-support/database-url.js";

describe("databaseUrlForTests", () => {
  it("is disabled unless integration tests are explicitly enabled", () => {
    expect(
      databaseUrlForTests({
        DATABASE_URL: "postgresql://user:secret@localhost/lantern_test",
      }),
    ).toBeUndefined();
  });

  it("uses DATABASE_URL and removes ORM-only schema parameters", () => {
    const value = databaseUrlForTests({
      LANTERN_INTEGRATION_TESTS: "1",
      DATABASE_URL:
        "postgresql://user:secret@localhost:5432/lantern_test?schema=public&sslmode=disable",
    });
    if (!value) throw new Error("Expected an enabled test database URL");
    const parsed = new URL(value);
    expect(parsed.searchParams.has("schema")).toBe(false);
    expect(parsed.searchParams.get("sslmode")).toBe("disable");
  });

  it("refuses a production-looking database name", () => {
    expect(() =>
      databaseUrlForTests({
        LANTERN_INTEGRATION_TESTS: "1",
        DATABASE_URL: "postgresql://user:secret@localhost/lantern",
      }),
    ).toThrow(/refuse/u);
  });

  it("requires the normal database URL when enabled", () => {
    expect(() =>
      databaseUrlForTests({ LANTERN_INTEGRATION_TESTS: "1" }),
    ).toThrow(/DATABASE_URL is required/u);
  });
});
