import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { canonicalSha256 } from "@lantern/db";
import {
  PostgresPayloadDraftRepository,
  buildPayloadDraftActionRequest,
} from "../src/index.js";

const databaseUrl = process.env.TEST_DATABASE_URL;

if (!databaseUrl) {
  describe.skip("Payload draft PostgreSQL integration", () => {
    it("requires TEST_DATABASE_URL", () => expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_payload_draft_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "71111111-1111-4111-8111-111111111111";
  const otherApplicationId = "72222222-2222-4222-8222-222222222222";
  const hypothesisId = "73333333-3333-4333-8333-333333333333";
  const otherHypothesisId = "74444444-4444-4444-8444-444444444444";
  const experimentId = "75555555-5555-4555-8555-555555555555";
  const otherExperimentId = "76666666-6666-4666-8666-666666666666";
  const assetId = "77777777-7777-4777-8777-777777777777";
  const otherAssetId = "78888888-8888-4888-8888-888888888888";
  const actionId = "79999999-9999-4999-8999-999999999999";
  let sql: ReturnType<typeof postgres>;
  let repository: PostgresPayloadDraftRepository;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    const migrations = readdirSync(
      new URL("../../db/migrations/", import.meta.url),
    )
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort()
      .map((name) =>
        readFileSync(
          new URL(`../../db/migrations/${name}`, import.meta.url),
          "utf8",
        ),
      )
      .join("\n");
    await sql.unsafe(migrations);
    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
      (${applicationId}, ${companyId}, 'payload-app', 'Payload App', 'active', 1000000),
      (${otherApplicationId}, ${companyId}, 'payload-other', 'Payload Other', 'active', 1000000)`;
    await sql`INSERT INTO hypotheses (application_id, id, specification)
      VALUES (${applicationId}, ${hypothesisId}, '{}'),
             (${otherApplicationId}, ${otherHypothesisId}, '{}')`;
    await sql`INSERT INTO experiments
      (application_id, id, hypothesis_id, title, status, specification)
      VALUES
      (${applicationId}, ${experimentId}, ${hypothesisId}, 'Payload draft', 'approved', '{}'),
      (${otherApplicationId}, ${otherExperimentId}, ${otherHypothesisId}, 'Other draft', 'approved', '{}')`;
    await sql`INSERT INTO assets
      (application_id, id, experiment_id, status, channel, format, title,
       content, call_to_action, risk, content_sha256, author_id)
      VALUES
      (${applicationId}, ${assetId}, ${experimentId}, 'approved', 'web', 'copy',
       'Payload article', 'Reviewed body', 'Learn more', 'low', ${"a".repeat(64)}, 'editor'),
      (${otherApplicationId}, ${otherAssetId}, ${otherExperimentId}, 'approved', 'web', 'copy',
       'Other article', 'Other body', 'Learn more', 'low', ${"b".repeat(64)}, 'editor')`;
    repository = new PostgresPayloadDraftRepository(sql);
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end();
  });

  it("stores the provider projection and immutable preview evidence atomically", async () => {
    const content = {
      locale: "en-US",
      slug: "reviewed-article",
      title: "Reviewed article",
      excerpt: "A bounded preview.",
      body: "Reviewed body",
      seo: {
        title: "Reviewed article",
        description: "A bounded preview of the reviewed article.",
        canonicalPath: "/learn/reviewed-article",
        noIndex: true,
      },
      media: [],
    };
    const request = buildPayloadDraftActionRequest({
      applicationId,
      applicationSlug: "payload-app",
      mutation: {
        operation: "create",
        assetId,
        idempotencyKey: "payload-draft-create-0001",
        content,
      },
      current: null,
    });
    const requestSha256 = canonicalSha256(request);
    const draft = await repository.record({
      actionId,
      companyId,
      applicationId,
      request,
      requestSha256,
      traceId: actionId,
      causationId: null,
      correlationId: actionId,
      providerDocumentId: "payload-doc-1",
      remoteRevision: "revision-1",
      status: "draft",
      content,
      previewUrl:
        "http://localhost:3211/preview/learn/payload-app/en-US/reviewed-article",
      observedAt: "2026-09-06T08:00:00.000Z",
    });

    expect(draft.previewEvidenceId).toBe(actionId);
    expect(await repository.get(applicationId, assetId, "en-US")).toEqual(
      draft,
    );
    const evidence = await sql<Array<{ source: string; content: unknown }>>`
      SELECT source, content FROM evidence_records
       WHERE application_id = ${applicationId} AND id = ${actionId}
    `;
    expect(evidence).toEqual([
      expect.objectContaining({ source: "payload:content_preview" }),
    ]);
  });

  it("never widens asset or draft lookups across applications", async () => {
    await expect(
      repository.hasAsset(applicationId, otherAssetId),
    ).resolves.toBe(false);
    await expect(repository.list(otherApplicationId)).resolves.toEqual([]);
    await expect(
      repository.get(otherApplicationId, assetId, "en-US"),
    ).resolves.toBeNull();
  });
}
