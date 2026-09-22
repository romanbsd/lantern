import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  GoalCommitmentBaselineNotFoundError,
  GoalCommitmentBaselineNotPastError,
  GoalCommitmentBaselineSeriesMismatchError,
  GoalCommitmentEvidenceNotFoundError,
  GoalCommitmentLinkRequestConflictError,
  GoalCommitmentNotFoundError,
  GoalCommitmentRequestConflictError,
  GoalCommitmentSeriesMismatchError,
  GoalCommitmentSeriesNotFoundError,
  GoalCommitmentSupersessionError,
  GoalNotFoundError,
  GoalTargetMetricMissingError,
  PostgresProductGoalCommitmentStore,
  PostgresProductRoadmapDecisionStore,
  RoadmapItemNotFoundError,
  type GoalCommitmentCreateRequest,
} from "../src/index.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("product goal commitment PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_goal_commitment_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "10000000-0000-4000-8000-000000000002";
  const applicationId = "20000000-0000-4000-8000-000000000003";
  const otherApplicationId = "20000000-0000-4000-8000-000000000004";
  const evidenceId = "30000000-0000-4000-8000-000000000003";
  const otherApplicationEvidenceId = "30000000-0000-4000-8000-000000000004";
  const seriesId = "50000000-0000-4000-8000-000000000001";
  const mismatchedSeriesId = "50000000-0000-4000-8000-000000000002";
  const artifactId = "60000000-0000-4000-8000-000000000001";
  const pastObservationId = "70000000-0000-4000-8000-000000000001";
  const futureObservationId = "70000000-0000-4000-8000-000000000002";
  const mismatchedSeriesObservationId = "70000000-0000-4000-8000-000000000003";
  let setup: ReturnType<typeof postgres>;
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    setup = postgres(databaseUrl, { max: 1, prepare: false });
    await setup.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await setup.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await setup.unsafe("SELECT pg_advisory_lock(724651989)");
    try {
      const migrations = readdirSync(new URL("../migrations/", import.meta.url))
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) =>
          readFileSync(
            new URL(`../migrations/${name}`, import.meta.url),
            "utf8",
          ),
        )
        .join("\n");
      await setup.unsafe(migrations);
    } finally {
      await setup.unsafe("SELECT pg_advisory_unlock(724651989)");
    }
    await setup`
      INSERT INTO companies (id, slug, name, status)
      VALUES (${companyId}, 'goal-commitment-company', 'Goal Commitment Company', 'active')
    `;
    await setup`
      INSERT INTO applications (
        id, company_id, slug, name, status, default_monthly_budget_micros
      ) VALUES
        (${applicationId}, ${companyId}, 'goal-commitment-app',
         'Goal Commitment App', 'active', 1000000),
        (${otherApplicationId}, ${companyId}, 'goal-commitment-app-other',
         'Goal Commitment App Other', 'active', 1000000)
    `;
    await setup`
      INSERT INTO application_configurations (application_id, configuration)
      VALUES
        (${applicationId}, ${setup.json({
          productSummary: "Goal commitment fixture",
          goals: [
            {
              slug: "activation",
              title: "Improve activation",
              description: "Increase the share of new users who activate",
              targetMetric: "signup_rate",
            },
            {
              slug: "retention",
              title: "Improve retention",
              description: "Increase week-two retention",
              targetMetric: "signup_rate",
            },
            {
              slug: "monetization",
              title: "Improve monetization",
              description: "Increase paid conversion",
              targetMetric: "signup_rate",
            },
            {
              slug: "no-metric",
              title: "Goal without a target metric",
              description: "Deliberately missing a target metric",
            },
          ],
        })}),
        (${otherApplicationId}, ${setup.json({
          productSummary: "Other app fixture",
        })})
    `;
    await setup`
      INSERT INTO evidence_records (
        application_id, id, company_id, source, observed_at, content,
        content_sha256, confidence, sensitivity, trace_id,
        created_by_kind, created_by_id
      ) VALUES
        (${applicationId}, ${evidenceId}, ${companyId}, 'metric',
         '2026-09-19T00:00:00.000Z', ${setup.json({ metric: "activation" })},
         ${"a".repeat(64)}, 0.9, 'internal', ${evidenceId}, 'service',
         'measurement'),
        (${otherApplicationId}, ${otherApplicationEvidenceId}, ${companyId},
         'metric', '2026-09-19T00:00:00.000Z',
         ${setup.json({ metric: "activation" })}, ${"b".repeat(64)}, 0.9,
         'internal', ${otherApplicationEvidenceId}, 'service', 'measurement')
    `;
    await setup`
      INSERT INTO raw_artifacts (
        application_id, id, company_id, provider, stream, source_id,
        media_type, encoding, content, content_sha256, byte_size,
        collected_at, sensitivity, trace_id, created_by_kind, created_by_id
      ) VALUES (
        ${applicationId}, ${artifactId}, ${companyId}, 'posthog', 'events',
        'fixture', 'application/json', 'utf8', '{}', ${"c".repeat(64)}, 2,
        '2026-09-18T00:00:00.000Z', 'internal',
        '80000000-0000-4000-8000-000000000001', 'service', 'measurement'
      )
    `;
    await setup`
      INSERT INTO metric_series (
        application_id, id, company_id, provider, stream, metric, unit,
        dimensions, definition_sha256, trace_id, created_by_kind, created_by_id
      ) VALUES
        (${applicationId}, ${seriesId}, ${companyId}, 'posthog', 'events',
         'signup_rate', 'ratio', '{}', ${"d".repeat(64)},
         '80000000-0000-4000-8000-000000000002', 'service', 'measurement'),
        (${applicationId}, ${mismatchedSeriesId}, ${companyId}, 'posthog',
         'events', 'retention_rate', 'ratio', '{}', ${"e".repeat(64)},
         '80000000-0000-4000-8000-000000000003', 'service', 'measurement')
    `;
    await setup`
      INSERT INTO metric_observations (
        application_id, id, company_id, series_id, window_start, window_end,
        value, identity_coverage, attribution_confidence, raw_artifact_id,
        normalization_revision, normalized_at, fresh_until, trace_id,
        created_by_kind, created_by_id
      ) VALUES
        (${applicationId}, ${pastObservationId}, ${companyId}, ${seriesId},
         '2026-09-01T00:00:00.000Z', '2026-09-08T00:00:00.000Z', 0.42, 1, 1,
         ${artifactId}, 'v1', '2026-09-08T01:00:00.000Z',
         '2026-09-15T00:00:00.000Z', '80000000-0000-4000-8000-000000000004',
         'service', 'measurement'),
        (${applicationId}, ${futureObservationId}, ${companyId}, ${seriesId},
         '2026-09-25T00:00:00.000Z', '2026-10-02T00:00:00.000Z', 0.5, 1, 1,
         ${artifactId}, 'v1', '2026-10-02T01:00:00.000Z',
         '2026-10-09T00:00:00.000Z', '80000000-0000-4000-8000-000000000005',
         'service', 'measurement'),
        (${applicationId}, ${mismatchedSeriesObservationId}, ${companyId},
         ${mismatchedSeriesId}, '2026-09-01T00:00:00.000Z',
         '2026-09-08T00:00:00.000Z', 0.3, 1, 1, ${artifactId}, 'v1',
         '2026-09-08T01:00:00.000Z', '2026-09-15T00:00:00.000Z',
         '80000000-0000-4000-8000-000000000006', 'service', 'measurement')
    `;
    sql = postgres(databaseUrl, {
      max: 3,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
  });

  afterAll(async () => {
    await sql.end();
    await setup.unsafe(`DROP SCHEMA IF EXISTS ${quote(schema)} CASCADE`);
    await setup.end();
  });

  it("creates a goal commitment, replays idempotently, and validates goal/series/baseline/evidence references", async () => {
    const store = new PostgresProductGoalCommitmentStore(sql);

    await expect(
      store.createCommitment(commitmentRequest({ goalSlug: "does-not-exist" })),
    ).rejects.toBeInstanceOf(GoalNotFoundError);
    await expect(
      store.createCommitment(commitmentRequest({ goalSlug: "no-metric" })),
    ).rejects.toBeInstanceOf(GoalTargetMetricMissingError);
    await expect(
      store.createCommitment(commitmentRequest({ seriesId: randomUUID() })),
    ).rejects.toBeInstanceOf(GoalCommitmentSeriesNotFoundError);
    await expect(
      store.createCommitment(
        commitmentRequest({ seriesId: mismatchedSeriesId }),
      ),
    ).rejects.toBeInstanceOf(GoalCommitmentSeriesMismatchError);
    await expect(
      store.createCommitment(
        commitmentRequest({ baselineObservationId: randomUUID() }),
      ),
    ).rejects.toBeInstanceOf(GoalCommitmentBaselineNotFoundError);
    await expect(
      store.createCommitment(
        commitmentRequest({
          baselineObservationId: mismatchedSeriesObservationId,
        }),
      ),
    ).rejects.toBeInstanceOf(GoalCommitmentBaselineSeriesMismatchError);
    await expect(
      store.createCommitment(
        commitmentRequest({ baselineObservationId: futureObservationId }),
      ),
    ).rejects.toBeInstanceOf(GoalCommitmentBaselineNotPastError);
    await expect(
      store.createCommitment(
        commitmentRequest({ citedEvidenceId: otherApplicationEvidenceId }),
      ),
    ).rejects.toBeInstanceOf(GoalCommitmentEvidenceNotFoundError);

    const request = commitmentRequest({
      id: randomUUID(),
      requestId: randomUUID(),
      baselineObservationId: pastObservationId,
    });
    const created = await store.createCommitment(request);
    expect(created).toMatchObject({
      replayed: false,
      commitment: {
        goalSlug: "activation",
        goalTitle: "Improve activation",
        goalTargetMetric: "signup_rate",
        series: { id: seriesId, metric: "signup_rate" },
        baseline: { observationId: pastObservationId, value: "0.42" },
      },
    });

    await expect(store.createCommitment(request)).resolves.toEqual({
      commitment: created.commitment,
      replayed: true,
    });
    await expect(
      store.createCommitment({ ...request, requestSha256: "f".repeat(64) }),
    ).rejects.toBeInstanceOf(GoalCommitmentRequestConflictError);

    await expect(
      store.getCommitment(otherApplicationId, created.commitment.id),
    ).resolves.toBeNull();
    await expect(
      store.getCommitment(applicationId, created.commitment.id),
    ).resolves.toEqual(created.commitment);
  });

  it("enforces one active commitment per goal via supersession, and lists commitments newest first", async () => {
    const store = new PostgresProductGoalCommitmentStore(sql);
    const goalSlug = "retention";

    const first = await store.createCommitment(
      commitmentRequest({
        id: randomUUID(),
        requestId: randomUUID(),
        goalSlug,
        targetValue: "0.5",
        createdAt: "2026-09-20T00:01:00.000Z",
      }),
    );

    // A second, non-superseding commitment for the same goal is refused.
    await expect(
      store.createCommitment(
        commitmentRequest({
          id: randomUUID(),
          requestId: randomUUID(),
          goalSlug,
          targetValue: "0.6",
          createdAt: "2026-09-20T00:02:00.000Z",
        }),
      ),
    ).rejects.toBeInstanceOf(GoalCommitmentSupersessionError);

    // Superseding a commitment that isn't the active one is refused too.
    await expect(
      store.createCommitment(
        commitmentRequest({
          id: randomUUID(),
          requestId: randomUUID(),
          goalSlug,
          targetValue: "0.6",
          supersedesCommitmentId: randomUUID(),
          createdAt: "2026-09-20T00:03:00.000Z",
        }),
      ),
    ).rejects.toBeInstanceOf(GoalCommitmentSupersessionError);

    const second = await store.createCommitment(
      commitmentRequest({
        id: randomUUID(),
        requestId: randomUUID(),
        goalSlug,
        targetValue: "0.6",
        supersedesCommitmentId: first.commitment.id,
        createdAt: "2026-09-20T00:04:00.000Z",
      }),
    );
    expect(second.commitment.supersedesCommitmentId).toBe(first.commitment.id);

    const commitments = await store.listCommitments(applicationId, goalSlug);
    expect(commitments[0]?.id).toBe(second.commitment.id);
    expect(commitments[1]?.id).toBe(first.commitment.id);
    expect(
      commitments.every((commitment) => commitment.goalSlug === goalSlug),
    ).toBe(true);
  });

  it("links roadmap items to goal commitments, replays idempotently, and refuses foreign or missing references", async () => {
    const roadmapStore = new PostgresProductRoadmapDecisionStore(sql);
    const commitmentStore = new PostgresProductGoalCommitmentStore(sql);

    const item = (
      await roadmapStore.createItem({
        id: randomUUID(),
        applicationId,
        requestId: randomUUID(),
        requestSha256: "a".repeat(64),
        title: "Ship the activation redesign",
        problem: "New users struggle to reach activation",
        originEvidenceId: evidenceId,
        originOpportunityId: null,
        createdBy: "operator-1",
        createdAt: "2026-09-20T00:00:00.000Z",
      })
    ).item;
    const commitment = (
      await commitmentStore.createCommitment(
        commitmentRequest({
          id: randomUUID(),
          requestId: randomUUID(),
          goalSlug: "monetization",
        }),
      )
    ).commitment;

    await expect(
      commitmentStore.createLink(linkRequest({ roadmapItemId: randomUUID() })),
    ).rejects.toBeInstanceOf(RoadmapItemNotFoundError);
    await expect(
      commitmentStore.createLink(
        linkRequest({
          roadmapItemId: item.id,
          goalCommitmentId: randomUUID(),
        }),
      ),
    ).rejects.toBeInstanceOf(GoalCommitmentNotFoundError);

    const request = linkRequest({
      id: randomUUID(),
      requestId: randomUUID(),
      roadmapItemId: item.id,
      goalCommitmentId: commitment.id,
    });
    const created = await commitmentStore.createLink(request);
    expect(created).toMatchObject({
      replayed: false,
      link: { roadmapItemId: item.id, goalCommitmentId: commitment.id },
    });

    await expect(commitmentStore.createLink(request)).resolves.toEqual({
      link: created.link,
      replayed: true,
    });
    await expect(
      commitmentStore.createLink({ ...request, requestSha256: "f".repeat(64) }),
    ).rejects.toBeInstanceOf(GoalCommitmentLinkRequestConflictError);

    // A new request (different requestId) linking the same roadmap item to
    // the same commitment is a duplicate pair, not a replay — refused even
    // though nothing about the request itself conflicts.
    await expect(
      commitmentStore.createLink(
        linkRequest({
          id: randomUUID(),
          requestId: randomUUID(),
          roadmapItemId: item.id,
          goalCommitmentId: commitment.id,
        }),
      ),
    ).rejects.toBeInstanceOf(GoalCommitmentLinkRequestConflictError);

    await expect(
      commitmentStore.listLinksByRoadmapItem(applicationId, item.id),
    ).resolves.toEqual([created.link]);
    await expect(
      commitmentStore.listLinksByCommitment(applicationId, commitment.id),
    ).resolves.toEqual([created.link]);
    await expect(
      commitmentStore.listLinksByRoadmapItem(otherApplicationId, item.id),
    ).resolves.toEqual([]);
  });

  function commitmentRequest(
    patch: Partial<GoalCommitmentCreateRequest> = {},
  ): GoalCommitmentCreateRequest {
    return {
      id: randomUUID(),
      applicationId,
      requestId: randomUUID(),
      requestSha256: "a".repeat(64),
      goalSlug: "activation",
      seriesId,
      targetDirection: "increase",
      targetValue: "0.5",
      evaluationWindowDays: 30,
      baselineObservationId: null,
      citedEvidenceId: evidenceId,
      supersedesCommitmentId: null,
      createdBy: "operator-1",
      createdAt: "2026-09-20T00:00:00.000Z",
      ...patch,
    };
  }

  function linkRequest(
    patch: Partial<{
      id: string;
      roadmapItemId: string;
      goalCommitmentId: string;
      requestId: string;
    }> = {},
  ) {
    return {
      id: patch.id ?? randomUUID(),
      applicationId,
      roadmapItemId: patch.roadmapItemId ?? randomUUID(),
      goalCommitmentId: patch.goalCommitmentId ?? randomUUID(),
      requestId: patch.requestId ?? randomUUID(),
      requestSha256: "a".repeat(64),
      createdBy: "operator-1",
      createdAt: "2026-09-20T00:00:00.000Z",
    };
  }
}
