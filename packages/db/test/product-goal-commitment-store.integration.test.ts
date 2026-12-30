import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ApplicationIdSchema,
  EvidenceIdSchema,
  RoadmapItemIdSchema,
  GoalCommitmentIdSchema,
  RoadmapItemSchema,
  type RoadmapItem,
} from "@lantern/contracts";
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
  PostgresProductFeedbackStore,
  PostgresCustomerVoiceStore,
  RoadmapItemRequestConflictError,
  canonicalSha256,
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
  const applicationId = ApplicationIdSchema.parse(
    "20000000-0000-4000-8000-000000000003",
  );
  const otherApplicationId = "20000000-0000-4000-8000-000000000004";
  const evidenceId = EvidenceIdSchema.parse(
    "30000000-0000-4000-8000-000000000003",
  );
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
        id: RoadmapItemIdSchema.parse(randomUUID()),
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

  async function proposalFixture() {
    const goals = new PostgresProductGoalCommitmentStore(sql);
    const current = (
      await goals.listCommitments(applicationId, "activation")
    )[0];
    const goal = (
      await goals.createCommitment(
        commitmentRequest({ supersedesCommitmentId: current?.id ?? null }),
      )
    ).commitment;
    const feedback = await new PostgresProductFeedbackStore(sql).submit(
      applicationId,
      {
        requestId: randomUUID(),
        text: "Please make the weekly calendar easier to use",
        category: "usability",
        platform: null,
        locale: null,
        appVersion: null,
        occurredAt: "2026-09-20T00:00:00.000Z",
      },
      "operator-1",
    );
    const item = RoadmapItemSchema.parse({
      id: randomUUID(),
      applicationId,
      requestId: randomUUID(),
      requestSha256: canonicalSha256({
        feedbackId: feedback.id,
        goalId: goal.id,
      }),
      title: "Improve calendar activation",
      problem: "The weekly workflow is difficult to discover",
      originEvidenceId: feedback.currentEvidenceId,
      originOpportunityId: null,
      createdBy: "operator-1",
      createdAt: "2026-09-20T00:00:00.000Z",
      feedbackProposal: {
        schemaVersion: "1.0.0",
        feedbackId: feedback.id,
        feedbackVersion: feedback.version,
        goalCommitmentId: goal.id,
        priority: "high",
        prediction:
          "A clearer weekly view increases activation to the selected target",
        alternatives: ["Keep the current workflow for another release"],
        uncertainty: "One report is a hypothesis, not measured prevalence",
      },
    });
    return {
      item,
      feedback,
      goal,
      goals,
      roadmap: new PostgresProductRoadmapDecisionStore(sql),
    };
  }

  function decisionRequest(
    item: RoadmapItem,
    supersedesDecisionId: string,
    action: "commit" | "reject" = "commit",
  ) {
    const requestId = randomUUID();
    return {
      id: randomUUID(),
      applicationId,
      roadmapItemId: item.id,
      requestId,
      requestSha256: canonicalSha256({ requestId, action }),
      action,
      citedEvidenceId: item.originEvidenceId,
      supersedesDecisionId,
      rationale: "Operator reviewed the pinned proposal and acceptance target",
      createdBy: "operator-1",
      createdAt: new Date().toISOString(),
    };
  }

  it("atomically creates one feedback proposal, goal link and advisory decision across concurrent retries", async () => {
    const { item, feedback, goal, goals, roadmap } = await proposalFixture();
    const [first, second] = await Promise.all([
      roadmap.createItem(item),
      roadmap.createItem({
        ...item,
        id: RoadmapItemIdSchema.parse(randomUUID()),
      }),
    ]);
    expect(first.item).toEqual(second.item);
    expect([first.replayed, second.replayed].sort()).toEqual([false, true]);
    expect(first.item.feedbackProposal).toMatchObject({
      priority: "high",
      feedbackId: feedback.id,
    });
    const decisions = await roadmap.listDecisions(applicationId, first.item.id);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({
      action: "propose",
      verdict: "accepted",
    });
    expect(
      await goals.listLinksByRoadmapItem(applicationId, first.item.id),
    ).toEqual([expect.objectContaining({ goalCommitmentId: goal.id })]);
    expect(
      (await new PostgresProductFeedbackStore(sql).list(applicationId)).find(
        (row) => row.id === feedback.id,
      )?.priority,
    ).toBe("normal");
    const committed = await roadmap.createDecision(
      decisionRequest(first.item, decisions[0]!.id),
    );
    expect(committed.decision).toMatchObject({
      action: "commit",
      verdict: "accepted",
      reasonCodes: [],
    });
    const effects = await sql<
      Array<{ count: string }>
    >`SELECT count(*)::text AS count FROM external_actions WHERE application_id = ${applicationId}`;
    expect(effects[0]?.count).toBe("0");
    await expect(
      roadmap.createItem({ ...item, requestSha256: "f".repeat(64) }),
    ).rejects.toBeInstanceOf(RoadmapItemRequestConflictError);
  });

  it.each([
    "missing_context",
    "foreign_feedback",
    "foreign_goal",
    "stale_version",
  ])(
    "rolls back a %s proposal without an item, link or decision",
    async (variant) => {
      const { item, roadmap } = await proposalFixture();
      const changed = {
        ...item,
        feedbackProposal:
          variant === "missing_context"
            ? undefined
            : {
                ...item.feedbackProposal!,
                ...(variant === "foreign_feedback"
                  ? { feedbackId: randomUUID() }
                  : {}),
                ...(variant === "foreign_goal"
                  ? {
                      goalCommitmentId:
                        GoalCommitmentIdSchema.parse(randomUUID()),
                    }
                  : {}),
                ...(variant === "stale_version" ? { feedbackVersion: 99 } : {}),
              },
      };
      await expect(roadmap.createItem(changed)).rejects.toBeInstanceOf(
        RoadmapItemRequestConflictError,
      );
      // A new request identity cannot bypass unchanged admission facts.
      await expect(
        roadmap.createItem({ ...changed, requestId: randomUUID() }),
      ).rejects.toThrow("Roadmap proposal refused:");
      const counts = await sql<
        Array<{ items: string; links: string; decisions: string }>
      >`
      SELECT (SELECT count(*)::text FROM product_roadmap_items WHERE application_id = ${applicationId} AND id = ${item.id}) AS items,
        (SELECT count(*)::text FROM product_roadmap_item_goal_commitment_links WHERE application_id = ${applicationId} AND roadmap_item_id = ${item.id}) AS links,
        (SELECT count(*)::text FROM product_roadmap_decisions WHERE application_id = ${applicationId} AND roadmap_item_id = ${item.id}) AS decisions`;
      expect(counts[0]).toEqual({ items: "0", links: "0", decisions: "0" });
    },
  );

  it.each(["expiry", "privacy", "triage", "goal", "configuration", "series"])(
    "refuses a new commit after %s changes but preserves rejection and replay",
    async (variant) => {
      const { item, feedback, goal, goals, roadmap } = await proposalFixture();
      const created = await roadmap.createItem(item);
      const proposed = (
        await roadmap.listDecisions(applicationId, item.id)
      )[0]!;
      if (variant === "expiry")
        await sql`UPDATE evidence_records SET expires_at = '2026-09-21T00:00:00.000Z' WHERE application_id = ${applicationId} AND id = ${feedback.currentEvidenceId}`;
      if (variant === "privacy")
        await new PostgresCustomerVoiceStore(sql).requestPrivacyAction({
          companyId,
          applicationId,
          requestedBy: "operator-1",
          request: {
            requestId: randomUUID(),
            evidenceId: feedback.currentEvidenceId,
            action: "delete",
            reason: "Owner requested withdrawal",
          },
        });

      if (variant === "triage")
        await new PostgresProductFeedbackStore(sql).triage(
          applicationId,
          feedback.id,
          {
            requestId: randomUUID(),
            expectedVersion: feedback.version,
            status: "dismissed",
            priority: "normal",
            reason: "Not representative",
          },
          "operator-1",
        );
      if (variant === "goal")
        await goals.createCommitment(
          commitmentRequest({ supersedesCommitmentId: goal.id }),
        );
      const [configuration] = await sql<
        Array<{ configuration: unknown }>
      >`SELECT configuration FROM application_configurations WHERE application_id = ${applicationId}`;
      const [series] = await sql<
        Array<{ definition_sha256: string }>
      >`SELECT definition_sha256 FROM metric_series WHERE application_id = ${applicationId} AND id = ${seriesId}`;
      try {
        if (variant === "configuration")
          await sql`UPDATE application_configurations SET configuration = configuration || ${sql.json({ productSummary: "Changed product definition" })} WHERE application_id = ${applicationId}`;
        if (variant === "series")
          await sql`UPDATE metric_series SET definition_sha256 = ${canonicalSha256(randomUUID())} WHERE application_id = ${applicationId} AND id = ${seriesId}`;
        const request = decisionRequest(item, proposed.id);
        const refused = await roadmap.createDecision(request);
        expect(refused.decision.verdict).toBe("refused");
        expect(refused.decision.reasonCodes).toContain(
          ["goal", "configuration", "series"].includes(variant)
            ? "feedback_goal_unavailable"
            : variant === "triage"
              ? "feedback_proposal_stale"
              : "roadmap_evidence_unavailable",
        );
        expect(await roadmap.createItem(item)).toEqual({
          item: created.item,
          replayed: true,
        });
        const rejected = await roadmap.createDecision(
          decisionRequest(item, proposed.id, "reject"),
        );
        expect(rejected.decision).toMatchObject({
          action: "reject",
          verdict: "accepted",
        });
        expect(await roadmap.createDecision(request)).toEqual({
          decision: refused.decision,
          replayed: true,
        });
        expect(
          (await roadmap.listItems(applicationId)).find(
            (row) => row.item.id === item.id,
          )?.activeDecision?.action,
        ).toBe("reject");
      } finally {
        if (variant === "configuration")
          await sql`UPDATE application_configurations SET configuration = ${sql.json(configuration!.configuration as postgres.JSONValue)} WHERE application_id = ${applicationId}`;
        if (variant === "series")
          await sql`UPDATE metric_series SET definition_sha256 = ${series!.definition_sha256} WHERE application_id = ${applicationId} AND id = ${seriesId}`;
      }
    },
  );

  it("rolls back the inserted item when goal-link persistence fails", async () => {
    const { item, roadmap } = await proposalFixture();
    await sql.unsafe(
      "CREATE FUNCTION refuse_fixture_goal_link() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture_goal_link_fault'; END $$",
    );
    await sql.unsafe(
      "CREATE TRIGGER refuse_fixture_goal_link BEFORE INSERT ON product_roadmap_item_goal_commitment_links FOR EACH ROW EXECUTE FUNCTION refuse_fixture_goal_link()",
    );
    try {
      await expect(roadmap.createItem(item)).rejects.toThrow(
        "fixture_goal_link_fault",
      );
      expect(await roadmap.getItem(applicationId, item.id)).toBeNull();
      expect(await roadmap.listDecisions(applicationId, item.id)).toEqual([]);
    } finally {
      await sql.unsafe(
        "DROP TRIGGER refuse_fixture_goal_link ON product_roadmap_item_goal_commitment_links",
      );
      await sql.unsafe("DROP FUNCTION refuse_fixture_goal_link()");
    }
  });

  it("records a refusal for a malformed stored acceptance target", async () => {
    const { item, goal, roadmap } = await proposalFixture();
    await roadmap.createItem(item);
    const proposed = (await roadmap.listDecisions(applicationId, item.id))[0]!;
    try {
      await sql`UPDATE product_goal_commitments SET specification = specification - 'goalTitle'
        WHERE application_id = ${applicationId} AND id = ${goal.id}`;
      expect(
        (await roadmap.createDecision(decisionRequest(item, proposed.id)))
          .decision,
      ).toMatchObject({
        verdict: "refused",
        reasonCodes: ["feedback_goal_unavailable"],
      });
    } finally {
      await sql`UPDATE product_goal_commitments SET specification = ${sql.json(goal)}
        WHERE application_id = ${applicationId} AND id = ${goal.id}`;
    }
  });

  it("rehydrates the goal after waiting for an application configuration writer", async () => {
    const { item, roadmap } = await proposalFixture();
    await roadmap.createItem(item);
    const proposed = (await roadmap.listDecisions(applicationId, item.id))[0]!;
    const [previous] = await sql<
      Array<{ configuration: postgres.JSONValue }>
    >`SELECT configuration FROM application_configurations WHERE application_id = ${applicationId}`;
    let pending: ReturnType<typeof roadmap.createDecision> | undefined;
    try {
      await sql.begin(async (tx) => {
        await tx`SELECT id FROM applications WHERE id = ${applicationId} FOR UPDATE`;
        pending = roadmap.createDecision(decisionRequest(item, proposed.id));
        await tx`UPDATE application_configurations SET configuration = configuration || ${tx.json({ productSummary: "Updated while commitment waits" })} WHERE application_id = ${applicationId}`;
      });
      expect(pending).toBeDefined();
      const result = await pending!;
      expect(result.decision).toMatchObject({
        verdict: "refused",
        reasonCodes: ["feedback_goal_unavailable"],
      });
    } finally {
      await sql`UPDATE application_configurations SET configuration = ${sql.json(previous!.configuration)} WHERE application_id = ${applicationId}`;
    }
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
