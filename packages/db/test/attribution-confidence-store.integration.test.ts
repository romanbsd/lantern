import { randomBytes, randomUUID } from "node:crypto";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AttributionConfidenceAssessmentSchema,
  IdempotencyKeySchema,
  type AttributionConfidenceAssessment,
} from "@lantern/contracts";
import {
  AttributionConfidenceRequestConflictError,
  AttributionConfidenceSupersessionError,
  PostgresAttributionConfidenceStore,
} from "../src/attribution-confidence-store.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("attribution confidence PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_attribution_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "10000000-0000-4000-8000-000000000001";
  const applicationId = "20000000-0000-4000-8000-000000000001";
  const otherApplicationId = "20000000-0000-4000-8000-000000000002";
  const experimentId = "30000000-0000-4000-8000-000000000001";
  const otherExperimentId = "30000000-0000-4000-8000-000000000002";
  const hypothesisId = "40000000-0000-4000-8000-000000000001";
  const otherHypothesisId = "40000000-0000-4000-8000-000000000002";
  let setup: ReturnType<typeof postgres>;
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    setup = postgres(databaseUrl, { max: 1, prepare: false });
    await setup.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await setup.unsafe(`SET search_path TO ${quote(schema)}, public`);
    const migrations = readdirSync(new URL("../migrations/", import.meta.url))
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort()
      .map((name) =>
        readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"),
      )
      .join("\n");
    await setup.unsafe(migrations);
    await setup`
      INSERT INTO companies (id, slug, name, status)
      VALUES (${companyId}, 'attribution-company', 'Attribution Company', 'active')
    `;
    await setup`
      INSERT INTO applications (
        id, company_id, slug, name, status, default_monthly_budget_micros
      ) VALUES
        (${applicationId}, ${companyId}, 'attribution-app', 'Attribution App', 'active', 1000000),
        (${otherApplicationId}, ${companyId}, 'other-attribution-app', 'Other Attribution App', 'active', 1000000)
    `;
    await setup`
      INSERT INTO hypotheses (application_id, id, specification)
      VALUES
        (${applicationId}, ${hypothesisId}, ${setup.json({ statement: "test" })}),
        (${otherApplicationId}, ${otherHypothesisId}, ${setup.json({ statement: "test" })})
    `;
    await setup`
      INSERT INTO experiments (application_id, id, hypothesis_id, title, specification)
      VALUES
        (${applicationId}, ${experimentId}, ${hypothesisId}, 'Attribution experiment', ${setup.json({})}),
        (${otherApplicationId}, ${otherExperimentId}, ${otherHypothesisId}, 'Other experiment', ${setup.json({})})
    `;
    sql = postgres(databaseUrl, {
      max: 5,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
  });

  afterAll(async () => {
    await sql.end();
    await setup.unsafe(`DROP SCHEMA IF EXISTS ${quote(schema)} CASCADE`);
    await setup.end();
  });

  function assessment(
    patch: Partial<AttributionConfidenceAssessment> = {},
  ): AttributionConfidenceAssessment {
    return AttributionConfidenceAssessmentSchema.parse({
      id: randomUUID(),
      companyId,
      applicationId,
      subject: { kind: "experiment", experimentId },
      evaluatorName: "lantern.attribution-confidence",
      evaluatorVersion: "1.0.0",
      requestSha256: randomBytes(32).toString("hex"),
      grade: "moderate",
      dimensions: [
        "design_strength",
        "temporal_alignment",
        "identity_assignment_coverage",
        "measurement_coverage",
        "contamination",
        "baseline_comparability",
        "source_agreement",
        "methodology_quality",
      ].map((dimension) => ({
        dimension,
        grade: "moderate",
        reasonCodes: [`${dimension}.test`],
      })),
      reasonCodes: ["assessment.test"],
      authorizedUses: [
        "audit_recollection",
        "human_diagnostic_context",
        "human_decision",
        "learning_candidate",
      ],
      evidenceIds: [randomUUID()],
      evaluatedAt: "2026-09-10T00:00:00.000Z",
      supersedesAssessmentId: null,
      createdBy: "operator-1",
      ...patch,
    });
  }

  it("resolves subjects and isolates reads by application", async () => {
    const store = new PostgresAttributionConfidenceStore(sql);
    expect(
      await store.subjectExists(applicationId, {
        kind: "experiment",
        experimentId,
      }),
    ).toBe(true);
    expect(
      await store.subjectExists(applicationId, {
        kind: "experiment",
        experimentId: otherExperimentId,
      }),
    ).toBe(false);
    const value = assessment();
    await store.create(
      value,
      IdempotencyKeySchema.parse("attribution-db-isolation-1"),
    );
    expect(await store.get(applicationId, value.id)).toEqual(value);
    expect(await store.get(otherApplicationId, value.id)).toBeNull();
    expect(
      await store.list(otherApplicationId, {
        kind: "experiment",
        experimentId,
      }),
    ).toEqual([]);
  });

  it("replays an identical key and rejects changed content", async () => {
    const store = new PostgresAttributionConfidenceStore(sql);
    const key = IdempotencyKeySchema.parse("attribution-db-replay-0001");
    const value = assessment();
    expect((await store.create(value, key)).replayed).toBe(false);
    expect((await store.create(value, key)).replayed).toBe(true);
    await expect(store.create(assessment(), key)).rejects.toBeInstanceOf(
      AttributionConfidenceRequestConflictError,
    );
  });

  it("collapses concurrent equivalent evaluations to one assessment", async () => {
    const store = new PostgresAttributionConfidenceStore(sql);
    const value = assessment();
    const [left, right] = await Promise.all([
      store.create(
        value,
        IdempotencyKeySchema.parse("attribution-db-concurrent-a"),
      ),
      store.create(
        assessment({ requestSha256: value.requestSha256 }),
        IdempotencyKeySchema.parse("attribution-db-concurrent-b"),
      ),
    ]);
    expect([left.replayed, right.replayed].sort()).toEqual([false, true]);
    expect(left.assessment.id).toBe(right.assessment.id);
  });

  it("adds same-subject supersession without updating history", async () => {
    const store = new PostgresAttributionConfidenceStore(sql);
    const first = assessment();
    await store.create(
      first,
      IdempotencyKeySchema.parse("attribution-db-super-0001"),
    );
    const second = assessment({
      supersedesAssessmentId: first.id,
      grade: "strong",
    });
    await store.create(
      second,
      IdempotencyKeySchema.parse("attribution-db-super-0002"),
    );
    expect((await store.get(applicationId, first.id))?.grade).toBe("moderate");
    expect(
      (await store.get(applicationId, second.id))?.supersedesAssessmentId,
    ).toBe(first.id);

    const unrelated = assessment({
      supersedesAssessmentId: first.id,
      subject: { kind: "experiment", experimentId: randomUUID() },
    });
    await expect(
      store.create(
        unrelated,
        IdempotencyKeySchema.parse("attribution-db-super-0003"),
      ),
    ).rejects.toBeInstanceOf(AttributionConfidenceSupersessionError);
  });
}
