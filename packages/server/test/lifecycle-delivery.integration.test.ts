import { IntegrationConnectionIdSchema } from "@lantern/contracts";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  IdempotencyKeySchema,
  dittofeedAdapterRevision,
} from "@lantern/contracts";
import { lifecycleSelectionPolicySha256 } from "@lantern/core";
import {
  IntegrationConnectionStateError,
  PostgresApplicationStore,
  PostgresEvidenceStore,
  PostgresExternalActionStore,
  PostgresIntegrationConnectionStore,
  PostgresLifecycleDeliveryStore,
} from "@lantern/db";
import { ApprovalCommandService } from "../src/approval-command-service.js";
import { ExternalActionProposalService } from "../src/external-action-proposal-service.js";
import { LifecycleOpsCommandService } from "../src/lifecycle-ops-command-service.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("lifecycle delivery PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_lifecycle_delivery_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "faaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applications = {
    idempotency: "85555555-5555-4555-8555-555555555551",
    conflict: "85555555-5555-4555-8555-555555555552",
    state: "85555555-5555-4555-8555-555555555553",
    revision: "85555555-5555-4555-8555-555555555554",
    cross: "85555555-5555-4555-8555-555555555555",
    other: "86666666-6666-4666-8666-666666666666",
    release: "85555555-5555-4555-8555-555555555556",
  };
  let sql: ReturnType<typeof postgres>;
  let commands: {
    evaluateLifecycleAudienceDryRun: LifecycleOpsCommandService["evaluateLifecycleAudienceDryRun"];
    previewLifecycleDelivery: ExternalActionProposalService["previewLifecycleDelivery"];
    proposeLifecycleDelivery: ExternalActionProposalService["proposeLifecycleDelivery"];
    resolveExternalAction: ApprovalCommandService["resolveExternalAction"];
  };
  let connections: PostgresIntegrationConnectionStore;

  const noopStore = { list: async () => [] };

  function journey(
    connectionId: string,
    revision = 1,
    key = "onboarding-day-1",
  ) {
    return {
      journeyKey: key,
      revision,
      purpose: "onboarding" as const,
      channel: "email" as const,
      audience: {
        segmentKey: "eligible-users",
        segmentRevision: 1,
        criteriaSha256: "b".repeat(64),
      },
      consentPolicy: {
        purposeKey: "product-growth",
        legalBasis: "explicit_consent" as const,
        policyVersion: "1",
        policySha256: "c".repeat(64),
      },
      localePolicy: { primaryLocale: "en-US", allowedLocales: ["en-US"] },
      frequencyCap: { max: 3, windowHours: 168 },
      suppressionClasses: [
        "unsubscribed" as const,
        "complaint" as const,
        "hard_bounce" as const,
      ],
      measurement: {
        metricKey: "activation_rate",
        attributionWindowHours: 72,
        guardrailKeys: [],
        evidenceCutoffAt: "2030-09-10T00:00:00.000Z",
      },
      connectionId: IntegrationConnectionIdSchema.parse(connectionId),
    };
  }

  function dryRun(journeyDraft: ReturnType<typeof journey>, selected = 60) {
    return {
      providerSnapshotId: "d".repeat(64),
      observedAt: new Date().toISOString(),
      sourceSha256: "a".repeat(64),
      selectionPolicySha256: lifecycleSelectionPolicySha256(journeyDraft),
      totalCandidates: 100,
      selected,
      excluded: {
        noConsent: 10,
        suppressed: 10,
        frequencyCapped: 10,
        localeIneligible: 5,
        channelUnreachable: selected === 0 ? 55 : 5,
        other: 0,
      },
    };
  }

  async function createConnection(
    applicationId: string,
    options: { enabled?: boolean; health?: "healthy" | "unavailable" } = {},
  ) {
    const connection = await connections.create(
      applicationId,
      {
        scope: "application",
        provider: "dittofeed" as const,
        displayName: "Dittofeed",
        capabilities: ["lifecycle.engagement.dry_run", "lifecycle.delivery"],
        secretRef: "DITTOFEED_CREDENTIAL",
        grantedScopes: ["lifecycle.delivery.write"],
        accountIdentity: "acct-1",
        manifestRevision: dittofeedAdapterRevision,
        enabled: true,
      },
      "operator-1",
    );
    const health = options.health ?? "healthy";
    await connections.recordHealth(applicationId, connection.id, {
      status: health,
      code: health === "healthy" ? null : "unavailable",
      message: health === "healthy" ? null : "Provider unavailable",
      retryAt: null,
    });
    if (options.enabled === false) {
      await connections.setEnabled(applicationId, connection.id, false);
    }
    return IntegrationConnectionIdSchema.parse(connection.id);
  }

  async function approvedAudience(
    applicationId: string,
    connectionId: string,
    options: { key?: string; selected?: number } = {},
  ): Promise<string> {
    const journeyDraft = journey(connectionId, 1, options.key);
    const result = await commands.evaluateLifecycleAudienceDryRun(
      applicationId,
      {
        idempotencyKey: IdempotencyKeySchema.parse(
          `lifecycle-audience-${randomBytes(4).toString("hex")}`,
        ),
        journey: journeyDraft,
        dryRun: dryRun(journeyDraft, options.selected ?? 60),
      },
      "operator-1",
    );
    if (!result.evidenceId || !result.decision.ready) {
      throw new Error("audience evidence was not ready for the test fixture");
    }
    return result.evidenceId;
  }

  beforeAll(async () => {
    const setup = postgres(databaseUrl, { max: 1, prepare: false });
    await setup.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await setup.unsafe(`SET search_path TO ${quote(schema)}, public`);
    const source = readdirSync(new URL("../../db/migrations/", import.meta.url))
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort()
      .map((name) =>
        readFileSync(
          new URL(`../../db/migrations/${name}`, import.meta.url),
          "utf8",
        ),
      )
      .join("\n");
    await setup.unsafe(source);
    await setup`INSERT INTO companies (id, slug, name, status) VALUES (${companyId}, 'delivery-company', 'Delivery Company', 'active')`;
    for (const [key, id] of Object.entries(applications)) {
      const slug = `delivery-${key}`;
      await setup`
        INSERT INTO applications
          (id, company_id, slug, name, status, default_monthly_budget_micros)
        VALUES
          (${id}, ${companyId}, ${slug}, ${slug}, 'active', 1000000)
      `;
      await setup`
        INSERT INTO application_controls
          (application_id, external_actions_enabled, publishing_enabled)
        VALUES (${id}, true, true)
      `;
      await setup`
        INSERT INTO application_configurations (application_id, configuration)
        VALUES (${id}, ${setup.json({ productSummary: slug })})
      `;
    }
    sql = setup;

    const evidence = new PostgresEvidenceStore(sql);
    connections = new PostgresIntegrationConnectionStore(sql);
    const applicationStore = new PostgresApplicationStore(sql);
    const externalActions = new PostgresExternalActionStore(sql);
    const lifecycleDelivery = new PostgresLifecycleDeliveryStore(sql);
    const engagementEvidence = {
      record: evidence.record.bind(evidence),
      get: evidence.get.bind(evidence),
    };
    const audit = async () => undefined;
    const lifecycleOps = new LifecycleOpsCommandService(
      applicationStore,
      audit,
      connections,
      engagementEvidence,
    );
    const proposals = new ExternalActionProposalService(
      applicationStore,
      externalActions,
      audit,
      connections,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      lifecycleDelivery,
      engagementEvidence,
    );
    const approvals = new ApprovalCommandService(
      applicationStore,
      noopStore as never,
      externalActions,
      audit,
      undefined,
      undefined,
      lifecycleDelivery,
    );
    commands = {
      evaluateLifecycleAudienceDryRun: (applicationId, request, actorId) =>
        lifecycleOps.evaluateLifecycleAudienceDryRun(
          applicationId,
          request,
          actorId,
        ),
      previewLifecycleDelivery: (applicationId, request) =>
        proposals.previewLifecycleDelivery(applicationId, request),
      proposeLifecycleDelivery: (applicationId, request, actorId) =>
        proposals.proposeLifecycleDelivery(applicationId, request, actorId),
      resolveExternalAction: (applicationId, actionId, input, actorId) =>
        approvals.resolveExternalAction(
          applicationId,
          actionId,
          input,
          actorId,
        ),
    };
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end();
  });

  it("proposes a pending-approval action and is idempotent on retry", async () => {
    const applicationId = applications.idempotency;
    const connectionId = await createConnection(applicationId);
    const evidenceId = await approvedAudience(applicationId, connectionId);
    const request = {
      connectionId: IntegrationConnectionIdSchema.parse(connectionId),
      journey: journey(connectionId),
      audienceEvidenceId: evidenceId,
      idempotencyKey: IdempotencyKeySchema.parse("lifecycle-cmd-idem-000001"),
      command: { kind: "create_journey" as const },
    };

    const first = await commands.proposeLifecycleDelivery(
      applicationId,
      request,
      "operator-1",
    );
    const second = await commands.proposeLifecycleDelivery(
      applicationId,
      request,
      "operator-1",
    );

    expect(first.status).toBe("pending_approval");
    expect(first.capability).toBe("lifecycle.delivery");
    expect(second.id).toBe(first.id);

    // Approval does not establish the revision; only a successful provider
    // create does that, so no authoritative revision exists yet.
    await commands.resolveExternalAction(
      applicationId,
      first.id,
      { status: "approved" as const },
      "operator-1",
    );
    const revisions = await sql`
      SELECT id FROM lifecycle_journey_revisions
       WHERE application_id = ${applicationId}
         AND connection_id = ${connectionId}
    `;
    expect(revisions).toHaveLength(0);
  });

  it("rejects duplicate and conflicting delivery commands", async () => {
    const applicationId = applications.conflict;
    const connectionId = await createConnection(applicationId);
    const evidenceId = await approvedAudience(applicationId, connectionId, {
      key: "retention-week-1",
    });
    const journeyDraft = journey(connectionId, 1, "retention-week-1");
    const create = await commands.proposeLifecycleDelivery(
      applicationId,
      {
        connectionId: IntegrationConnectionIdSchema.parse(connectionId),
        journey: journeyDraft,
        audienceEvidenceId: evidenceId,
        idempotencyKey: IdempotencyKeySchema.parse(
          "lifecycle-cmd-conflict-0001",
        ),
        command: { kind: "create_journey" as const },
      },
      "operator-1",
    );
    await commands.resolveExternalAction(
      applicationId,
      create.id,
      { status: "approved" as const },
      "operator-1",
    );
    // Simulate the successful provider create that establishes the revision.
    await new PostgresLifecycleDeliveryStore(sql).recordRevision({
      applicationId,
      connectionId: IntegrationConnectionIdSchema.parse(connectionId),
      journeyKey: "retention-week-1",
      revision: 1,
      selectionPolicySha256: "c".repeat(64),
      audienceEvidenceId: evidenceId,
      journey: journeyDraft,
      requestId: `lifecycle-revision:${connectionId}:retention-week-1:1`,
      requestSha256: "d".repeat(64),
      createdBy: "operator-1",
    });

    const testSend = {
      connectionId: IntegrationConnectionIdSchema.parse(connectionId),
      journey: journeyDraft,
      audienceEvidenceId: evidenceId,
      command: {
        kind: "test_send" as const,
        templateKey: "welcome",
        testRecipientRef: "a1111111-1111-4111-8111-111111111111",
      },
    };
    await commands.proposeLifecycleDelivery(
      applicationId,
      {
        ...testSend,
        idempotencyKey: IdempotencyKeySchema.parse(
          "lifecycle-cmd-conflict-0002",
        ),
      },
      "operator-1",
    );

    // A duplicate of the same logical test send under a fresh key conflicts.
    await expect(
      commands.proposeLifecycleDelivery(
        applicationId,
        {
          ...testSend,
          idempotencyKey: IdempotencyKeySchema.parse(
            "lifecycle-cmd-conflict-0003",
          ),
        },
        "operator-1",
      ),
    ).rejects.toThrow(IntegrationConnectionStateError);

    // Reusing an idempotency key across different commands is rejected.
    await expect(
      commands.proposeLifecycleDelivery(
        applicationId,
        {
          ...testSend,
          idempotencyKey: IdempotencyKeySchema.parse(
            "lifecycle-cmd-conflict-0002",
          ),
          command: {
            kind: "schedule_cohort" as const,
            cohortKey: "d".repeat(64),
            cohortSize: 5,
            scheduledAt: new Date(
              Date.now() + 24 * 60 * 60 * 1_000,
            ).toISOString(),
          },
        },
        "operator-1",
      ),
    ).rejects.toThrow(IntegrationConnectionStateError);
  });

  it("releases the command claim when a proposal is rejected", async () => {
    const applicationId = applications.release;
    const connectionId = await createConnection(applicationId);
    const evidenceId = await approvedAudience(applicationId, connectionId, {
      key: "rejection-day-1",
    });
    const base = {
      connectionId: IntegrationConnectionIdSchema.parse(connectionId),
      journey: journey(connectionId, 1, "rejection-day-1"),
      audienceEvidenceId: evidenceId,
      command: { kind: "create_journey" as const },
    };
    const first = await commands.proposeLifecycleDelivery(
      applicationId,
      {
        ...base,
        idempotencyKey: IdempotencyKeySchema.parse(
          "lifecycle-cmd-reject-00001",
        ),
      },
      "operator-1",
    );
    await commands.resolveExternalAction(
      applicationId,
      first.id,
      { status: "rejected" as const, reason: "not now" },
      "operator-1",
    );
    const second = await commands.proposeLifecycleDelivery(
      applicationId,
      {
        ...base,
        idempotencyKey: IdempotencyKeySchema.parse(
          "lifecycle-cmd-reject-00002",
        ),
      },
      "operator-1",
    );
    expect(second.status).toBe("pending_approval");
    expect(second.id).not.toBe(first.id);
  });

  it("fails closed when the connection is disabled or degraded after approval", async () => {
    const applicationId = applications.state;
    const connectionId = await createConnection(applicationId);
    const evidenceId = await approvedAudience(applicationId, connectionId, {
      key: "activation-day-2",
    });
    const request = {
      connectionId: IntegrationConnectionIdSchema.parse(connectionId),
      journey: journey(connectionId, 1, "activation-day-2"),
      audienceEvidenceId: evidenceId,
      idempotencyKey: IdempotencyKeySchema.parse("lifecycle-cmd-state-000001"),
      command: { kind: "create_journey" as const },
    };

    await connections.setEnabled(applicationId, connectionId, false);
    const disabled = await commands.previewLifecycleDelivery(
      applicationId,
      request,
    );
    expect(disabled.ready).toBe(false);
    expect(disabled.issues.map((issue) => issue.code)).toContain(
      "connection.disabled",
    );

    await connections.setEnabled(applicationId, connectionId, true);
    await connections.recordHealth(applicationId, connectionId, {
      status: "unavailable" as const,
      code: "degraded",
      message: "Provider degraded",
      retryAt: null,
    });
    const degraded = await commands.previewLifecycleDelivery(
      applicationId,
      request,
    );
    expect(degraded.ready).toBe(false);
    expect(degraded.issues.map((issue) => issue.code)).toContain(
      "connection.not_healthy",
    );
  });

  it("treats a zero audience as no_data and an older revision as superseded", async () => {
    const applicationId = applications.revision;
    const connectionId = await createConnection(applicationId);
    const key = "winback-day-30";

    const empty = await commands.evaluateLifecycleAudienceDryRun(
      applicationId,
      {
        idempotencyKey: IdempotencyKeySchema.parse(
          "lifecycle-audience-empty-0001",
        ),
        journey: journey(connectionId, 1, key),
        dryRun: {
          ...dryRun(journey(connectionId, 1, key), 0),
          excluded: {
            noConsent: 40,
            suppressed: 20,
            frequencyCapped: 20,
            localeIneligible: 10,
            channelUnreachable: 10,
            other: 0,
          },
        },
      },
      "operator-1",
    );
    expect(empty.decision.ready).toBe(false);
    expect(empty.evidenceId).not.toBeNull();

    const noData = await commands.previewLifecycleDelivery(applicationId, {
      connectionId: IntegrationConnectionIdSchema.parse(connectionId),
      journey: journey(connectionId, 1, key),
      audienceEvidenceId: empty.evidenceId!,
      idempotencyKey: IdempotencyKeySchema.parse("lifecycle-cmd-nodata-0001"),
      command: { kind: "create_journey" as const },
    });
    expect(noData.ready).toBe(false);
    expect(noData.issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining([
        "audience.evidence_not_ready",
        "audience.no_data",
      ]),
    );

    const revision1Evidence = await commands.evaluateLifecycleAudienceDryRun(
      applicationId,
      {
        idempotencyKey: IdempotencyKeySchema.parse(
          "lifecycle-audience-rev1-00001",
        ),
        journey: journey(connectionId, 1, key),
        dryRun: dryRun(journey(connectionId, 1, key)),
      },
      "operator-1",
    );
    await commands.proposeLifecycleDelivery(
      applicationId,
      {
        connectionId: IntegrationConnectionIdSchema.parse(connectionId),
        journey: journey(connectionId, 1, key),
        audienceEvidenceId: revision1Evidence.evidenceId!,
        idempotencyKey: IdempotencyKeySchema.parse("lifecycle-cmd-rev1-000001"),
        command: { kind: "create_journey" as const },
      },
      "operator-1",
    );

    const revision2Evidence = await commands.evaluateLifecycleAudienceDryRun(
      applicationId,
      {
        idempotencyKey: IdempotencyKeySchema.parse(
          "lifecycle-audience-rev2-00001",
        ),
        journey: journey(connectionId, 2, key),
        dryRun: dryRun(journey(connectionId, 2, key)),
      },
      "operator-1",
    );
    const revision2Action = await commands.proposeLifecycleDelivery(
      applicationId,
      {
        connectionId: IntegrationConnectionIdSchema.parse(connectionId),
        journey: journey(connectionId, 2, key),
        audienceEvidenceId: revision2Evidence.evidenceId!,
        idempotencyKey: IdempotencyKeySchema.parse("lifecycle-cmd-rev2-000001"),
        command: { kind: "create_journey" as const },
      },
      "operator-1",
    );
    // Only an approved newer revision supersedes the older approved revision.
    await commands.resolveExternalAction(
      applicationId,
      revision2Action.id,
      { status: "approved" as const },
      "operator-1",
    );

    const stale = await commands.previewLifecycleDelivery(applicationId, {
      connectionId: IntegrationConnectionIdSchema.parse(connectionId),
      journey: journey(connectionId, 1, key),
      audienceEvidenceId: revision1Evidence.evidenceId!,
      idempotencyKey: IdempotencyKeySchema.parse("lifecycle-cmd-stale-00001"),
      command: {
        kind: "pause_journey" as const,
      },
    });
    expect(stale.ready).toBe(false);
    expect(stale.issues.map((issue) => issue.code)).toContain(
      "journey.not_current",
    );
  });

  it("treats audience evidence from another application as missing", async () => {
    const applicationId = applications.cross;
    const otherApplicationId = applications.other;
    const connectionId = await createConnection(applicationId);
    const otherConnectionId = IntegrationConnectionIdSchema.parse(
      await createConnection(otherApplicationId),
    );
    const audienceEvidence = await approvedAudience(
      otherApplicationId,
      otherConnectionId,
    );

    const preview = await commands.previewLifecycleDelivery(applicationId, {
      connectionId: IntegrationConnectionIdSchema.parse(connectionId),
      journey: journey(connectionId),
      audienceEvidenceId: audienceEvidence,
      idempotencyKey: IdempotencyKeySchema.parse("lifecycle-cmd-cross-000001"),
      command: { kind: "create_journey" as const },
    });
    expect(preview.ready).toBe(false);
    expect(preview.issues.map((issue) => issue.code)).toContain(
      "audience.evidence_missing",
    );
  });
}
