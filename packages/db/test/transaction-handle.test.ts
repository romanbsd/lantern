import type { Sql, TransactionSql } from "postgres";
import { describe, expect, it } from "vitest";
import type { Evidence } from "@lantern/company-model";
import { canonicalSha256 } from "../src/canonical-json.js";
import { recordEvidenceInTransaction } from "../src/evidence-store.js";
import { requireTransactionHandle } from "../src/transaction-handle.js";

const COMPANY_ID = "11111111-1111-4111-8111-111111111111";
const APPLICATION_ID = "22222222-2222-4222-8222-222222222222";

function evidenceRecord(source: string, content: unknown): Evidence {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    type: "evidence",
    schemaVersion: "1.0.0",
    companyId: COMPANY_ID,
    applicationId: APPLICATION_ID,
    createdAt: "2026-09-01T00:00:00.000Z",
    createdBy: { kind: "service", id: "test" },
    traceId: "44444444-4444-4444-8444-444444444444",
    causationId: null,
    correlationId: null,
    provenance: [],
    source,
    observedAt: "2026-09-01T00:00:00.000Z",
    content,
    contentSha256: canonicalSha256(content),
    confidence: 1,
    sensitivity: "internal",
    artifactId: null,
    expiresAt: null,
  };
}

/**
 * A handle shaped like the ones this module has to tell apart, with every
 * statement rejected: a test that reaches the database fails on that, so it
 * also shows whether the guard ran before the first statement.
 */
function handle(property: "begin" | "savepoint"): Sql {
  const query = (async () => {
    throw new Error("statement reached");
  }) as unknown as Sql;
  query.json = ((value: unknown) => value) as Sql["json"];
  query[property] = (() => undefined) as never;
  return query;
}

describe("requireTransactionHandle", () => {
  it("accepts a transaction and refuses a pool connection", () => {
    // The property the check reads is the one postgres.js gives a transaction
    // and withholds from a pool connection: a pool handle opens a new
    // transaction (`begin`), while a transaction handle opens a savepoint
    // inside the one it already is. A lock taken through the latter outlives
    // its statement; one taken through the former does not.
    const transaction = {
      savepoint: () => undefined,
    } as unknown as TransactionSql;
    expect(() =>
      requireTransactionHandle(transaction, "a locked write"),
    ).not.toThrow();

    const pool = { begin: () => undefined } as unknown as Sql;
    expect(() => requireTransactionHandle(pool, "a locked write")).toThrow(
      "a locked write requires a transaction handle",
    );
  });

  it("refuses a pool connection before recording release-object evidence", async () => {
    const release = evidenceRecord("google-play-mcp:release-lifecycle", {
      artifactId: "55555555-5555-4555-8555-555555555555",
      track: "production",
      versionCode: "42",
    });

    await expect(
      recordEvidenceInTransaction(handle("begin"), release),
    ).rejects.toThrow(
      "recordEvidenceInTransaction requires a transaction handle",
    );
  });

  it("records ordinary evidence through the handle its callers already type", async () => {
    // Several sibling stores predate the `TransactionSql` distinction and pass
    // a handle they type as `Sql`, so only the release-object branch — the one
    // whose ordering guarantee depends on being inside the caller's
    // transaction — may refuse one.
    const ordinary = evidenceRecord("payload:content_preview", { id: "page" });

    await expect(
      recordEvidenceInTransaction(handle("begin"), ordinary),
    ).rejects.toThrow("statement reached");
  });
});
