import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import {
  ApplicationIdSchema,
  EvidenceIdSchema,
  OpportunityIdSchema,
  RoadmapItemIdSchema,
  RoadmapItemSchema,
  type RoadmapItem,
} from "@lantern/contracts";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PostgresProductRoadmapDecisionStore,
  RoadmapDecisionRequestConflictError,
  RoadmapDecisionSupersessionError,
  RoadmapEvidenceNotFoundError,
  RoadmapItemNotFoundError,
  RoadmapItemRequestConflictError,
  RoadmapOpportunityNotFoundError,
} from "../src/product-roadmap-decision-store.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("product roadmap decision ledger PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_roadmap_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "10000000-0000-4000-8000-000000000001";
  const applicationId = "20000000-0000-4000-8000-000000000001";
  const otherApplicationId = ApplicationIdSchema.parse(
    "20000000-0000-4000-8000-000000000002",
  );
  const evidenceId = "30000000-0000-4000-8000-000000000001";
  const otherApplicationEvidenceId = EvidenceIdSchema.parse(
    "30000000-0000-4000-8000-000000000002",
  );
  const opportunityId = "40000000-0000-4000-8000-000000000001";
  let setup: ReturnType<typeof postgres>;
  let sql: ReturnType<typeof postgres>;

  beforeAll(async () => {
    setup = postgres(databaseUrl, { max: 1, prepare: false });
    await setup.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await setup.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await setup.unsafe("SELECT pg_advisory_lock(724651988)");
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
      await setup.unsafe("SELECT pg_advisory_unlock(724651988)");
    }
    await setup`
      INSERT INTO companies (id, slug, name, status)
      VALUES (${companyId}, 'roadmap-company', 'Roadmap Company', 'active')
    `;
    await setup`
      INSERT INTO applications (
        id, company_id, slug, name, status, default_monthly_budget_micros
      ) VALUES
        (${applicationId}, ${companyId}, 'roadmap-app', 'Roadmap App',
         'active', 1000000),
        (${otherApplicationId}, ${companyId}, 'roadmap-app-other',
         'Roadmap App Other', 'active', 1000000)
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
      INSERT INTO opportunities (application_id, id, observed_at, specification)
      VALUES (
        ${applicationId}, ${opportunityId}, '2026-09-19T00:00:00.000Z',
        ${setup.json({ title: "Reduce onboarding drop-off" })}
      )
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

  it("creates a roadmap item, replays idempotently, and refuses cross-application or foreign links", async () => {
    const store = new PostgresProductRoadmapDecisionStore(sql);
    const item = roadmapItem();
    await expect(store.createItem(item)).resolves.toEqual({
      item,
      replayed: false,
    });
    await expect(store.createItem(item)).resolves.toEqual({
      item,
      replayed: true,
    });
    await expect(
      store.createItem({ ...item, requestSha256: "c".repeat(64) }),
    ).rejects.toBeInstanceOf(RoadmapItemRequestConflictError);

    await expect(
      store.createItem(
        roadmapItem({
          id: RoadmapItemIdSchema.parse(randomUUID()),
          requestId: randomUUID(),
          originEvidenceId: otherApplicationEvidenceId,
        }),
      ),
    ).rejects.toBeInstanceOf(RoadmapEvidenceNotFoundError);
    await expect(
      store.createItem(
        roadmapItem({
          id: RoadmapItemIdSchema.parse(randomUUID()),
          requestId: randomUUID(),
          originOpportunityId: OpportunityIdSchema.parse(randomUUID()),
        }),
      ),
    ).rejects.toBeInstanceOf(RoadmapOpportunityNotFoundError);

    await expect(
      store.getItem(otherApplicationId, item.id),
    ).resolves.toBeNull();
    await expect(store.getItem(applicationId, item.id)).resolves.toEqual(item);
  });

  it("evaluates decisions, refuses unsupersession, and builds a readable supersession chain", async () => {
    const store = new PostgresProductRoadmapDecisionStore(sql);
    const item = (
      await store.createItem(
        roadmapItem({
          id: RoadmapItemIdSchema.parse(randomUUID()),
          requestId: randomUUID(),
        }),
      )
    ).item;

    await expect(
      store.createDecision(
        decisionInput({ roadmapItemId: randomUUID(), requestId: randomUUID() }),
      ),
    ).rejects.toBeInstanceOf(RoadmapItemNotFoundError);
    await expect(
      store.createDecision(
        decisionInput({
          roadmapItemId: item.id,
          requestId: randomUUID(),
          citedEvidenceId: otherApplicationEvidenceId,
        }),
      ),
    ).rejects.toBeInstanceOf(RoadmapEvidenceNotFoundError);

    const firstRequestId = randomUUID();
    const first = decisionInput({
      id: randomUUID(),
      roadmapItemId: item.id,
      requestId: firstRequestId,
      action: "propose",
      createdAt: "2026-09-20T00:01:00.000Z",
    });
    const proposed = await store.createDecision(first);
    expect(proposed).toMatchObject({
      replayed: false,
      decision: { action: "propose", verdict: "accepted", reasonCodes: [] },
    });

    await expect(store.createDecision(first)).resolves.toEqual({
      decision: proposed.decision,
      replayed: true,
    });
    await expect(
      store.createDecision({ ...first, requestSha256: "c".repeat(64) }),
    ).rejects.toBeInstanceOf(RoadmapDecisionRequestConflictError);

    // A second decision that doesn't cite the active one is refused, not silently applied.
    const conflicting = await store.createDecision(
      decisionInput({
        id: randomUUID(),
        roadmapItemId: item.id,
        requestId: randomUUID(),
        action: "commit",
        createdAt: "2026-09-20T00:02:00.000Z",
      }),
    );
    expect(conflicting).toMatchObject({
      replayed: false,
      decision: {
        verdict: "refused",
        reasonCodes: ["roadmap_item_already_decided"],
      },
    });

    // Superseding a decision that isn't the current active one is refused too.
    const staleSupersede = await store.createDecision(
      decisionInput({
        id: randomUUID(),
        roadmapItemId: item.id,
        requestId: randomUUID(),
        action: "commit",
        supersedesDecisionId: conflicting.decision.id,
        createdAt: "2026-09-20T00:03:00.000Z",
      }),
    );
    expect(staleSupersede).toMatchObject({
      replayed: false,
      decision: {
        verdict: "refused",
        reasonCodes: ["supersedes_target_not_active"],
      },
    });

    await expect(
      store.createDecision(
        decisionInput({
          id: randomUUID(),
          roadmapItemId: item.id,
          requestId: randomUUID(),
          supersedesDecisionId: randomUUID(),
        }),
      ),
    ).rejects.toBeInstanceOf(RoadmapDecisionSupersessionError);

    const committed = await store.createDecision(
      decisionInput({
        id: randomUUID(),
        roadmapItemId: item.id,
        requestId: randomUUID(),
        action: "commit",
        supersedesDecisionId: proposed.decision.id,
        createdAt: "2026-09-20T00:04:00.000Z",
      }),
    );
    expect(committed).toMatchObject({
      replayed: false,
      decision: { action: "commit", verdict: "accepted", reasonCodes: [] },
    });

    const history = await store.listDecisions(applicationId, item.id);
    expect(history.map((decision) => decision.id)).toEqual([
      committed.decision.id,
      staleSupersede.decision.id,
      conflicting.decision.id,
      proposed.decision.id,
    ]);
    expect(committed.decision.supersedesDecisionId).toBe(proposed.decision.id);
  });

  it("lists items scoped to the application with their current accepted decision", async () => {
    const store = new PostgresProductRoadmapDecisionStore(sql);
    const withDecision = (
      await store.createItem(
        roadmapItem({
          id: RoadmapItemIdSchema.parse(randomUUID()),
          requestId: randomUUID(),
          title: "Has an accepted decision",
        }),
      )
    ).item;
    const withoutDecision = (
      await store.createItem(
        roadmapItem({
          id: RoadmapItemIdSchema.parse(randomUUID()),
          requestId: randomUUID(),
          title: "No decision yet",
        }),
      )
    ).item;
    await store.createItem(
      roadmapItem({
        id: RoadmapItemIdSchema.parse(randomUUID()),
        requestId: randomUUID(),
        applicationId: otherApplicationId,
        originEvidenceId: otherApplicationEvidenceId,
        originOpportunityId: null,
        title: "Belongs to another application",
      }),
    );

    const proposed = await store.createDecision(
      decisionInput({
        id: randomUUID(),
        roadmapItemId: withDecision.id,
        requestId: randomUUID(),
        action: "propose",
        createdAt: "2026-09-20T01:00:00.000Z",
      }),
    );
    const committed = await store.createDecision(
      decisionInput({
        id: randomUUID(),
        roadmapItemId: withDecision.id,
        requestId: randomUUID(),
        action: "commit",
        supersedesDecisionId: proposed.decision.id,
        createdAt: "2026-09-20T01:01:00.000Z",
      }),
    );

    const items = await store.listItems(applicationId);
    const byId = new Map(items.map((summary) => [summary.item.id, summary]));
    // Earlier tests in this shared fixture leave their own items behind, so
    // assert presence/scoping rather than an exact count.
    expect(byId.get(withDecision.id)?.activeDecision?.id).toBe(
      committed.decision.id,
    );
    expect(byId.get(withoutDecision.id)?.activeDecision).toBeNull();
    expect(
      items.every((summary) => summary.item.applicationId === applicationId),
    ).toBe(true);
  });

  function roadmapItem(patch: Partial<RoadmapItem> = {}): RoadmapItem {
    return RoadmapItemSchema.parse({
      id: "50000000-0000-4000-8000-000000000001",
      applicationId,
      requestId: "60000000-0000-4000-8000-000000000001",
      requestSha256: "a".repeat(64),
      title: "Reduce onboarding drop-off",
      problem: "Users abandon onboarding before activation",
      originEvidenceId: evidenceId,
      originOpportunityId: opportunityId,
      createdBy: "operator-1",
      createdAt: "2026-09-20T00:00:00.000Z",
      ...patch,
    });
  }

  function decisionInput(
    patch: Partial<{
      id: string;
      roadmapItemId: string;
      requestId: string;
      action: "propose" | "commit" | "reject";
      citedEvidenceId: string;
      supersedesDecisionId: string | null;
      createdAt: string;
    }> = {},
  ) {
    return {
      id: patch.id ?? randomUUID(),
      applicationId,
      roadmapItemId: patch.roadmapItemId ?? randomUUID(),
      requestId: patch.requestId ?? randomUUID(),
      requestSha256: "a".repeat(64),
      action: patch.action ?? "propose",
      citedEvidenceId: patch.citedEvidenceId ?? evidenceId,
      supersedesDecisionId: patch.supersedesDecisionId ?? null,
      rationale: "Backed by activation drop-off metric",
      createdBy: "operator-1",
      createdAt: patch.createdAt ?? "2026-09-20T00:00:00.000Z",
    };
  }
}
