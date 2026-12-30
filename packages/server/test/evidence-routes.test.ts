import { sqlFixtureDatabase } from "../../../test-support/sql-fixture-database.js";
import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { canonicalSha256, type DatabaseClient } from "@lantern/db";
import { createEvidenceRouter } from "../src/routes/evidence.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const operator = {
  id: "operator-1",
  email: "operator@example.com",
  name: "Operator",
};

describe("evidence routes", () => {
  it("calculates the digest and persists operator evidence content", async () => {
    const inserted: unknown[][] = [];
    const audit = vi.fn(async () => undefined);
    const app = evidenceApp(database(inserted), audit);
    const content = { metric: "activation", value: 0.42 };

    const response = await request(app)
      .post(`/applications/${applicationId}/evidence`)
      .send({
        source: "operator-measurement",
        observedAt: "2026-09-03T08:00:00Z",
        content,
        confidence: 0.8,
        sensitivity: "internal",
      });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      applicationId,
      companyId,
      source: "operator-measurement",
      content,
      contentSha256: canonicalSha256(content),
      createdBy: { kind: "human", id: operator.id },
    });
    expect(inserted).toHaveLength(1);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "evidence.recorded",
        applicationId,
      }),
    );
  });

  it("rejects content above the authoritative storage bound", async () => {
    const inserted: unknown[][] = [];
    const app = evidenceApp(database(inserted), async () => undefined);

    const response = await request(app)
      .post(`/applications/${applicationId}/evidence`)
      .send({
        source: "oversized",
        observedAt: "2026-09-03T08:00:00Z",
        content: { payload: "x".repeat(33_000) },
        confidence: 0.8,
        sensitivity: "internal",
      });

    expect(response.status).toBe(400);
    expect(inserted).toHaveLength(0);
  });

  it("refuses a source reserved for a deterministic producer", async () => {
    for (const source of [
      "social:official_publication",
      "mastodon:recovery_attribution",
      "mastodon:recovery_acceptance",
      "mastodon:dispatch_gap",
      "engineering:delivery_gate",
      "google-play-mcp:release-lifecycle",
      "release-train:guardrail_sample",
      "lifecycle:measurement_result",
      "lifecycle:measurement_provider_export",
      "lifecycle:measurement_normalized_readout",
      "lantern:owned-review-rating-observation",
    ]) {
      const inserted: unknown[][] = [];
      const audit = vi.fn(async () => undefined);
      const app = evidenceApp(database(inserted), audit);

      const response = await request(app)
        .post(`/applications/${applicationId}/evidence`)
        .send({
          source,
          observedAt: "2026-09-03T08:00:00Z",
          // Content a consumer would read as a passing decision.
          content: { decision: { status: "passed" } },
          confidence: 1,
          sensitivity: "internal",
        });

      expect(response.status).toBe(403);
      expect(response.body).toEqual({ error: "reserved_evidence_source" });
      expect(inserted).toHaveLength(0);
      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: "evidence.reserved_source_rejected",
          level: "warn",
          applicationId,
          metadata: { source },
        }),
      );
    }
  });

  it("still accepts an ordinary source", async () => {
    const inserted: unknown[][] = [];
    const app = evidenceApp(database(inserted), async () => undefined);

    const response = await request(app)
      .post(`/applications/${applicationId}/evidence`)
      .send({
        source: "play-console:vitals",
        observedAt: "2026-09-03T08:00:00Z",
        content: { metric: "anr_rate", value: 0.01 },
        confidence: 0.8,
        sensitivity: "internal",
      });

    expect(response.status).toBe(201);
    expect(inserted).toHaveLength(1);
  });
});

function evidenceApp(
  client: DatabaseClient,
  audit: Parameters<typeof createEvidenceRouter>[1],
) {
  const app = express();
  app.use(express.json({ limit: "100kb" }));
  app.use((_request, response, next) => {
    response.locals.operator = operator;
    next();
  });
  app.use(
    "/applications/:applicationId/evidence",
    createEvidenceRouter(client, audit),
  );
  const errors: ErrorRequestHandler = (
    error,
    _request,
    response,
    // Express identifies error middleware by its four-argument signature.
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _next,
  ) =>
    response.status(400).json({
      error: "invalid_request",
      message: error instanceof Error ? error.message : "unknown",
    });
  app.use(errors);
  return app;
}

function database(inserted: unknown[][]): DatabaseClient {
  const sql = (async (strings: TemplateStringsArray) => {
    const statement = strings.join("?").toLowerCase();
    if (statement.includes("select company_id from applications")) {
      return [{ company_id: companyId }];
    }
    return [];
  }) as unknown as DatabaseClient["sql"];
  sql.begin = (async (
    callback: (transaction: typeof sql) => Promise<unknown>,
  ) => {
    const transaction = (async (
      strings: TemplateStringsArray,
      ...values: unknown[]
    ) => {
      const statement = strings.join("?").toLowerCase();
      if (statement.includes("insert into company_events")) {
        return [
          {
            id: values[0],
            company_id: values[1],
            application_id: values[2],
            run_id: values[3],
            event_type: values[4],
            aggregate_type: values[5],
            aggregate_id: values[6],
            idempotency_key: values[7],
            payload: values[8],
            occurred_at: new Date(String(values[9])),
            published_at: null,
            publish_attempt_count: 0,
            last_error: null,
          },
        ];
      }
      if (!statement.includes("insert into evidence_records")) return [];
      inserted.push(values);
      return [
        {
          id: values[1],
          company_id: values[2],
          application_id: values[0],
          source: values[3],
          observed_at: new Date(String(values[4])),
          content: values[5],
          content_sha256: values[6],
          confidence: values[7],
          sensitivity: values[8],
          artifact_id: values[9],
          expires_at: values[10],
          provenance: values[11],
          trace_id: values[12],
          causation_id: values[13],
          correlation_id: values[14],
          created_by_kind: values[15],
          created_by_id: values[16],
          created_at: new Date(String(values[17])),
        },
      ];
    }) as unknown as typeof sql & { savepoint: typeof sql.begin };
    transaction.json = (value: unknown) => value as never;
    // The callback receives a transaction in flight, which the write path
    // detects by the savepoint a pool handle cannot open.
    transaction.savepoint = (() => Promise.resolve()) as never;

    return callback(transaction);
  }) as unknown as typeof sql.begin;
  return sqlFixtureDatabase(sql);
}
