import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ProductFeedbackConflictError,
  ProductFeedbackNotFoundError,
  PostgresCustomerVoiceStore,
  PostgresProductFeedbackStore,
} from "../src/index.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("product feedback PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_feedback_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "51515151-5151-4151-8151-515151515151";
  const otherApplicationId = "52525252-5252-4252-8252-525252525252";
  let sql: ReturnType<typeof postgres>;
  let store: PostgresProductFeedbackStore;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await sql.unsafe("SELECT pg_advisory_lock(724651987)");
    try {
      const directory = new URL("../migrations/", import.meta.url);
      const source = readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) => readFileSync(new URL(name, directory), "utf8"))
        .join("\n");
      await sql.unsafe(source);
    } finally {
      await sql.unsafe("SELECT pg_advisory_unlock(724651987)");
    }
    await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES (${applicationId}, ${companyId}, 'feedback-app', 'Feedback App', 'active', 1000000),
             (${otherApplicationId}, ${companyId}, 'other-app', 'Other App', 'active', 1000000)`;
    store = new PostgresProductFeedbackStore(sql);
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("records redacted immutable evidence and supports idempotent, versioned triage", async () => {
    const input = {
      requestId: "33333333-3333-4333-8333-333333333333",
      text: "Contact user@example.com. My diagnosis matters. Add a better calendar.",
      category: "feature_request" as const,
      platform: "ios" as const,
      locale: "en-US",
      appVersion: "2.1.0",
      occurredAt: "2026-09-06T10:00:00Z",
    };
    const created = await store.submit(
      applicationId,
      input,
      "operator@example.test",
    );
    expect(created).toMatchObject({
      applicationId,
      status: "new",
      priority: "normal",
      version: 1,
      lifecycle: "active",
      redactions: { email: 1, sensitive: 1 },
    });
    expect(created.text).not.toContain("user@example.com");
    await expect(
      store.submit(applicationId, input, "operator@example.test"),
    ).resolves.toEqual(created);
    await expect(
      store.submit(
        applicationId,
        { ...input, text: "changed" },
        "operator@example.test",
      ),
    ).rejects.toBeInstanceOf(ProductFeedbackConflictError);

    const triage = {
      requestId: "44444444-4444-4444-8444-444444444444",
      expectedVersion: 1,
      status: "planned" as const,
      priority: "high" as const,
      reason: "Owner user@example.com confirmed priority",
    };
    const updated = await store.triage(
      applicationId,
      created.id,
      triage,
      "operator@example.test",
    );
    expect(updated).toMatchObject({
      status: "planned",
      priority: "high",
      version: 2,
    });
    expect(updated.triageReason).toBe(
      "Owner [redacted:email] confirmed priority",
    );
    await expect(
      store.triage(applicationId, created.id, triage, "operator@example.test"),
    ).resolves.toEqual(updated);
    await expect(
      store.triage(
        applicationId,
        created.id,
        { ...triage, requestId: "55555555-5555-4555-8555-555555555555" },
        "operator@example.test",
      ),
    ).rejects.toBeInstanceOf(ProductFeedbackConflictError);
    await expect(
      store.triage(
        otherApplicationId,
        created.id,
        {
          ...triage,
          requestId: "66666666-6666-4666-8666-666666666666",
          expectedVersion: 2,
        },
        "operator@example.test",
      ),
    ).rejects.toBeInstanceOf(ProductFeedbackNotFoundError);
    await expect(store.list(otherApplicationId)).resolves.toEqual([]);

    const events = await sql<Array<{ sequence: number; kind: string }>>`
      SELECT sequence, kind FROM product_feedback_events
       WHERE application_id = ${applicationId} AND feedback_id = ${created.id}
       ORDER BY sequence
    `;
    expect(events).toEqual([
      { sequence: 1, kind: "submitted" },
      { sequence: 2, kind: "triaged" },
    ]);
  });

  it("uses the shared privacy lifecycle and exposes only the current tombstone", async () => {
    const created = await store.submit(
      applicationId,
      {
        requestId: "77777777-7777-4777-8777-777777777777",
        text: "Remove this feedback",
        category: "other",
        platform: null,
        locale: null,
        appVersion: null,
        occurredAt: "2026-09-06T11:00:00Z",
      },
      "operator@example.test",
    );
    await new PostgresCustomerVoiceStore(sql).requestPrivacyAction({
      companyId,
      applicationId,
      request: {
        requestId: "88888888-8888-4888-8888-888888888888",
        evidenceId: created.currentEvidenceId,
        action: "delete",
        reason: "Requested deletion",
      },
      requestedBy: "operator@example.test",
    });
    const current = (await store.list(applicationId)).find(
      (item) => item.id === created.id,
    );
    expect(current).toMatchObject({
      lifecycle: "deleted",
      text: null,
      redactions: {},
    });
    expect(current?.currentEvidenceId).not.toBe(created.currentEvidenceId);
  });
}
