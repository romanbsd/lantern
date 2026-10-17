import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import type { CapabilityReliabilityConfigBody } from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
import {
  PostgresCapabilityAutonomyStore,
  PostgresCapabilityReliabilityStore,
  PostgresOperationalAlertStore,
} from "@lantern/db";
import { createLogger, type AuditRecorderEvent } from "@lantern/observability";
import postgres from "postgres";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import {
  CapabilityAutonomyService,
  CapabilityReliabilityService,
  CapabilityReliabilitySafetyProjector,
} from "../src/index.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("capability reliability production path", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_reliability_path_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "10000000-0000-4000-8000-000000000041";
  const applicationId = "20000000-0000-4000-8000-000000000041";
  const otherApplicationId = "20000000-0000-4000-8000-000000000042";
  const chatwoot = "support.chatwoot.human_assist";
  const mastodon = "social.publication.publish.mastodon";
  const human = { kind: "human", id: "operator-1" } as const;
  let setup: ReturnType<typeof postgres>;
  let sql: ReturnType<typeof postgres>;
  let alertStore: PostgresOperationalAlertStore;
  let reliabilityStore: PostgresCapabilityReliabilityStore;
  let autonomy: CapabilityAutonomyService;
  let reliability: CapabilityReliabilityService;
  let projector: CapabilityReliabilitySafetyProjector;
  let failKills = 0;
  let clockOffsetMs = 0;
  const audits: AuditRecorderEvent[] = [];
  const logger = createLogger({ service: "reliability-test", level: "silent" });
  const audit = async (event: AuditRecorderEvent) => {
    audits.push(event);
  };

  const body = (
    overrides: Partial<CapabilityReliabilityConfigBody> = {},
  ): CapabilityReliabilityConfigBody => ({
    capability: chatwoot,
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

  const configure = (
    application: string,
    config: CapabilityReliabilityConfigBody,
  ) =>
    reliability.createConfig(
      application,
      {
        requestId: randomUUID(),
        expectedActiveConfigId: null,
        config,
        reason: "thresholds",
      },
      human,
    );

  const raiseAlert = (input: {
    application: string | null;
    severity: "error" | "critical";
    details: Record<string, unknown>;
    fingerprint?: string;
    observedAt?: string;
  }) => {
    const fingerprint = input.fingerprint ?? `test:${randomUUID()}`;
    return alertStore
      .raise({
        fingerprint,
        kind: "external_action.reconciliation_required",
        severity: input.severity,
        message: "Outcome unknown",
        ...(input.application ? { applicationId: input.application } : {}),
        details: input.details,
      })
      .then(async () => {
        // Scoring scenarios describe an incident before a declared cutoff.
        // Do not depend on PostgreSQL clock_timestamp() beating a host Date
        // sampled immediately after the insert (or on its microsecond phase).
        const observedAt = input.observedAt ?? minutesAgo(1);
        await sql`
          UPDATE operational_alerts
          SET first_seen_at = LEAST(first_seen_at, ${observedAt}::timestamptz),
              last_seen_at = ${observedAt}::timestamptz
          WHERE fingerprint = ${fingerprint}
        `;
        return fingerprint;
      });
  };

  const killControl = async (application: string, capability: string) =>
    (await autonomy.current(application, capability, "any")).killControl;

  const minutesAgo = (minutes: number) =>
    new Date(Date.now() - minutes * 60_000).toISOString();

  beforeAll(async () => {
    setup = postgres(databaseUrl, { max: 1, prepare: false });
    await setup.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await setup.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await setup.unsafe("SELECT pg_advisory_lock(724651989)");
    try {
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
      await setup.unsafe(migrations);
    } finally {
      await setup.unsafe("SELECT pg_advisory_unlock(724651989)");
    }
    await setup`
      INSERT INTO companies (id, slug, name, status)
      VALUES (${companyId}, 'reliability-path', 'Reliability Path', 'active')
    `;
    await setup`
      INSERT INTO applications (
        id, company_id, slug, name, status, default_monthly_budget_micros
      ) VALUES
        (${applicationId}, ${companyId}, 'reliability-path-app', 'Path App', 'active', 1000000),
        (${otherApplicationId}, ${companyId}, 'reliability-path-other', 'Path Other', 'active', 1000000)
    `;
    await setup`
      INSERT INTO application_controls (application_id, external_actions_enabled)
      VALUES (${applicationId}, true), (${otherApplicationId}, true)
    `;
    sql = postgres(databaseUrl, {
      max: 6,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
    alertStore = new PostgresOperationalAlertStore(sql);
    reliabilityStore = new PostgresCapabilityReliabilityStore(sql);
    autonomy = new CapabilityAutonomyService(
      new PostgresCapabilityAutonomyStore(sql),
      audit,
      () => Promise.resolve(true),
    );
    reliability = new CapabilityReliabilityService(
      reliabilityStore,
      autonomy,
      audit,
    );
    // Kill failures are injected in front of the real seam.
    const flakyAutonomy = {
      setKill: (...args: Parameters<CapabilityAutonomyService["setKill"]>) => {
        if (failKills > 0) {
          failKills -= 1;
          return Promise.reject(new Error("autonomy store unavailable"));
        }
        return autonomy.setKill(...args);
      },
    };
    projector = new CapabilityReliabilitySafetyProjector(
      reliabilityStore,
      flakyAutonomy,
      reliability,
      alertStore,
      audit,
      logger,
      { pollIntervalMs: 60_000 },
      () => new Date(Date.now() + clockOffsetMs),
    );
  });

  afterAll(async () => {
    await sql.end();
    await setup.unsafe(`DROP SCHEMA IF EXISTS ${quote(schema)} CASCADE`);
    await setup.end();
  });

  afterEach(() => vi.useRealTimers());

  describe("capability reliability production path", () => {
    it.each([
      ["before", "2026-06-01T23:59:59.999999Z", 1],
      ["equal", "2026-06-02T00:00:00.000000Z", 0],
      ["after", "2026-06-02T00:00:00.000001Z", 0],
    ] as const)(
      "keeps an incident %s the cutoff in the correct historical window",
      async (_boundary, observedAt, included) => {
        const scopedApplicationId = randomUUID();
        await sql`
          INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
          VALUES (${scopedApplicationId}, ${companyId}, ${`boundary-${scopedApplicationId}`}, 'Boundary fixture', 'active', 1000000)
        `;
        await configure(scopedApplicationId, body());
        await raiseAlert({
          application: scopedApplicationId,
          severity: "critical",
          details: { capability: chatwoot },
          observedAt,
        });
        const request = {
          capability: chatwoot,
          actionType: "private_note",
          cutoff: "2026-06-02T00:00:00.000Z",
        };
        const first = await reliability.recompute(
          scopedApplicationId,
          request,
          human,
        );
        expect(first.scorecard.evaluation.sampleCounts.criticalIncidents).toBe(
          included,
        );
        expect(first.scorecard.evaluation.recommendation).toBe(
          included ? "downgrade" : "hold",
        );
        const later = await reliability.recompute(
          scopedApplicationId,
          {
            ...request,
            cutoff: "2026-06-02T00:00:00.001Z",
          },
          human,
        );
        expect(later.scorecard.evaluation.sampleCounts.criticalIncidents).toBe(
          1,
        );
        expect(later.scorecard.evaluation.recommendation).toBe("downgrade");
        // Replaying an older cutoff never substitutes the later scorecard.
        expect(
          await reliability.recompute(scopedApplicationId, request, human),
        ).toEqual({
          scorecard: first.scorecard,
          created: false,
        });
      },
    );

    it("kills exactly the attributed capability once and scores it", async () => {
      await configure(applicationId, body());
      // Reproduce the fast-caller/DB-clock boundary deterministically. The
      // scenario's incident must precede its scoring cutoff even if Date does
      // not advance while PostgreSQL persists it. Only Date is faked; I/O and
      // timers remain real, with unconditional cleanup above.
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() - 1000 });
      await raiseAlert({
        application: applicationId,
        severity: "critical",
        details: { capability: chatwoot, externalActionId: randomUUID() },
      });
      expect(await projector.drain()).toEqual({
        detected: 1,
        applied: 1,
        failed: 0,
      });

      const killed = await killControl(applicationId, chatwoot);
      expect(killed).toMatchObject({
        killed: true,
        actor: { kind: "service", id: "capability-reliability-safety" },
      });
      // Same capability elsewhere, and other capabilities here, stay untouched.
      expect(await killControl(otherApplicationId, chatwoot)).toBeNull();
      expect(await killControl(applicationId, mastodon)).toBeNull();
      expect(audits.map((event) => event.eventType)).toEqual(
        expect.arrayContaining([
          "capability_autonomy.capability_killed",
          "capability_reliability.safety_downgrade_applied",
          "capability_reliability.scorecard_computed",
        ]),
      );
      const scorecard = await reliability.current(
        applicationId,
        chatwoot,
        "private_note",
      );
      expect(scorecard).toMatchObject({
        trigger: "safety_receipt",
        evaluation: { recommendation: "downgrade" },
      });
      expect(scorecard?.evaluation.reasons).toContain("critical_incident");

      // Duplicate polls neither re-detect nor re-kill.
      expect(await projector.drain()).toEqual({
        detected: 0,
        applied: 0,
        failed: 0,
      });
      expect(await killControl(applicationId, chatwoot)).toEqual(killed);
    });

    it("never re-enables on alert resolution and respects a human re-enable", async () => {
      const fingerprint = await raiseAlert({
        application: otherApplicationId,
        severity: "critical",
        details: { capability: mastodon },
      });
      await projector.drain();
      expect((await killControl(otherApplicationId, mastodon))?.killed).toBe(
        true,
      );

      await alertStore.resolve(fingerprint);
      await projector.drain();
      expect((await killControl(otherApplicationId, mastodon))?.killed).toBe(
        true,
      );

      await autonomy.setKill(
        otherApplicationId,
        mastodon,
        {
          requestId: randomUUID(),
          killed: false,
          reason: "Root cause fixed",
          expectedKillRequestId:
            (await killControl(otherApplicationId, mastodon))?.requestId ??
            null,
        },
        human,
      );
      await projector.drain();
      expect((await killControl(otherApplicationId, mastodon))?.killed).toBe(
        false,
      );

      // A new occurrence is a new incident and kills again.
      await raiseAlert({
        application: otherApplicationId,
        severity: "critical",
        details: { capability: mastodon },
        fingerprint,
      });
      expect(await projector.drain()).toMatchObject({
        detected: 1,
        applied: 1,
      });
      expect((await killControl(otherApplicationId, mastodon))?.killed).toBe(
        true,
      );
    });

    it("does not kill below the critical threshold or on an unattributable alert", async () => {
      const capability = "store_listing.publish.google_play";
      await raiseAlert({
        application: applicationId,
        severity: "error",
        details: { capability },
      });
      const missing = await raiseAlert({
        application: applicationId,
        severity: "critical",
        details: {},
      });
      const noApplication = await raiseAlert({
        application: null,
        severity: "critical",
        details: { capability },
      });
      expect(await projector.drain()).toEqual({
        detected: 0,
        applied: 0,
        failed: 0,
      });
      expect(await killControl(applicationId, capability)).toBeNull();

      const reported = await sql<
        { details: { sourceAlertId: string }; application_id: string | null }[]
      >`
        SELECT details, application_id FROM operational_alerts
        WHERE kind = 'capability_reliability.incident_unclassified'
      `;
      const sources = await sql<{ id: string; fingerprint: string }[]>`
        SELECT id, fingerprint FROM operational_alerts
        WHERE fingerprint IN (${missing}, ${noApplication})
      `;
      expect(reported.map((row) => row.details.sourceAlertId).sort()).toEqual(
        sources.map((row) => row.id).sort(),
      );
      // Reported once, not on every poll.
      await projector.drain();
      expect(
        await sql`SELECT 1 FROM operational_alerts WHERE kind = 'capability_reliability.incident_unclassified'`,
      ).toHaveLength(2);
    });

    it("retries a failed kill with backoff and applies it exactly once", async () => {
      const capability = "release.submit.google_play";
      const errorSpy = vi.spyOn(logger, "error");
      failKills = 1;
      await raiseAlert({
        application: applicationId,
        severity: "critical",
        details: { capability },
      });
      expect(await projector.drain()).toEqual({
        detected: 1,
        applied: 0,
        failed: 1,
      });
      expect(await killControl(applicationId, capability)).toBeNull();
      expect(errorSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: "capability_reliability.safety_kill_failed",
        }),
        expect.any(String),
      );
      const [pending] = await reliabilityStore.safetyReceipts(
        applicationId,
        capability,
        10,
      );
      expect(pending).toMatchObject({
        status: "pending",
        attemptCount: 1,
        lastErrorCode: "Error",
      });

      // Not due yet.
      expect(await projector.drain()).toEqual({
        detected: 0,
        applied: 0,
        failed: 0,
      });
      clockOffsetMs = 2_000;
      expect(await projector.drain()).toEqual({
        detected: 0,
        applied: 1,
        failed: 0,
      });
      clockOffsetMs = 0;
      expect((await killControl(applicationId, capability))?.requestId).toBe(
        pending?.killRequestId,
      );
      const [applied] = await reliabilityStore.safetyReceipts(
        applicationId,
        capability,
        10,
      );
      expect(applied).toMatchObject({ status: "applied", attemptCount: 2 });
    });

    it("promote decisions change no authority; accepted downgrades kill idempotently", async () => {
      // Promote: two evidenced, succeeded Chatwoot notes in the other app.
      const evidenceId = randomUUID();
      await sql`
        INSERT INTO evidence_records (
          application_id, id, company_id, source, observed_at, content,
          content_sha256, confidence, sensitivity, trace_id, created_by_kind,
          created_by_id
        ) VALUES (
          ${otherApplicationId}, ${evidenceId}, ${companyId}, 'reliability-test',
          ${minutesAgo(600)}, '{"metric":"crash"}', ${"e".repeat(64)}, 0.9,
          'internal', ${randomUUID()}, 'agent', 'analyst'
        )
      `;
      const providerState = {
        inboxId: "7",
        status: "open",
        labels: [],
        assigneeId: null,
        teamId: null,
      };
      for (const minutes of [300, 200])
        await sql`
          INSERT INTO external_actions (
            application_id, id, company_id, action_type, risk_class, request,
            idempotency_key, request_sha256, status, trace_id, created_at,
            completed_at
          ) VALUES (
            ${otherApplicationId}, ${randomUUID()}, ${companyId}, ${chatwoot}, 2,
            ${sql.json({
              provider: "chatwoot",
              apiRevision: "4.17.1",
              operation: "private_note",
              applicationId: otherApplicationId,
              connectionId: randomUUID(),
              endpointId: randomUUID(),
              accountIdentity:
                "https://chatwoot.example.com/api/v1/accounts/42",
              externalAccountId: "42",
              externalInboxId: "7",
              externalConversationId: "555",
              idempotencyKey: `path-idempotency-${String(minutes)}`,
              evidenceIds: [evidenceId],
              providerState,
              providerStateSha256: canonicalSha256(providerState),
              action: { operation: "private_note", content: "Investigated" },
            })},
            ${randomUUID()}, ${"c".repeat(64)}, 'succeeded', ${randomUUID()},
            ${minutesAgo(minutes)}, ${minutesAgo(minutes - 1)}
          )
        `;
      await configure(otherApplicationId, body());
      const { scorecard: promote } = await reliability.recompute(
        otherApplicationId,
        {
          capability: chatwoot,
          actionType: "private_note",
          cutoff: minutesAgo(1),
        },
        human,
      );
      expect(promote.evaluation.reasons).toEqual(["all_thresholds_passed"]);
      await expect(
        reliability.recompute(
          otherApplicationId,
          {
            capability: chatwoot,
            actionType: "private_note",
            cutoff: "2999-01-01T00:00:00.000Z",
          },
          human,
        ),
      ).rejects.toMatchObject({ reason: "cutoff_in_future" });
      const before = await autonomy.current(
        otherApplicationId,
        chatwoot,
        "private_note",
      );
      const accepted = await reliability.recordDecision(
        otherApplicationId,
        {
          requestId: randomUUID(),
          scorecardId: promote.id,
          decision: "accept",
          applyKill: false,
          reason: "Looks earned",
        },
        human,
      );
      expect(accepted).toMatchObject({
        authorityChange: "none",
        killControl: null,
      });
      expect(
        await autonomy.current(otherApplicationId, chatwoot, "private_note"),
      ).toEqual(before);
      expect(before).toEqual({ activeRevision: null, killControl: null });

      // Downgrade: a serious (error) incident is scored but never auto-kills.
      await raiseAlert({
        application: otherApplicationId,
        severity: "error",
        details: { capability: chatwoot },
      });
      await projector.drain();
      expect(await killControl(otherApplicationId, chatwoot)).toBeNull();
      const { scorecard: downgrade } = await reliability.recompute(
        otherApplicationId,
        {
          capability: chatwoot,
          actionType: "private_note",
          cutoff: new Date().toISOString(),
        },
        human,
      );
      expect(downgrade.evaluation.recommendation).toBe("downgrade");

      const requestId = randomUUID();
      const input = {
        requestId,
        scorecardId: downgrade.id,
        decision: "accept" as const,
        applyKill: true,
        reason: "Incident open",
      };
      const killed = await reliability.recordDecision(
        otherApplicationId,
        input,
        human,
      );
      expect(killed).toMatchObject({
        authorityChange: "capability_killed",
        killControl: { killed: true, requestId: killed.decision.killRequestId },
        replayed: false,
      });
      const replay = await reliability.recordDecision(
        otherApplicationId,
        input,
        human,
      );
      expect(replay).toMatchObject({
        replayed: true,
        killControl: killed.killControl,
      });
      expect(
        audits.filter(
          (event) =>
            event.eventType === "capability_reliability.decision_recorded" &&
            event.applicationId === otherApplicationId,
        ),
      ).toHaveLength(3);
      // The other application's scorecard is invisible here.
      await expect(
        reliability.recordDecision(
          applicationId,
          { ...input, requestId: randomUUID() },
          human,
        ),
      ).rejects.toMatchObject({ name: "CapabilityReliabilityNotFoundError" });
    });
  });
}
