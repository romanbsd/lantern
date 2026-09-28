import { describe, expect, it } from "vitest";
import {
  handleOperatorReadiness,
  operatorSchemaQuery,
  sanitizeReadinessError,
} from "../src/operator-readiness.js";

describe("CMS operator readiness", () => {
  it("returns ready after the bounded users-table read succeeds", async () => {
    const queries: string[] = [];
    const response = await handleOperatorReadiness({
      query: (text, timeoutMs) => {
        queries.push(`${text} timeout=${timeoutMs}`);
        return Promise.resolve();
      },
      log: () => {
        throw new Error("successful readiness must not log a failure");
      },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ready" });
    expect(queries).toEqual([`${operatorSchemaQuery} timeout=1000`]);
    expect(operatorSchemaQuery).toContain('FROM "users"');
    expect(operatorSchemaQuery).toContain("LIMIT 0");
    for (const column of ["id", "email", "hash", "salt"]) {
      expect(operatorSchemaQuery).toContain(`"${column}"`);
    }
  });

  it("returns 503 without the database error when the operator schema is missing", async () => {
    const password = "super-secret-db-password";
    const databaseError = new Error(
      `connect postgresql://lantern_payload:${password}@payload-db:5432/lantern_payload failed: relation "users" does not exist`,
    );
    const logs: unknown[] = [];
    const response = await handleOperatorReadiness({
      query: () => Promise.reject(databaseError),
      log: (fields) => {
        logs.push(fields);
      },
    });
    const body = await response.text();

    expect(response.status).toBe(503);
    expect(JSON.parse(body)).toEqual({ status: "unavailable" });
    expect(body).not.toContain(password);
    expect(body).not.toContain("relation");
    expect(body).not.toContain("postgresql://");
    expect(logs).toEqual([
      {
        eventType: "cms.readiness_failed",
        errorCode: "schema_unavailable",
        errorType: "Error",
        errorMessage: `connect [redacted] failed: relation "users" does not exist`,
      },
    ]);
    expect(JSON.stringify(logs)).not.toContain(password);
    expect(sanitizeReadinessError(databaseError).message).not.toContain(
      password,
    );
    expect(
      sanitizeReadinessError(
        new Error(
          `connect lantern_payload:${password}@payload-db failed: relation "users" does not exist`,
        ),
      ).message,
    ).toBe(
      'connect [redacted]@payload-db failed: relation "users" does not exist',
    );
    expect(
      sanitizeReadinessError(
        new Error("connect user:p@ssword@payload-db failed"),
      ).message,
    ).toBe("connect [redacted]@payload-db failed");
  });
});
