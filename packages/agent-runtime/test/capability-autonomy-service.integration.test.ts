import { MoneyMicrosSchema } from "@lantern/contracts";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import type {
  CapabilityActionPreview,
  CapabilityAutonomyPolicyBody,
} from "@lantern/contracts";
import {
  CapabilityAutonomyAuthorityError,
  CapabilityAutonomyNotFoundError,
  CapabilityAutonomyRequestConflictError,
  PostgresCapabilityAutonomyStore,
  PostgresEvidenceStore,
} from "@lantern/db";
import type { AuditRecorderEvent } from "@lantern/observability";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { canonicalSha256 } from "@lantern/core";
import type { Evidence } from "@lantern/company-model";
import { CapabilityAutonomyService } from "../src/capability-autonomy-service.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("capability autonomy service PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_autonomy_service_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "10000000-0000-4000-8000-000000000015";
  const otherCompanyId = "10000000-0000-4000-8000-000000000016";
  const applicationId = "20000000-0000-4000-8000-000000000015";
  const otherApplicationId = "20000000-0000-4000-8000-000000000016";
  const human = { kind: "human", id: "operator-1" } as const;
  const agent = { kind: "agent", id: "growth-analyst" } as const;
  const evidenceId = "66666666-6666-4666-8666-666666666666";
  const oldEvidenceId = "77777777-7777-4777-8777-777777777777";
  let setup: ReturnType<typeof postgres>;
  let sql: ReturnType<typeof postgres>;
  let service: CapabilityAutonomyService;
  const audits: AuditRecorderEvent[] = [];
  let emergencyStop: () => Promise<boolean> = async () => false;

  const body = (
    overrides: Partial<CapabilityAutonomyPolicyBody> = {},
  ): CapabilityAutonomyPolicyBody => ({
    capability: "social.publish",
    actionType: "mastodon_post",
    autonomyLevel: "low_risk_execute",
    maxRiskClass: 1,
    reversibleOnly: true,
    permittedAudienceClasses: ["existing_users"],
    maxAudienceSize: null,
    timeWindows: null,
    maxSpendPerActionMicros: MoneyMicrosSchema.parse("0"),
    rollingSpendCeiling: null,
    evidence: { minimumCount: 1, maxAgeSeconds: 3600 },
    effectiveFrom: "2026-01-01T00:00:00.000Z",
    expiresAt: "2027-01-01T00:00:00.000Z",
    ...overrides,
  });

  const proposal = (
    overrides: Partial<CapabilityActionPreview> = {},
  ): CapabilityActionPreview => ({
    capability: "social.publish",
    actionType: "mastodon_post",
    impactClass: "external_mutation",
    riskClass: 1,
    reversible: true,
    proposedSpendMicros: MoneyMicrosSchema.parse("0"),
    audienceClass: "existing_users",
    evidence: [{ id: evidenceId }],
    ...overrides,
  });

  function evidence(id: string, overrides: Partial<Evidence> = {}): Evidence {
    const content = { kind: "source_claim", text: "Untrusted source claim" };
    return {
      id,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      source: "fixture",
      createdAt: "2026-06-01T11:00:00.000Z",
      createdBy: { kind: "service", id: "fixture" },
      traceId: randomUUID(),
      causationId: null,
      correlationId: null,
      provenance: [],
      observedAt: "2026-06-01T11:30:00.000Z",
      content,
      contentSha256: canonicalSha256(content),
      confidence: 1,
      sensitivity: "public",
      artifactId: null,
      expiresAt: null,
      ...overrides,
    };
  }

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
      VALUES (${companyId}, 'autonomy-service', 'Autonomy Service', 'active'),
        (${otherCompanyId}, 'autonomy-service-other', 'Other company', 'active')
    `;
    await setup`
      INSERT INTO applications (
        id, company_id, slug, name, status, default_monthly_budget_micros
      ) VALUES
        (${applicationId}, ${companyId}, 'autonomy-service-app', 'App', 'active', 1000000),
        (${otherApplicationId}, ${companyId}, 'autonomy-service-other', 'Other', 'active', 1000000)
    `;
    await setup`
      INSERT INTO application_controls (application_id, external_actions_enabled)
      VALUES (${applicationId}, true), (${otherApplicationId}, true)
    `;
    sql = postgres(databaseUrl, {
      max: 4,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
    for (const [id, observedAt] of [
      [evidenceId, "2026-06-01T11:30:00.000Z"],
      [oldEvidenceId, "2026-02-28T23:30:00.000Z"],
    ])
      await new PostgresEvidenceStore(sql).record(
        evidence(id!, { observedAt: observedAt! }),
      );
    service = new CapabilityAutonomyService(
      new PostgresCapabilityAutonomyStore(sql),
      async (event) => {
        audits.push(event);
      },
      () => emergencyStop(),
      () => new Date("2026-06-01T12:00:00.000Z"),
    );
  });

  afterAll(async () => {
    await sql.end();
    await setup.unsafe(`DROP SCHEMA IF EXISTS ${quote(schema)} CASCADE`);
    await setup.end();
  });

  describe("capability autonomy service PostgreSQL integration", () => {
    it("resolves uppercase UUIDs through the real store and preview boundary", async () => {
      const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      await new PostgresEvidenceStore(sql).record(evidence(id));
      const context = await new PostgresCapabilityAutonomyStore(
        sql,
      ).evaluationContext(applicationId, "social.publish", "case_post", {
        asOf: "2026-06-01T12:00:00.000Z",
        evidenceIds: [id.toUpperCase()],
      });
      expect(context?.evidenceSnapshot).toMatchObject({
        references: [{ id }],
        unavailableIds: [],
      });
      expect(
        (
          await service.preview(
            applicationId,
            proposal({
              actionType: "case_post",
              evidence: [{ id: id.toUpperCase() }],
            }),
          )
        ).constraints.evidenceHydration,
      ).toMatchObject({ resolvedCount: 1, unavailableIds: [] });
    });
    it("fails closed on corrupt canonical evidence rather than granting a preview", async () => {
      const id = randomUUID();
      await sql`INSERT INTO evidence_records
        (application_id, id, company_id, source, observed_at, content, content_sha256,
          confidence, sensitivity, trace_id, created_by_kind, created_by_id, created_at)
        VALUES (${applicationId}, ${id}, ${companyId}, 'corrupt-fixture', '2026-06-01T11:30:00Z', '{}',
          ${"a".repeat(64)}, 1, 'public', ${randomUUID()}, 'service', 'fixture', '2026-06-01T11:00:00Z')`;
      await expect(
        service.preview(applicationId, proposal({ evidence: [{ id }] })),
      ).rejects.toThrow("Canonical autonomy evidence digest mismatch");
    });
    it("hydrates the same canonical evidence for preview and draft simulation without writes", async () => {
      const store = new PostgresCapabilityAutonomyStore(sql);
      const created = await service.createDraft(
        applicationId,
        {
          requestId: randomUUID(),
          policy: body({ actionType: "evidence_post" }),
          reason: "Evidence seam",
        },
        human,
      );
      const requested = proposal({ actionType: "evidence_post" });
      const [{ count: before } = { count: "" }] = await sql<
        { count: string }[]
      >`SELECT count(*)::text AS count FROM company_events`;
      const preview = await service.preview(applicationId, requested);
      const result = await service.simulateDraft(
        applicationId,
        created.revision.id,
        {
          requestId: randomUUID(),
          expectedPolicySha256: created.revision.policySha256,
          proposal: requested,
        },
        human,
      );
      expect(result.draftEvaluation.disposition).toBe(
        "authorize_without_approval",
      );
      expect(result.proposal.evidence).toEqual([
        { id: evidenceId, observedAt: "2026-06-01T11:30:00.000Z" },
      ]);
      expect(result.evidenceSnapshot).toMatchObject({
        available: true,
        references: [
          { id: evidenceId, contentSha256: evidence(evidenceId).contentSha256 },
        ],
        unavailableIds: [],
      });
      expect(result.currentEvaluation.constraints.evidenceHydration).toEqual(
        preview.constraints.evidenceHydration,
      );
      expect(JSON.stringify(result)).not.toContain("Untrusted source claim");
      expect(
        await store.getRevision(applicationId, created.revision.id),
      ).toMatchObject({ status: "draft" });
      const [{ count: after } = { count: "" }] = await sql<
        { count: string }[]
      >`SELECT count(*)::text AS count FROM company_events`;
      expect(after).toBe(before);
      expect(result.limitations.dispatchPermissionGranted).toBe(false);
    });

    it.each([
      { name: "missing", overrides: null },
      { name: "foreign", overrides: { applicationId: otherApplicationId } },
      { name: "wrong company", overrides: { companyId: otherCompanyId } },
      { name: "internal", overrides: { sensitivity: "internal" } },
      { name: "confidential", overrides: { sensitivity: "confidential" } },
      { name: "restricted", overrides: { sensitivity: "restricted" } },
      { name: "expired", overrides: { expiresAt: "2026-06-01T12:00:00.000Z" } },
      { name: "future", overrides: { observedAt: "2026-06-01T12:00:00.001Z" } },
      {
        name: "not yet recorded",
        overrides: { createdAt: "2026-06-01T12:00:00.001Z" },
      },
    ] as { name: string; overrides: Partial<Evidence> | null }[])(
      "refuses $name references with identical safe diagnostics",
      async ({ overrides }) => {
        const id = randomUUID();
        if (overrides)
          await new PostgresEvidenceStore(sql).record(evidence(id, overrides));
        const context = await new PostgresCapabilityAutonomyStore(
          sql,
        ).evaluationContext(applicationId, "social.publish", "evidence_post", {
          asOf: "2026-06-01T12:00:00.000Z",
          evidenceIds: [evidenceId, id],
        });
        expect(context?.evidenceSnapshot).toMatchObject({
          references: [{ id: evidenceId }],
          unavailableIds: [id],
        });
        const result = await service.preview(
          applicationId,
          proposal({ actionType: "evidence_post", evidence: [{ id }] }),
        );
        expect(result.disposition).toBe("deny");
        expect(result.reasons).toContain("evidence_reference_unavailable");
        expect(result.constraints.evidenceHydration).toMatchObject({
          resolvedCount: 0,
          unavailableIds: [id],
          dispatchPermissionGranted: false,
        });
        expect(JSON.stringify(result)).not.toContain("Untrusted source claim");
      },
    );
    it("drafts, activates and previews through the one application service", async () => {
      const auditStart = audits.length;
      expect(await service.preview(applicationId, proposal())).toMatchObject({
        disposition: "deny",
        reasons: ["policy_missing"],
      });

      const draftRequest = {
        requestId: randomUUID(),
        policy: body(),
        reason: "Ten clean weeks of reviewed posts",
      };
      const drafted = await service.createDraft(
        applicationId,
        draftRequest,
        agent,
      );
      expect(drafted.replayed).toBe(false);
      const replay = await service.createDraft(
        applicationId,
        draftRequest,
        agent,
      );
      expect(replay).toEqual({ revision: drafted.revision, replayed: true });
      await expect(
        service.createDraft(
          applicationId,
          { ...draftRequest, reason: "different reason" },
          agent,
        ),
      ).rejects.toBeInstanceOf(CapabilityAutonomyRequestConflictError);
      // A different actor reusing the request id is different content too.
      await expect(
        service.createDraft(applicationId, draftRequest, human),
      ).rejects.toBeInstanceOf(CapabilityAutonomyRequestConflictError);

      const activation = {
        requestId: randomUUID(),
        expectedActiveRevisionId: null,
        reason: "Reviewed scorecard",
      };
      await expect(
        service.activate(applicationId, drafted.revision.id, activation, agent),
      ).rejects.toBeInstanceOf(CapabilityAutonomyAuthorityError);
      const activated = await service.activate(
        applicationId,
        drafted.revision.id,
        activation,
        human,
      );
      expect(activated.revision.status).toBe("active");
      expect(
        await service.activate(
          applicationId,
          drafted.revision.id,
          activation,
          human,
        ),
      ).toEqual({ ...activated, replayed: true });

      const evaluation = await service.preview(applicationId, proposal());
      expect(evaluation).toEqual({
        disposition: "authorize_without_approval",
        reasons: ["within_policy"],
        policyRevisionId: drafted.revision.id,
        policySha256: drafted.revision.policySha256,
        constraints: expect.any(Object) as unknown,
      });
      // The other application has no policy of its own.
      expect(
        (await service.preview(otherApplicationId, proposal())).reasons,
      ).toEqual(["policy_missing", "evidence_reference_unavailable"]);

      expect(
        await service.current(applicationId, "social.publish", "mastodon_post"),
      ).toEqual({ activeRevision: activated.revision, killControl: null });
      expect(
        (
          await service.history(
            applicationId,
            "social.publish",
            "mastodon_post",
            10,
          )
        ).map((revision) => revision.id),
      ).toEqual([drafted.revision.id]);

      expect(
        audits
          .slice(auditStart)
          .map((event) => [event.eventType, event.actor?.kind]),
      ).toEqual([
        ["capability_autonomy.draft_created", "agent"],
        ["capability_autonomy.draft_created", "agent"],
        ["capability_autonomy.revision_activated", "human"],
        ["capability_autonomy.revision_activated", "human"],
      ]);
      expect(audits[auditStart + 2]?.metadata).toMatchObject({
        revisionId: drafted.revision.id,
        authorityIncreases: ["no_active_revision"],
        replayed: false,
      });
    });

    it("stops new effects at once on emergency stop, kill and retirement", async () => {
      emergencyStop = async () => true;
      expect(
        (await service.preview(applicationId, proposal())).reasons,
      ).toEqual(["platform_emergency_stop"]);
      emergencyStop = async () => {
        throw new Error("control plane unavailable");
      };
      await expect(service.preview(applicationId, proposal())).rejects.toThrow(
        "control plane unavailable",
      );
      emergencyStop = async () => false;

      const killed = await service.setKill(
        applicationId,
        "social.publish",
        { requestId: randomUUID(), killed: true, reason: "complaints" },
        agent,
      );
      expect(await service.preview(applicationId, proposal())).toMatchObject({
        disposition: "deny",
        reasons: ["capability_killed"],
      });
      expect(audits.at(-1)).toMatchObject({
        eventType: "capability_autonomy.capability_killed",
        level: "warn",
        actor: agent,
        metadata: { killed: true, reason: "complaints" },
      });
      await service.setKill(
        applicationId,
        "social.publish",
        {
          requestId: randomUUID(),
          killed: false,
          reason: "resolved",
          expectedKillRequestId: killed.control.requestId,
        },
        human,
      );
      expect(
        (await service.preview(applicationId, proposal())).disposition,
      ).toBe("authorize_without_approval");

      const { activeRevision } = await service.current(
        applicationId,
        "social.publish",
        "mastodon_post",
      );
      expect(
        await service.retire(
          applicationId,
          activeRevision!.id,
          { requestId: randomUUID(), reason: "incident" },
          agent,
        ),
      ).toMatchObject({
        revision: { status: "retired" },
        previousStatus: "active",
        replayed: false,
      });
      expect(
        (await service.preview(applicationId, proposal())).reasons,
      ).toEqual(["policy_missing"]);
    });

    it("evaluates previews at server time, not the caller's clock", async () => {
      const drafted = await service.createDraft(
        applicationId,
        {
          requestId: randomUUID(),
          policy: body({ actionType: "clock_post" }),
          reason: "clock",
        },
        human,
      );
      await service.activate(
        applicationId,
        drafted.revision.id,
        {
          requestId: randomUUID(),
          expectedActiveRevisionId: null,
          reason: "clock",
        },
        human,
      );
      // A caller cannot pick a moment when stale evidence looked fresh.
      const stale = proposal({
        actionType: "clock_post",
        evidence: [{ id: oldEvidenceId }],
      });
      await expect(
        service.preview(applicationId, {
          ...stale,
          requestedAt: "2026-03-01T00:00:00.000Z",
        } as CapabilityActionPreview),
      ).rejects.toThrow();
      const evaluation = await service.preview(applicationId, stale);
      expect(evaluation.reasons).toEqual(["evidence_stale"]);
      expect(evaluation.constraints.effective).toHaveProperty(
        "requestedAt",
        "2026-06-01T12:00:00.000Z",
      );
      await expect(
        service.history(applicationId, "social.publish", "clock_post", 0),
      ).rejects.toThrow();
      await expect(
        service.history(applicationId, "social.publish", "clock_post", 201),
      ).rejects.toThrow();
    });

    it("reports unknown applications and revisions as not found", async () => {
      const missing = "20000000-0000-4000-8000-00000000dead";
      await expect(service.preview(missing, proposal())).rejects.toBeInstanceOf(
        CapabilityAutonomyNotFoundError,
      );
      await expect(
        service.history(missing, "social.publish", "mastodon_post", 10),
      ).rejects.toBeInstanceOf(CapabilityAutonomyNotFoundError);
      await expect(
        service.getRevision(applicationId, randomUUID()),
      ).rejects.toBeInstanceOf(CapabilityAutonomyNotFoundError);
    });
    it("keeps persisted bounded-spend policies denied without authoritative rolling accounting", async () => {
      const capability = "rolling.spend.test";
      const actionType = "spending_action";
      const saved = await service.createDraft(
        applicationId,
        {
          requestId: randomUUID(),
          policy: body({
            capability,
            actionType,
            autonomyLevel: "bounded_spend",
            maxSpendPerActionMicros: MoneyMicrosSchema.parse("10"),
            rollingSpendCeiling: {
              ceilingMicros: MoneyMicrosSchema.parse("100"),
              periodDays: 30,
            },
          }),
          reason: "Verify fail-closed rolling accounting",
        },
        human,
      );
      const proposed = proposal({
        capability,
        actionType,
        proposedSpendMicros: MoneyMicrosSchema.parse("1"),
      });
      const before =
        await sql`SELECT count(*)::int AS count FROM budget_reservations WHERE application_id = ${applicationId}`;
      const simulation = await service.simulateDraft(
        applicationId,
        saved.revision.id,
        {
          requestId: randomUUID(),
          expectedPolicySha256: saved.revision.policySha256,
          proposal: proposed,
        },
        human,
      );
      expect(simulation.draftEvaluation).toMatchObject({
        disposition: "deny",
        reasons: ["rolling_spend_unavailable"],
      });
      await service.activate(
        applicationId,
        saved.revision.id,
        {
          requestId: randomUUID(),
          expectedActiveRevisionId: null,
          reason: "Test policy activation, not dispatch",
        },
        human,
      );
      const auditCount = audits.length;
      const result = await service.preview(applicationId, proposed);
      expect(result).toMatchObject({
        disposition: "deny",
        reasons: ["rolling_spend_unavailable"],
        policyRevisionId: saved.revision.id,
        policySha256: saved.revision.policySha256,
      });
      expect(result.constraints).toMatchObject({
        spendMicros: {
          rollingSpend: { status: "unavailable", snapshot: null },
        },
      });
      expect(audits).toHaveLength(auditCount);
      expect(
        await sql`SELECT count(*)::int AS count FROM budget_reservations WHERE application_id = ${applicationId}`,
      ).toEqual(before);
      expect(
        (await service.getRevision(applicationId, saved.revision.id)).status,
      ).toBe("active");
    });
  });
}
