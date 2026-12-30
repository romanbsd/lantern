import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  LifecycleDeliveryObservationConflictError,
  LifecycleDeliveryRevisionConflictError,
  PostgresEvidenceStore,
  PostgresExternalActionStore,
  PostgresLifecycleDeliveryStore,
  canonicalSha256,
} from "@lantern/db";
import type { Evidence, ExternalAction } from "@lantern/company-model";
import {
  IntegrationConnectionIdSchema,
  lifecycleDeliveryProvider,
} from "@lantern/contracts";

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
  const applicationId = "83333333-3333-4333-8333-333333333333";
  const otherApplicationId = "84444444-4444-4444-8444-444444444444";
  const connectionId = IntegrationConnectionIdSchema.parse(
    "d3333333-3333-4333-8333-333333333333",
  );
  let sql: ReturnType<typeof postgres>;
  let store: PostgresLifecycleDeliveryStore;
  let evidence: PostgresEvidenceStore;
  let actions: PostgresExternalActionStore;

  function journey() {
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
        evidenceCutoffAt: "2026-09-30T00:00:00.000Z",
      },
      connectionId,
    };
  }

  async function recordEvidence(id: string): Promise<Evidence> {
    const content = { kind: "lifecycle-delivery-test" as const, id };
    return evidence.record({
      id,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: "2026-09-10T00:00:00.000Z",
      createdBy: { kind: "service" as const, id: "test" },
      traceId: randomUUID(),
      causationId: null,
      correlationId: null,
      provenance: [],
      source: "lifecycle:audience_dry_run",
      observedAt: "2026-09-10T00:00:00.000Z",
      content,
      contentSha256: canonicalSha256(content),
      confidence: 1,
      sensitivity: "internal",
      artifactId: null,
      expiresAt: null,
    });
  }

  async function recordAction(): Promise<ExternalAction> {
    const request = { kind: "create_journey" as const };
    return actions.propose({
      id: randomUUID(),
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: "2026-09-10T00:00:00.000Z",
      createdBy: { kind: "human" as const, id: "operator-1" },
      traceId: randomUUID(),
      causationId: null,
      correlationId: null,
      provenance: [],
      runId: null,
      capability: lifecycleDeliveryProvider,
      riskClass: 3,
      status: "pending_approval" as const,
      request,
      requestSha256: canonicalSha256(request),
      idempotencyKey: `lifecycle-delivery:${randomUUID()}`,
      approvalId: randomUUID(),
      providerReference: null,
    });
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
    await setup`
      INSERT INTO applications
        (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
        (${applicationId}, ${companyId}, 'delivery-app', 'Delivery App', 'active', 1000000),
        (${otherApplicationId}, ${companyId}, 'other-delivery-app', 'Other App', 'active', 1000000)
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
        (${applicationId}, ${setup.json({ productSummary: "Delivery fixture" })}),
        (${otherApplicationId}, ${setup.json({ productSummary: "Other fixture" })})
    `;
    await setup`
      INSERT INTO integration_connections
        (id, company_id, application_id, scope, provider, display_name,
         capabilities, secret_ref, granted_scopes, account_identity,
         manifest_revision, enabled, health_status, created_by)
      VALUES (
        ${connectionId}, ${companyId}, ${applicationId}, 'application',
        'dittofeed', 'Dittofeed', ${setup.json(["lifecycle.delivery"])},
        'DITTOFEED_CREDENTIAL', ${setup.json(["lifecycle.delivery.write"])},
        'acct-1', 'dittofeed@test', true, 'healthy', 'operator-1'
      )
    `;
    sql = setup;
    store = new PostgresLifecycleDeliveryStore(sql);
    evidence = new PostgresEvidenceStore(sql);
    actions = new PostgresExternalActionStore(sql);
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end();
  });

  it("persists an approved journey revision idempotently", async () => {
    const audienceEvidence = await recordEvidence(randomUUID());
    const input = {
      applicationId,
      connectionId: IntegrationConnectionIdSchema.parse(connectionId),
      journeyKey: "onboarding-day-1",
      revision: 1,
      selectionPolicySha256: "a".repeat(64),
      audienceEvidenceId: audienceEvidence.id,
      journey: journey(),
      requestId: "lifecycle-revision-000001",
      requestSha256: "b".repeat(64),
      createdBy: "operator-1",
    };
    const first = await store.recordRevision(input);
    const second = await store.recordRevision(input);
    expect(second.id).toBe(first.id);
    expect(second.journey).toEqual(first.journey);

    const rows = await sql`
      SELECT id FROM lifecycle_journey_revisions
       WHERE application_id = ${applicationId} AND journey_key = 'onboarding-day-1'
    `;
    expect(rows).toHaveLength(1);
  });

  it("conflicts when the same revision is re-recorded with different content", async () => {
    const audienceEvidence = await recordEvidence(randomUUID());
    await store.recordRevision({
      applicationId,
      connectionId: IntegrationConnectionIdSchema.parse(connectionId),
      journeyKey: "retention-week-1",
      revision: 1,
      selectionPolicySha256: "a".repeat(64),
      audienceEvidenceId: audienceEvidence.id,
      journey: { ...journey(), journeyKey: "retention-week-1" },
      requestId: "lifecycle-revision-000002",
      requestSha256: "b".repeat(64),
      createdBy: "operator-1",
    });
    await expect(
      store.recordRevision({
        applicationId,
        connectionId: IntegrationConnectionIdSchema.parse(connectionId),
        journeyKey: "retention-week-1",
        revision: 1,
        selectionPolicySha256: "c".repeat(64),
        audienceEvidenceId: audienceEvidence.id,
        journey: { ...journey(), journeyKey: "retention-week-1" },
        requestId: "lifecycle-revision-000003",
        requestSha256: "d".repeat(64),
        createdBy: "operator-1",
      }),
    ).rejects.toThrow(LifecycleDeliveryRevisionConflictError);
  });

  it("returns the latest revision and isolates applications", async () => {
    const audienceEvidence = await recordEvidence(randomUUID());
    await store.recordRevision({
      applicationId,
      connectionId: IntegrationConnectionIdSchema.parse(connectionId),
      journeyKey: "activation-day-3",
      revision: 1,
      selectionPolicySha256: "a".repeat(64),
      audienceEvidenceId: audienceEvidence.id,
      journey: { ...journey(), journeyKey: "activation-day-3", revision: 1 },
      requestId: "lifecycle-revision-000004",
      requestSha256: "b".repeat(64),
      createdBy: "operator-1",
    });
    await store.recordRevision({
      applicationId,
      connectionId: IntegrationConnectionIdSchema.parse(connectionId),
      journeyKey: "activation-day-3",
      revision: 2,
      selectionPolicySha256: "c".repeat(64),
      audienceEvidenceId: audienceEvidence.id,
      journey: { ...journey(), journeyKey: "activation-day-3", revision: 2 },
      requestId: "lifecycle-revision-000005",
      requestSha256: "d".repeat(64),
      createdBy: "operator-1",
    });
    const latest = await store.latestRevision(
      applicationId,
      connectionId,
      "activation-day-3",
    );
    expect(latest?.revision).toBe(2);

    const other = await store.latestRevision(
      otherApplicationId,
      connectionId,
      "activation-day-3",
    );
    expect(other).toBeNull();
  });

  it("persists an aggregate observation idempotently against its action", async () => {
    const action = await recordAction();
    const observationEvidence = await recordEvidence(randomUUID());
    const input = {
      applicationId,
      actionId: action.id,
      journeyKey: "onboarding-day-1",
      journeyRevision: 1,
      commandKind: "schedule_cohort" as const,
      evidenceId: observationEvidence.id,
      observation: {
        provider: lifecycleDeliveryProvider as typeof lifecycleDeliveryProvider,
        providerReference: "onboarding-day-1",
        providerSnapshotId: "e".repeat(64),
        observedAt: "2026-09-10T02:00:00.000Z",
        sourceSha256: "f".repeat(64),
        status: "observed" as const,
        counts: {
          accepted: 5,
          delivered: 4,
          failed: 1,
          unsubscribed: 0,
          suppressed: 1,
          paused: 0,
        },
      },
    };
    const first = await store.recordObservation(input);
    const second = await store.recordObservation(input);
    expect(second.id).toBe(first.id);
    expect(second.observation.counts.delivered).toBe(4);

    const listed = await store.listObservations(applicationId);
    expect(listed.some((row) => row.id === first.id)).toBe(true);

    await expect(
      store.recordObservation({
        ...input,
        observation: {
          ...input.observation,
          counts: { ...input.observation.counts, delivered: 3 },
        },
      }),
    ).rejects.toThrow(LifecycleDeliveryObservationConflictError);
  });

  it("claims a command atomically and attaches the proposed action", async () => {
    const claimInput = {
      applicationId,
      connectionId: IntegrationConnectionIdSchema.parse(connectionId),
      journeyKey: "onboarding-day-1",
      revision: 1,
      commandKind: "create_journey" as const,
      operationKey: "create_journey",
      idempotencyKey: "lifecycle-delivery:claim-0001",
      requestSha256: "a".repeat(64),
    };
    const first = await store.claimCommand(claimInput);
    expect(first.claimed).toBe(true);

    const second = await store.claimCommand(claimInput);
    expect(second.claimed).toBe(false);
    expect(second.claim?.idempotencyKey).toBe(claimInput.idempotencyKey);

    // A different command kind for the same revision is a separate claim.
    const otherKind = await store.claimCommand({
      ...claimInput,
      commandKind: "pause_journey" as const,
      operationKey: "pause_journey",
      idempotencyKey: "lifecycle-delivery:claim-0002",
    });
    expect(otherKind.claimed).toBe(true);

    const action = await recordAction();
    await store.attachCommandAction({
      ...claimInput,
      actionId: action.id,
    });
    const reloaded = await store.claimCommand(claimInput);
    expect(reloaded.claim?.actionId).toBe(action.id);
    expect(await store.actionClaimExists(applicationId, action.id)).toBe(true);
  });
}
