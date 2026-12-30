import { IntegrationConnectionIdSchema } from "@lantern/contracts";
import { IdempotencyKeySchema } from "@lantern/contracts";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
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
import {
  PostgresApplicationStore,
  PostgresEvidenceStore,
  PostgresIntegrationConnectionStore,
  EvidenceIdempotencyConflictError,
} from "@lantern/db";
import { lifecycleSelectionPolicySha256 } from "@lantern/core";
import { LifecycleOpsCommandService } from "../src/lifecycle-ops-command-service.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("lifecycle engagement PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_lifecycle_engagement_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "faaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const applicationId = "81111111-1111-4111-8111-111111111111";
  const otherApplicationId = "82222222-2222-4222-8222-222222222222";
  let sql: ReturnType<typeof postgres>;
  let commands: LifecycleOpsCommandService;
  afterEach(() => vi.useRealTimers());

  function journey(connectionId: string) {
    return {
      journeyKey: "onboarding-day-1",
      revision: 1,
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
        evidenceCutoffAt: "2026-09-10T00:00:00.000Z",
      },
      connectionId: IntegrationConnectionIdSchema.parse(connectionId),
    };
  }

  function dryRun(connectionId = "00000000-0000-4000-8000-000000000000") {
    const journeyDraft = journey(connectionId);
    return {
      providerSnapshotId: "d".repeat(64),
      observedAt: "2026-09-09T00:00:00.000Z",
      sourceSha256: "a".repeat(64),
      selectionPolicySha256: lifecycleSelectionPolicySha256(journeyDraft),
      totalCandidates: 100,
      selected: 60,
      excluded: {
        noConsent: 10,
        suppressed: 10,
        frequencyCapped: 10,
        localeIneligible: 5,
        channelUnreachable: 5,
        other: 0,
      },
    };
  }

  async function createConnection(input: {
    enabled: boolean;
    capabilities: string[];
  }): Promise<string> {
    const store = new PostgresIntegrationConnectionStore(sql);
    const connection = await store.create(
      applicationId,
      {
        scope: "application",
        provider: `lifecycle-test-provider-${randomBytes(4).toString("hex")}`,
        displayName: "Lifecycle Test Provider",
        capabilities: input.capabilities,
        secretRef: null,
        grantedScopes: [],
        accountIdentity: "acct-1",
        manifestRevision: "1",
        enabled: true,
      },
      "operator-1",
    );
    if (!input.enabled) {
      await store.setEnabled(applicationId, connection.id, false);
    } else {
      await store.recordHealth(applicationId, connection.id, {
        status: "healthy",
        code: null,
        message: null,
        retryAt: null,
      });
    }
    return connection.id;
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
    await setup`INSERT INTO companies (id, slug, name, status) VALUES (${companyId}, 'lifecycle-company', 'Lifecycle Company', 'active')`;
    await setup`
      INSERT INTO applications
        (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
        (${applicationId}, ${companyId}, 'lifecycle-app', 'Lifecycle App', 'active', 1000000),
        (${otherApplicationId}, ${companyId}, 'other-lifecycle-app', 'Other App', 'active', 1000000)
    `;
    await setup`
      INSERT INTO application_controls
        (application_id, external_actions_enabled, publishing_enabled)
      VALUES
        (${applicationId}, true, true),
        (${otherApplicationId}, true, true)
    `;
    await setup`
      INSERT INTO application_configurations (application_id, configuration)
      VALUES
        (${applicationId}, ${setup.json({ productSummary: "Lifecycle fixture" })}),
        (${otherApplicationId}, ${setup.json({ productSummary: "Other fixture" })})
    `;
    sql = setup;

    const applications = new PostgresApplicationStore(sql);
    const evidence = new PostgresEvidenceStore(sql);
    commands = new LifecycleOpsCommandService(
      applications,
      async () => undefined,
      new PostgresIntegrationConnectionStore(sql),
      {
        record: evidence.record.bind(evidence),
        get: evidence.get.bind(evidence),
      },
    );
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end();
  });

  it("records evidence and a company event for a ready dry run", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-09T00:30:00.000Z"));
    const connectionId = await createConnection({
      enabled: true,
      capabilities: ["lifecycle.engagement.dry_run"],
    });

    const result = await commands.evaluateLifecycleAudienceDryRun(
      applicationId,
      {
        idempotencyKey: IdempotencyKeySchema.parse("idem-ready-0000001"),
        journey: journey(connectionId),
        dryRun: dryRun(connectionId),
      },
      "operator-1",
    );

    expect(result.evidenceId).not.toBeNull();
    expect(result.decision.ready).toBe(true);

    const evidenceRows = await sql`
      SELECT source, content_sha256, sensitivity FROM evidence_records
       WHERE application_id = ${applicationId} AND id = ${result.evidenceId}
    `;
    expect(evidenceRows).toHaveLength(1);
    expect(evidenceRows[0]?.source).toBe("lifecycle:audience_dry_run");

    const eventRows = await sql`
      SELECT event_type FROM company_events
       WHERE application_id = ${applicationId} AND aggregate_id = ${result.evidenceId}
    `;
    expect(eventRows).toHaveLength(1);
    expect(eventRows[0]?.event_type).toBe("evidence.recorded");
    vi.useRealTimers();
  });

  it("returns the same logical result without a second evidence row for a duplicate request", async () => {
    const connectionId = await createConnection({
      enabled: true,
      capabilities: ["lifecycle.engagement.dry_run"],
    });
    const request = {
      idempotencyKey: IdempotencyKeySchema.parse("idem-duplicate-0000001"),
      journey: journey(connectionId),
      dryRun: dryRun(connectionId),
    };

    const first = await commands.evaluateLifecycleAudienceDryRun(
      applicationId,
      request,
      "operator-1",
    );
    const second = await commands.evaluateLifecycleAudienceDryRun(
      applicationId,
      request,
      "operator-1",
    );

    expect(second.evidenceId).toBe(first.evidenceId);
    const evidenceRows = await sql`
      SELECT id FROM evidence_records WHERE application_id = ${applicationId} AND id = ${first.evidenceId}
    `;
    expect(evidenceRows).toHaveLength(1);
  });

  it("returns the original decision on retry even when elapsed time would flip readiness on recompute", async () => {
    const connectionId = await createConnection({
      enabled: true,
      capabilities: ["lifecycle.engagement.dry_run"],
    });
    const requestJourney = {
      ...journey(connectionId),
      frequencyCap: { max: 3, windowHours: 1 },
    };
    const request = {
      idempotencyKey: IdempotencyKeySchema.parse("idem-stale-retry-0001"),
      journey: requestJourney,
      dryRun: {
        ...dryRun(connectionId),
        selectionPolicySha256: lifecycleSelectionPolicySha256(requestJourney),
      },
    };

    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-09-09T00:30:00.000Z"));
      const first = await commands.evaluateLifecycleAudienceDryRun(
        applicationId,
        request,
        "operator-1",
      );
      expect(first.decision.ready).toBe(true);

      vi.setSystemTime(new Date("2026-09-10T00:00:00.000Z"));
      const second = await commands.evaluateLifecycleAudienceDryRun(
        applicationId,
        request,
        "operator-1",
      );

      expect(second.evidenceId).toBe(first.evidenceId);
      expect(second.decision).toEqual(first.decision);
      expect(second.decision.ready).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("conflicts when the same idempotency key is reused with different content", async () => {
    const connectionId = await createConnection({
      enabled: true,
      capabilities: ["lifecycle.engagement.dry_run"],
    });
    const idempotencyKey = IdempotencyKeySchema.parse("idem-conflict-0000001");

    await commands.evaluateLifecycleAudienceDryRun(
      applicationId,
      {
        idempotencyKey,
        journey: journey(connectionId),
        dryRun: dryRun(connectionId),
      },
      "operator-1",
    );

    await expect(
      commands.evaluateLifecycleAudienceDryRun(
        applicationId,
        {
          idempotencyKey,
          journey: journey(connectionId),
          dryRun: {
            ...dryRun(connectionId),
            providerSnapshotId: "e".repeat(64),
          },
        },
        "operator-1",
      ),
    ).rejects.toThrow(EvidenceIdempotencyConflictError);
  });

  it("blocks a disabled connection without persisting evidence", async () => {
    const connectionId = await createConnection({
      enabled: false,
      capabilities: ["lifecycle.engagement.dry_run"],
    });

    const result = await commands.evaluateLifecycleAudienceDryRun(
      applicationId,
      {
        idempotencyKey: IdempotencyKeySchema.parse("idem-disabled-0000001"),
        journey: journey(connectionId),
        dryRun: dryRun(connectionId),
      },
      "operator-1",
    );

    expect(result.evidenceId).not.toBeNull();
    expect(result.decision.ready).toBe(false);
    const evidenceRows = await sql`
      SELECT id FROM evidence_records
       WHERE application_id = ${applicationId}
         AND content->>'connectionId' = ${connectionId}
    `;
    expect(evidenceRows).toHaveLength(1);
  });

  it("blocks a connection missing the lifecycle engagement capability without persisting evidence", async () => {
    const connectionId = await createConnection({
      enabled: true,
      capabilities: ["some-other-capability"],
    });

    const result = await commands.evaluateLifecycleAudienceDryRun(
      applicationId,
      {
        idempotencyKey: IdempotencyKeySchema.parse("idem-nocap-00000001"),
        journey: journey(connectionId),
        dryRun: dryRun(connectionId),
      },
      "operator-1",
    );

    expect(result.evidenceId).not.toBeNull();
    expect(result.decision.ready).toBe(false);
    expect(result.decision.issues.map((issue) => issue.code)).toContain(
      "connection.capability_missing",
    );
    const evidenceRows = await sql`
      SELECT id FROM evidence_records
       WHERE application_id = ${applicationId}
         AND content->>'connectionId' = ${connectionId}
    `;
    expect(evidenceRows).toHaveLength(1);
  });

  it("blocks an under-scoped connection without persisting evidence", async () => {
    const connectionId = await createConnection({
      enabled: true,
      capabilities: ["lifecycle.engagement.dry_run"],
    });
    const store = new PostgresIntegrationConnectionStore(sql);
    await store.recordHealth(applicationId, connectionId, {
      status: "under_scoped",
      code: "missing_scope",
      message: "Connection lacks required scope",
      retryAt: null,
    });

    const result = await commands.evaluateLifecycleAudienceDryRun(
      applicationId,
      {
        idempotencyKey: IdempotencyKeySchema.parse("idem-underscoped-001"),
        journey: journey(connectionId),
        dryRun: dryRun(connectionId),
      },
      "operator-1",
    );

    expect(result.evidenceId).not.toBeNull();
    expect(result.decision.ready).toBe(false);
    expect(result.decision.issues.map((issue) => issue.code)).toContain(
      "connection.not_healthy",
    );
    const evidenceRows = await sql`
      SELECT id FROM evidence_records
       WHERE application_id = ${applicationId}
         AND content->>'connectionId' = ${connectionId}
    `;
    expect(evidenceRows).toHaveLength(1);
  });

  it("treats a connection scoped to another application as not found", async () => {
    const store = new PostgresIntegrationConnectionStore(sql);
    const connection = await store.create(
      otherApplicationId,
      {
        scope: "application",
        provider: "lifecycle-test-provider-cross",
        displayName: "Cross App Provider",
        capabilities: ["lifecycle.engagement.dry_run"],
        secretRef: null,
        grantedScopes: [],
        accountIdentity: "acct-2",
        manifestRevision: "1",
        enabled: true,
      },
      "operator-1",
    );

    await expect(
      commands.evaluateLifecycleAudienceDryRun(
        applicationId,
        {
          idempotencyKey: IdempotencyKeySchema.parse("idem-cross-app-0001"),
          journey: journey(connection.id),
          dryRun: dryRun(connection.id),
        },
        "operator-1",
      ),
    ).rejects.toThrow(/not found/i);
  });
}
