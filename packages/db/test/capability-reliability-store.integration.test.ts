import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import {
  CapabilityReliabilityConfigBodySchema,
  SocialPublicationActionRequestSchema,
  mastodonPublicationCapability,
  type CapabilityAutonomyActor,
  type CapabilityReliabilityConfigBody,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CapabilityReliabilityNotFoundError,
  CapabilityReliabilityRefusedError,
  CapabilityReliabilityRequestConflictError,
  CapabilityReliabilityStaleConfigError,
  PostgresCapabilityReliabilityStore,
  PostgresCapabilityAutonomyStore,
} from "../src/index.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("capability reliability PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_capability_reliability_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "10000000-0000-4000-8000-000000000031";
  const applicationId = "20000000-0000-4000-8000-000000000031";
  const otherApplicationId = "20000000-0000-4000-8000-000000000032";
  const capability = "support.chatwoot.human_assist";
  const human: CapabilityAutonomyActor = { kind: "human", id: "operator-1" };
  const now = "2026-06-01T12:00:00.000Z";
  let setup: ReturnType<typeof postgres>;
  let sql: ReturnType<typeof postgres>;
  let store: PostgresCapabilityReliabilityStore;

  const body = (
    overrides: Partial<CapabilityReliabilityConfigBody> = {},
  ): CapabilityReliabilityConfigBody =>
    CapabilityReliabilityConfigBodySchema.parse({
      capability,
      actionType: "private_note",
      windowDays: 30,
      minCompletedActions: 2,
      maxFailureRateBps: 1000,
      maxUnresolvedReconciliationRateBps: 1000,
      maxSeriousIncidents: 0,
      minEvidenceCoverageBps: 10000,
      reviewer: null,
      outcomeConfidence: null,
      cost: null,
      ...overrides,
    });

  const createConfig = (
    config: CapabilityReliabilityConfigBody,
    options: {
      application?: string;
      expected?: string | null;
      requestId?: string;
      reason?: string;
    } = {},
  ) => {
    const reason = options.reason ?? "initial thresholds";
    return store.createConfig({
      applicationId: options.application ?? applicationId,
      requestId: options.requestId ?? randomUUID(),
      requestSha256: canonicalSha256({
        config,
        reason,
        expected: options.expected ?? null,
      }),
      expectedActiveConfigId: options.expected ?? null,
      config,
      configSha256: canonicalSha256(config),
      actor: human,
      reason,
      now,
    });
  };

  const recompute = (
    actionType: string,
    cutoff: string,
    application = applicationId,
  ) =>
    store.recompute({
      applicationId: application,
      capability,
      actionType,
      cutoff,
      trigger: "operator",
      actor: human,
      now,
    });

  const providerState = {
    inboxId: "7",
    status: "open",
    labels: [],
    assigneeId: null,
    teamId: null,
  };
  const chatwootRequest = (
    application: string,
    operation: "private_note" | "add_label",
    evidenceIds: string[],
  ) => ({
    provider: "chatwoot",
    apiRevision: "4.17.1",
    operation,
    applicationId: application,
    connectionId: randomUUID(),
    endpointId: randomUUID(),
    accountIdentity: "https://chatwoot.example.com/api/v1/accounts/42",
    externalAccountId: "42",
    externalInboxId: "7",
    externalConversationId: "555",
    idempotencyKey: `reliability-${randomBytes(4).toString("hex")}`,
    evidenceIds,
    providerState,
    providerStateSha256: canonicalSha256(providerState),
    action:
      operation === "private_note"
        ? { operation, content: "Investigated the crash" }
        : { operation, label: "lantern:bug" },
  });

  const insertAction = (
    application: string,
    request: unknown,
    status: string,
    createdAt: string,
    completedAt: string | null,
    actionCapability = capability,
  ) => sql`
    INSERT INTO external_actions (
      application_id, id, company_id, action_type, risk_class, request,
      idempotency_key, request_sha256, status, trace_id, created_at,
      completed_at
    ) VALUES (
      ${application}, ${randomUUID()}, ${companyId}, ${actionCapability}, 2,
      ${sql.json(request as never)}, ${randomUUID()}, ${"c".repeat(64)},
      ${status}, ${randomUUID()}, ${createdAt}, ${completedAt}
    )
  `;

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
      VALUES (${companyId}, 'reliability-company', 'Reliability Company', 'active')
    `;
    await setup`
      INSERT INTO applications (
        id, company_id, slug, name, status, default_monthly_budget_micros
      ) VALUES
        (${applicationId}, ${companyId}, 'reliability-app', 'Reliability App', 'active', 1000000),
        (${otherApplicationId}, ${companyId}, 'reliability-other', 'Reliability Other', 'active', 1000000)
    `;
    sql = postgres(databaseUrl, {
      max: 6,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
    store = new PostgresCapabilityReliabilityStore(sql);
  });

  afterAll(async () => {
    await sql.end();
    await setup.unsafe(`DROP SCHEMA IF EXISTS ${quote(schema)} CASCADE`);
    await setup.end();
  });

  describe("capability reliability PostgreSQL integration", () => {
    it("versions configs, replays requests, and refuses stale or conflicting writes", async () => {
      const config = body({ actionType: "resolve" });
      const requestId = randomUUID();
      const first = await createConfig(config, { requestId });
      expect(first).toMatchObject({
        replayed: false,
        config: { version: 1, status: "active" },
      });
      expect(await createConfig(config, { requestId })).toEqual({
        config: first.config,
        replayed: true,
      });
      await expect(
        createConfig(config, { requestId, reason: "different" }),
      ).rejects.toBeInstanceOf(CapabilityReliabilityRequestConflictError);
      const stale = await createConfig(config).catch((error: unknown) => error);
      expect(stale).toBeInstanceOf(CapabilityReliabilityStaleConfigError);
      expect(stale).toMatchObject({ currentActiveConfigId: first.config.id });

      const second = await createConfig(
        body({ actionType: "resolve", windowDays: 7 }),
        {
          expected: first.config.id,
        },
      );
      expect(second.config).toMatchObject({
        version: 2,
        supersedesConfigId: first.config.id,
      });
      expect(
        await store.activeConfig(applicationId, capability, "resolve"),
      ).toEqual(second.config);
      // Only active -> superseded may change; nothing may be deleted.
      await expect(
        sql`UPDATE capability_reliability_configs SET window_days = 9 WHERE id = ${second.config.id}`,
      ).rejects.toThrow();
      await expect(
        sql`DELETE FROM capability_reliability_configs WHERE id = ${first.config.id}`,
      ).rejects.toThrow();
      await expect(
        createConfig(body(), { application: randomUUID() }),
      ).rejects.toBeInstanceOf(CapabilityReliabilityNotFoundError);
    });

    it("allows exactly one winner when two operators race on the same expected config", async () => {
      const config = body({ actionType: "open" });
      const results = await Promise.allSettled([
        createConfig(config),
        createConfig(body({ actionType: "open", windowDays: 3 })),
      ]);
      expect(
        results.filter((result) => result.status === "fulfilled"),
      ).toHaveLength(1);
      const rejected = results.find((result) => result.status === "rejected");
      expect(rejected?.reason).toBeInstanceOf(
        CapabilityReliabilityStaleConfigError,
      );
      const rows = await sql`
        SELECT status FROM capability_reliability_configs
        WHERE application_id = ${applicationId} AND action_type = 'open'
      `;
      expect(rows).toEqual([{ status: "active" }]);
    });

    it("scores authoritative rows reproducibly, scoped to one application and exact action type", async () => {
      const evidenceId = randomUUID();
      await sql`
        INSERT INTO evidence_records (
          application_id, id, company_id, source, observed_at, content,
          content_sha256, confidence, sensitivity, trace_id, created_by_kind,
          created_by_id
        ) VALUES (
          ${applicationId}, ${evidenceId}, ${companyId}, 'reliability-test',
          '2026-05-01T00:00:00Z', '{"metric":"crash"}', ${"e".repeat(64)}, 0.9,
          'internal', ${randomUUID()}, 'agent', 'analyst'
        )
      `;
      await createConfig(body());
      const note = () =>
        chatwootRequest(applicationId, "private_note", [evidenceId]);
      await insertAction(
        applicationId,
        note(),
        "succeeded",
        "2026-05-10T00:00:00Z",
        "2026-05-10T00:01:00Z",
      );
      await insertAction(
        applicationId,
        note(),
        "succeeded",
        "2026-05-11T00:00:00Z",
        "2026-05-11T00:01:00Z",
      );
      // Completed after the cutoff: counted, but not as completed.
      await insertAction(
        applicationId,
        note(),
        "failed",
        "2026-05-12T00:00:00Z",
        "2026-06-02T00:00:00Z",
      );
      // A different exact action type and another application stay out.
      await insertAction(
        applicationId,
        chatwootRequest(applicationId, "add_label", []),
        "failed",
        "2026-05-12T00:00:00Z",
        "2026-05-12T00:01:00Z",
      );
      await insertAction(
        otherApplicationId,
        chatwootRequest(otherApplicationId, "private_note", []),
        "failed",
        "2026-05-12T00:00:00Z",
        "2026-05-12T00:01:00Z",
      );
      // Outside the window.
      await insertAction(
        applicationId,
        note(),
        "failed",
        "2026-04-01T00:00:00Z",
        "2026-04-01T00:01:00Z",
      );

      const cutoff = "2026-06-01T00:00:00.000Z";
      const first = await recompute("private_note", cutoff);
      expect(first.created).toBe(true);
      expect(first.scorecard).toMatchObject({
        applicationId,
        version: 1,
        windowStart: "2026-05-02T00:00:00.000Z",
        windowEnd: cutoff,
        sourceWatermarks: { cutoff, externalActions: { count: 3 } },
        evaluation: {
          recommendation: "promote",
          reasons: ["all_thresholds_passed"],
          sampleCounts: { records: 3, completed: 2, succeeded: 2, failed: 0 },
        },
      });
      const evidence = first.scorecard.evaluation.dimensions.find(
        (dimension) => dimension.dimension === "evidence_sufficiency",
      );
      expect(evidence).toMatchObject({
        coverage: "measured",
        numerator: 3,
        denominator: 3,
      });
      expect(first.scorecard.sourceRecordsSha256).toBe(
        canonicalSha256(first.scorecard.sourceFacts),
      );

      // Same cutoff: the first revision, not a new one; concurrent too.
      const replays = await Promise.all(
        Array.from({ length: 4 }, () => recompute("private_note", cutoff)),
      );
      for (const replay of replays)
        expect(replay).toEqual({ scorecard: first.scorecard, created: false });

      // A later cutoff appends, and a loose-JSON record under the capability
      // is invalid rather than silently mapped.
      await insertAction(
        applicationId,
        { operation: "private_note", evidenceIds: [] },
        "succeeded",
        "2026-06-01T06:00:00Z",
        "2026-06-01T06:01:00Z",
      );
      const later = await recompute("private_note", "2026-06-01T12:00:00.000Z");
      expect(later.scorecard.version).toBe(2);
      expect(later.scorecard.evaluation).toMatchObject({
        recommendation: "hold",
        reasons: ["schema_invalid_records"],
      });
      expect(
        await store.currentScorecard(applicationId, capability, "private_note"),
      ).toEqual(later.scorecard);
      expect(
        (
          await store.history(applicationId, capability, "private_note", 10)
        ).map((scorecard) => scorecard.version),
      ).toEqual([2, 1]);

      await expect(
        sql`UPDATE capability_reliability_scorecards SET recommendation = 'downgrade' WHERE id = ${first.scorecard.id}`,
      ).rejects.toThrow();
      await expect(
        sql`DELETE FROM capability_reliability_scorecards WHERE id = ${first.scorecard.id}`,
      ).rejects.toThrow();

      // The other application has no config and cannot read these revisions.
      await expect(
        recompute("private_note", cutoff, otherApplicationId),
      ).rejects.toBeInstanceOf(CapabilityReliabilityNotFoundError);
      expect(
        await store.history(otherApplicationId, capability, "private_note", 10),
      ).toEqual([]);
    });

    it("resolves publication evidence only in the application and before cutoff", async () => {
      const ownEvidence = randomUUID();
      const foreignEvidence = randomUUID();
      const futureEvidence = randomUUID();
      for (const [application, id, observedAt] of [
        [applicationId, ownEvidence, "2026-05-01T00:00:00Z"],
        [otherApplicationId, foreignEvidence, "2026-05-01T00:00:00Z"],
        [applicationId, futureEvidence, "2026-06-02T00:00:00Z"],
      ] as const) {
        await sql`
          INSERT INTO evidence_records (
            application_id, id, company_id, source, observed_at, content,
            content_sha256, confidence, sensitivity, trace_id,
            created_by_kind, created_by_id
          ) VALUES (
            ${application}, ${id}, ${companyId}, 'reliability-publication-test',
            ${observedAt}, ${sql.json({ observation: id })},
            ${canonicalSha256({ observation: id })}, 0.9, 'internal',
            ${randomUUID()}, 'agent', 'analyst'
          )
        `;
      }
      const socialRequest = (evidenceId: string) => {
        const revision = {
          packageId: randomUUID(),
          applicationId,
          revision: 1,
          sha256: "a".repeat(64),
          campaignId: randomUUID(),
          campaignRevision: 1,
          deliverableId: randomUUID(),
          deliverableRevision: 1,
          constraintPack: {
            key: "x_post",
            revision: 1,
            platform: "mastodon",
            placement: "status",
          },
          accountRef: "spore-mastodon-main",
          locale: "en-US",
          copy: "A quiet growing journal.",
          thread: [],
          media: [],
          destination: null,
          scheduledAt: null,
          checklist: [],
          sourceEvidenceIds: [evidenceId],
          createdBy: "operator",
          createdAt: "2026-05-01T00:00:00.000Z",
        };
        return SocialPublicationActionRequestSchema.parse({
          connectionId: randomUUID(),
          accountIdentity: "mastodon://mastodon.social/accounts/1",
          packageId: revision.packageId,
          revision,
          revisionSha256: revision.sha256,
          scheduledAt: null,
        });
      };
      await createConfig(
        body({
          capability: mastodonPublicationCapability,
          actionType: "publish",
          minCompletedActions: 1,
          minEvidenceCoverageBps: 10000,
        }),
      );
      for (const [index, id] of [
        ownEvidence,
        foreignEvidence,
        futureEvidence,
      ].entries())
        await insertAction(
          applicationId,
          socialRequest(id),
          "succeeded",
          `2026-05-${String(index + 10).padStart(2, "0")}T00:00:00Z`,
          `2026-05-${String(index + 10).padStart(2, "0")}T01:00:00Z`,
          mastodonPublicationCapability,
        );
      const scored = await store.recompute({
        applicationId,
        capability: mastodonPublicationCapability,
        actionType: "publish",
        cutoff: "2026-06-01T00:00:00.000Z",
        trigger: "operator",
        actor: human,
        now,
      });
      expect(scored.scorecard.sourceFacts.mapping).toMatchObject({
        evidence: true,
        cost: false,
      });
      expect(
        scored.scorecard.evaluation.dimensions.find(
          (dimension) => dimension.dimension === "evidence_sufficiency",
        ),
      ).toMatchObject({
        coverage: "measured",
        numerator: 1,
        denominator: 3,
        passed: false,
      });
      expect(scored.scorecard.evaluation.reasons).toContain(
        "evidence_coverage_below_minimum",
      );
    });

    it("keeps missing data distinct and downgrades on attributed incidents", async () => {
      await createConfig(body({ actionType: "add_label" }));
      const empty = await recompute("add_label", "2026-04-01T00:00:00.000Z");
      expect(empty.scorecard.evaluation).toMatchObject({
        recommendation: "hold",
        sampleCounts: { records: 0, completed: 0 },
      });
      expect(empty.scorecard.evaluation.reasons).toContain(
        "completed_sample_insufficient",
      );

      await sql`
        INSERT INTO operational_alerts (
          fingerprint, kind, severity, message, company_id, application_id,
          details, first_seen_at, last_seen_at
        ) VALUES (
          ${`test:${randomUUID()}`}, 'external_action.reconciliation_required',
          'critical', 'Outcome unknown', ${companyId}, ${applicationId},
          ${sql.json({ capability })}, '2026-05-20T00:00:00Z', '2026-05-20T00:00:00Z'
        )
      `;
      const scored = await recompute("add_label", "2026-06-01T00:00:00.000Z");
      expect(scored.scorecard.evaluation.recommendation).toBe("downgrade");
      expect(scored.scorecard.evaluation.reasons).toContain(
        "critical_incident",
      );
      // The other application's tuple never sees this incident.
      await createConfig(body({ actionType: "add_label" }), {
        application: otherApplicationId,
      });
      const other = await recompute(
        "add_label",
        "2026-06-01T00:00:00.000Z",
        otherApplicationId,
      );
      expect(other.scorecard.evaluation.sampleCounts.seriousIncidents).toBe(0);
    });

    it("records decisions, allows kills only on accepted downgrades, and refuses cross-application scorecards", async () => {
      const [downgrade] = await store.history(
        applicationId,
        capability,
        "add_label",
        1,
      );
      const [promote] = await store
        .history(applicationId, capability, "private_note", 2)
        .then((rows) =>
          rows.filter((row) => row.evaluation.recommendation === "promote"),
        );
      if (!downgrade || !promote) throw new Error("fixtures missing");
      const decide = (
        scorecardId: string,
        decision: "accept" | "decline",
        applyKill: boolean,
        options: { requestId?: string; application?: string } = {},
      ) =>
        store.recordDecision({
          applicationId: options.application ?? applicationId,
          requestId: options.requestId ?? randomUUID(),
          requestSha256: canonicalSha256({ scorecardId, decision, applyKill }),
          scorecardId,
          decision,
          applyKill,
          reason: "reviewed",
          actor: human,
          now,
        });

      for (const [scorecardId, decision] of [
        [promote.id, "accept"],
        [downgrade.id, "decline"],
      ] as const)
        await expect(decide(scorecardId, decision, true)).rejects.toMatchObject(
          {
            reason: "kill_requires_accepted_downgrade",
          },
        );
      await expect(decide(promote.id, "accept", true)).rejects.toBeInstanceOf(
        CapabilityReliabilityRefusedError,
      );

      const accepted = await decide(promote.id, "accept", false);
      expect(accepted.decision).toMatchObject({
        recommendation: "promote",
        applyKill: false,
        killRequestId: null,
      });

      const requestId = randomUUID();
      const kill = await decide(downgrade.id, "accept", true, { requestId });
      expect(kill.decision.killRequestId).toEqual(expect.any(String));
      const replay = await decide(downgrade.id, "accept", true, { requestId });
      expect(replay).toEqual({ ...kill, replayed: true });
      await expect(
        decide(downgrade.id, "decline", false, { requestId }),
      ).rejects.toBeInstanceOf(CapabilityReliabilityRequestConflictError);
      await expect(
        decide(downgrade.id, "accept", false, {
          application: otherApplicationId,
        }),
      ).rejects.toBeInstanceOf(CapabilityReliabilityNotFoundError);
      await expect(
        sql`UPDATE capability_reliability_decisions SET reason = 'rewritten' WHERE id = ${kill.decision.id}`,
      ).rejects.toThrow();
    });

    it("lists active reliability tuples with latest scorecard and scoped kill in one snapshot", async () => {
      const [decisionIndex] = await sql<{ indexdef: string }[]>`
        SELECT indexdef FROM pg_indexes
         WHERE schemaname = ${schema}
           AND indexname = 'capability_reliability_decisions_scorecard_latest_idx'
      `;
      expect(decisionIndex?.indexdef).toContain(
        "application_id, scorecard_id, decided_at DESC, id DESC",
      );
      const overviewCapability = "growth.reliability_overview";
      const configBody = body({
        capability: overviewCapability,
        actionType: "audit",
      });
      const own = await createConfig(configBody);
      const other = await createConfig(configBody, {
        application: otherApplicationId,
      });
      const unmeasured = await store.listActiveOverview(applicationId, 201);
      expect(
        unmeasured.find((item) => item.config.id === own.config.id),
      ).toMatchObject({
        latestScorecard: null,
        latestDecision: null,
        capabilityKill: null,
      });
      const scored = await store.recompute({
        applicationId,
        capability: overviewCapability,
        actionType: "audit",
        cutoff: "2026-05-31T00:00:00.000Z",
        trigger: "operator",
        actor: human,
        now,
      });
      await new PostgresCapabilityAutonomyStore(sql).setKill({
        applicationId,
        requestId: randomUUID(),
        requestSha256: canonicalSha256({
          applicationId,
          overviewCapability,
          killed: true,
        }),
        capability: overviewCapability,
        killed: true,
        actor: human,
        reason: "Safety pause",
        now,
      });
      const recorded = await store.recordDecision({
        applicationId,
        requestId: randomUUID(),
        requestSha256: canonicalSha256({ scorecardId: scored.scorecard.id }),
        scorecardId: scored.scorecard.id,
        decision: "decline",
        applyKill: false,
        reason: "Need more evidence",
        actor: human,
        now,
      });
      const ownItem = (await store.listActiveOverview(applicationId, 201)).find(
        (item) => item.config.id === own.config.id,
      );
      expect(ownItem).toMatchObject({
        config: { applicationId, status: "active" },
        latestScorecard: {
          id: scored.scorecard.id,
          evaluation: { recommendation: "hold" },
        },
        latestDecision: {
          id: recorded.decision.id,
          decision: "decline",
          applyKill: false,
          reason: "Need more evidence",
        },
        capabilityKill: { killed: true, reason: "Safety pause" },
      });
      const otherItems = await store.listActiveOverview(
        otherApplicationId,
        201,
      );
      expect(
        otherItems.find((item) => item.config.id === other.config.id),
      ).toMatchObject({
        latestScorecard: null,
        latestDecision: null,
        capabilityKill: null,
      });
      expect(otherItems.some((item) => item.config.id === own.config.id)).toBe(
        false,
      );
      await expect(
        store.listActiveOverview(applicationId, 0),
      ).rejects.toBeInstanceOf(RangeError);
    });

    it("detects each attributed critical occurrence once and leases receipts", async () => {
      const window = {
        since: "2026-01-01T00:00:00.000Z",
        now: new Date().toISOString(),
      };
      const fingerprint = `test:${randomUUID()}`;
      const raise = (
        details: Record<string, unknown>,
        severity = "critical",
        application: string | null = applicationId,
      ) =>
        sql`
          INSERT INTO operational_alerts (
            fingerprint, kind, severity, message, application_id, details
          ) VALUES (
            ${`test:${randomUUID()}`}, 'test.alert', ${severity}, 'alert',
            ${application}, ${sql.json(details as never)}
          )
        `;
      await sql`
        INSERT INTO operational_alerts (fingerprint, kind, severity, message, application_id, details)
        VALUES (${fingerprint}, 'test.alert', 'critical', 'alert', ${otherApplicationId}, ${sql.json({ capability: "social.publication.publish.mastodon" })})
      `;
      await raise({ capability: "store_listing.publish.google_play" }, "error");
      await raise({}, "critical");
      await raise({ capability: "Not A Capability" });
      await raise({ capability }, "critical", null);

      const detected = await store.detectCriticalIncidents(window);
      const ours = detected.filter(
        (receipt) => receipt.alertFingerprint === fingerprint,
      );
      expect(ours).toHaveLength(1);
      expect(ours[0]).toMatchObject({
        applicationId: otherApplicationId,
        capability: "social.publication.publish.mastodon",
        alertOccurrence: 1,
        status: "pending",
      });
      expect(
        detected.every((receipt) =>
          receipt.alertFingerprint.startsWith("test:"),
        ),
      ).toBe(true);
      expect(
        detected.some(
          (receipt) =>
            receipt.capability === "store_listing.publish.google_play",
        ),
      ).toBe(false);
      expect(await store.detectCriticalIncidents(window)).toEqual([]);

      // A new occurrence of the same alert is a new incident.
      await sql`
        UPDATE operational_alerts
        SET occurrence_count = occurrence_count + 1, last_seen_at = clock_timestamp()
        WHERE fingerprint = ${fingerprint}
      `;
      expect(await store.detectCriticalIncidents(window)).toMatchObject([
        { alertOccurrence: 2 },
      ]);

      const unclassified = await store.unclassifiedCriticalAlerts({
        since: window.since,
        fingerprintPrefix: "capability-reliability:unclassified:",
        limit: 50,
      });
      expect(unclassified).toHaveLength(3);
      expect(
        unclassified.filter((alert) => alert.applicationId === null),
      ).toHaveLength(1);

      const lease = {
        now: window.now,
        leaseUntil: "2999-01-01T00:00:00.000Z",
        limit: 50,
      };
      const claimed = await store.claimDueReceipts(lease);
      expect(claimed.length).toBeGreaterThanOrEqual(3);
      expect(await store.claimDueReceipts(lease)).toEqual([]);
      const [receipt] = claimed;
      if (!receipt) throw new Error("no receipt");
      await store.markReceiptApplied(
        receipt.applicationId,
        receipt.id,
        window.now,
      );
      await expect(
        sql`UPDATE capability_reliability_safety_receipts SET status = 'pending', applied_at = NULL WHERE id = ${receipt.id}`,
      ).rejects.toThrow();
      await expect(
        sql`UPDATE capability_reliability_safety_receipts SET capability = 'other.capability' WHERE id = ${receipt.id}`,
      ).rejects.toThrow();
      expect(
        (
          await store.safetyReceipts(
            receipt.applicationId,
            receipt.capability,
            10,
          )
        ).find((row) => row.id === receipt.id),
      ).toMatchObject({ status: "applied", attemptCount: 1 });
    });
  });
}
