import { describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import { PostgresOperationalAlertStore } from "../src/operational-alert-store.js";

describe("PostgresOperationalAlertStore", () => {
  it("uses the fingerprint as the database-level deduplication key", async () => {
    const statements: Array<{ text: string; values: unknown[] }> = [];
    const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
      statements.push({ text: strings.join("?"), values });
      return Promise.resolve([]);
    }) as unknown as Sql;
    sql.json = (value) => value as never;
    const store = new PostgresOperationalAlertStore(sql);

    await store.raise({
      fingerprint: "agent-run:run-1:failed",
      kind: "agent_run.permanent_failure",
      severity: "error",
      message: "Provider failed",
      applicationId: "11111111-1111-4111-8111-111111111111",
      details: { attempt: 3 },
    });

    expect(statements[0]?.text).toContain("ON CONFLICT (fingerprint)");
    expect(statements[0]?.text).toContain(
      "occurrence_count = operational_alerts.occurrence_count + 1",
    );
    expect(statements[0]?.values).toContain("agent-run:run-1:failed");
  });

  it("only resolves alerts that are currently open", async () => {
    const sql = ((strings: TemplateStringsArray) =>
      Promise.resolve(
        strings.join("").includes("status = 'open'")
          ? [{ fingerprint: "projection:1" }]
          : [],
      )) as unknown as Sql;

    await expect(
      new PostgresOperationalAlertStore(sql).resolve("projection:1"),
    ).resolves.toBe(true);
  });
});
