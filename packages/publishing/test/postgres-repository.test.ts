import { describe, expect, it } from "vitest";
import type { IdempotencyKey, PublishRequest } from "@lantern/contracts";
import type { Sql } from "postgres";
import {
  PostgresPublicationRepository,
  PublicationPolicyError,
  type PublishProviderResult,
} from "../src/index.js";

const applicationId =
  "11111111-1111-4111-8111-111111111111" as PublishRequest["applicationId"];
const assetId =
  "22222222-2222-4222-8222-222222222222" as PublishRequest["assetId"];
const approvalId =
  "33333333-3333-4333-8333-333333333333" as PublishRequest["approvalId"];
const request: PublishRequest = {
  applicationId,
  assetId,
  approvalId,
  idempotencyKey: "publish-request-00000001" as IdempotencyKey,
};
const result: PublishProviderResult = {
  provider: "payload",
  providerPublicationId: "page-1",
  canonicalUrl: "https://third.example.org/learn/article",
  publishedAt: "2026-08-31T01:00:00.000Z",
};

const claimRow = {
  action_status: null,
  response: null,
  approval_status: "approved",
  approval_asset_id: assetId,
  external_actions_enabled: true,
  publishing_enabled: true,
  company_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  id: assetId,
  application_id: applicationId,
  experiment_id: "44444444-4444-4444-8444-444444444444",
  asset_status: "approved",
  channel: "learn",
  format: "article",
  title: "Article",
  content: "Content",
  call_to_action: "Read more",
  risk: "low",
  content_sha256: "0".repeat(64),
  created_at: new Date("2026-08-31T00:00:00.000Z"),
  updated_at: new Date("2026-08-31T00:00:00.000Z"),
} as const;

const publicationRow = {
  id: "55555555-5555-4555-8555-555555555555",
  application_id: applicationId,
  approval_id: approvalId,
  asset_id: assetId,
  idempotency_key: request.idempotencyKey,
  provider: "payload",
  provider_publication_id: "page-1",
  canonical_url: result.canonicalUrl,
  published_at: new Date(result.publishedAt),
};

function sqlWith(
  handler: (statement: string, values: readonly unknown[]) => Promise<unknown>,
): Sql {
  const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) =>
    handler(strings.join("?").toLowerCase(), values)) as unknown as Sql;
  sql.json = ((value: unknown) => value) as typeof sql.json;
  sql.begin = async (callback) => {
    // postgres.js exposes a highly generic callback result at this fake boundary.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-return
    return callback(sql);
  };
  return sql;
}

describe("PostgresPublicationRepository", () => {
  it("claims an approved asset and records an in-progress external action", async () => {
    const statements: string[] = [];
    const sql = sqlWith(async (statement) => {
      statements.push(statement);
      if (statement.includes("from approvals ap")) return [claimRow];
      if (statement.includes("select request_sha256")) return [];
      return [];
    });
    const claim = await new PostgresPublicationRepository(sql).claim(request);
    expect(claim).toMatchObject({
      status: "claimed",
      asset: { id: assetId, applicationId, status: "approved" },
    });
    expect(
      statements.some((statement) =>
        statement.includes("insert into external_actions"),
      ),
    ).toBe(true);
  });

  it("fails closed for missing approvals, mismatches, and kill switches", async () => {
    for (const rows of [
      [],
      [{ ...claimRow, approval_status: "pending" }],
      [{ ...claimRow, publishing_enabled: false }],
    ]) {
      const sql = sqlWith(async (statement) =>
        statement.includes("from approvals ap") ? rows : [],
      );
      await expect(
        new PostgresPublicationRepository(sql).claim(request),
      ).rejects.toBeInstanceOf(PublicationPolicyError);
    }
  });

  it("returns a completed publication without creating another action", async () => {
    const sql = sqlWith(async (statement) => {
      if (statement.includes("from approvals ap")) {
        return [{ ...claimRow, action_status: "succeeded" }];
      }
      if (statement.includes("from publications")) return [publicationRow];
      return [];
    });
    await expect(
      new PostgresPublicationRepository(sql).claim(request),
    ).resolves.toEqual({
      status: "completed",
      publication: expect.objectContaining({
        id: publicationRow.id,
        canonicalUrl: result.canonicalUrl,
      }),
    });
  });

  it("rejects inconsistent idempotency records", async () => {
    const sql = sqlWith(async (statement) => {
      if (statement.includes("from approvals ap")) {
        return [{ ...claimRow, action_status: "failed" }];
      }
      if (statement.includes("select request_sha256")) {
        return [{ request_sha256: "different" }];
      }
      return [];
    });
    await expect(
      new PostgresPublicationRepository(sql).claim(request),
    ).rejects.toThrow(/different publish request/);
  });

  it("completes publication state and records failures", async () => {
    const statements: string[] = [];
    const sql = sqlWith(async (statement) => {
      statements.push(statement);
      if (statement.includes("insert into publications")) {
        return [publicationRow];
      }
      return [];
    });
    const repository = new PostgresPublicationRepository(sql);
    await expect(repository.complete(request, result)).resolves.toMatchObject({
      providerPublicationId: "page-1",
      publishedAt: result.publishedAt,
    });
    await repository.fail(request, "PayloadUnavailable");
    expect(
      statements.some((statement) => statement.includes("update assets")),
    ).toBe(true);
    expect(
      statements.filter((statement) =>
        statement.includes("update external_actions"),
      ),
    ).toHaveLength(2);
  });

  it("detects inconsistent completed state and missing completion rows", async () => {
    const completedWithoutPublication = sqlWith(async (statement) => {
      if (statement.includes("from approvals ap")) {
        return [{ ...claimRow, action_status: "succeeded" }];
      }
      return [];
    });
    await expect(
      new PostgresPublicationRepository(completedWithoutPublication).claim(
        request,
      ),
    ).rejects.toThrow(/no publication record/);

    const noCompletion = sqlWith(async () => []);
    await expect(
      new PostgresPublicationRepository(noCompletion).complete(request, result),
    ).rejects.toThrow(/returned no record/);
  });
});
