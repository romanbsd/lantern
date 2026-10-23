import { randomBytes, randomUUID } from "node:crypto";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  IntegrationConnectionInputSchema,
  GrowthBookFeatureExperimentSnapshotSchema,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { PostgresGrowthBookExperimentStore } from "../src/growthbook-experiment-store.js";
import { PostgresIntegrationConnectionStore } from "../src/integration-connection-store.js";
import { applyMigrations } from "../src/migrations.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("GrowthBook proposal PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_growthbook_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const applicationId = randomUUID();
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const snapshotId = randomUUID();
  const proposalId = randomUUID();
  let sql: ReturnType<typeof postgres>;
  let connectionId: string;
  let stagedMigrations: string;

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    const directory = fileURLToPath(new URL("../migrations/", import.meta.url));
    stagedMigrations = await mkdtemp(
      join(tmpdir(), "lantern-growthbook-upgrade-"),
    );
    for (const name of await readdir(directory)) {
      if (/^\d+_.*\.sql$/.test(name) && name < "0062_") {
        await copyFile(join(directory, name), join(stagedMigrations, name));
      }
    }
    await applyMigrations(sql, stagedMigrations);
    const pending = (await readdir(directory))
      .filter((name) => /^\d+_.*\.sql$/.test(name) && name >= "0062_")
      .sort();
    expect(await applyMigrations(sql, directory)).toEqual(pending);
    expect(await applyMigrations(sql, directory)).toEqual([]);
    await sql`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES (${applicationId}, ${companyId}, ${`growthbook-${applicationId}`},
        'GrowthBook test', 'draft', 1000000)`;
    const connection = await new PostgresIntegrationConnectionStore(sql).create(
      applicationId,
      IntegrationConnectionInputSchema.parse({
        scope: "application",
        provider: "growthbook",
        displayName: "GrowthBook test",
        capabilities: ["growthbook.experiments.read"],
        secretRef: "GROWTHBOOK_WRITE_SECRET",
        grantedScopes: ["read"],
        accountIdentity: "prj_1/production",
        manifestRevision: "v1",
        enabled: true,
      }),
      "operator-1",
    );
    connectionId = connection.id;
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
    await rm(stagedMigrations, { recursive: true, force: true });
  });

  it("rolls a proposal back with its transaction, then cascades its linked records on application deletion", async () => {
    const store = new PostgresGrowthBookExperimentStore(sql);
    await store.insertSnapshot(
      applicationId,
      snapshotId,
      GrowthBookFeatureExperimentSnapshotSchema.parse({
        activePhase: null,
        environmentEnabled: false,
        featureValueType: "string",
        historicalPhases: [],
        identity: {
          applicationId,
          assignmentConfigurationSha256: "a".repeat(64),
          environmentId: "production",
          experimentId: null,
          featureId: "checkout",
          integrationConnectionId: connectionId,
          projectId: "prj_1",
          providerRevision: 0,
        },
        observedAt: "2026-09-24T00:00:00.000Z",
        providerResponseDigest: "b".repeat(64),
        rollbackRevisions: [],
        status: "absent",
        variations: [
          { id: "control", key: "control", name: "Control", value: "off" },
          { id: "treatment", key: "treatment", name: "Treatment", value: "on" },
        ],
      }),
    );
    const proposal = {
      applicationId,
      approvalId: null,
      createdBy: "operator-1",
      decisionId: null,
      expectedAssignmentDigest: "a".repeat(64),
      expectedProviderRevision: 0,
      externalActionId: null,
      id: proposalId,
      idempotencyKey: "growthbook-idem-001",
      integrationConnectionId: connectionId,
      operation: "stop_experiment" as const,
      previewDigest: "c".repeat(64),
      previewEvidenceId: randomUUID(),
      proposal: { operation: "stop_experiment" },
      requestId: randomUUID(),
      requestSha256: "d".repeat(64),
      revision: 1,
      snapshotId,
      status: "previewed" as const,
    };
    await sql`
      INSERT INTO evidence_records (
        application_id, id, company_id, source, observed_at,
        content_sha256, content, confidence, sensitivity, provenance, trace_id,
        created_by_kind, created_by_id
      ) VALUES (
        ${applicationId}, ${proposal.previewEvidenceId}, ${companyId},
        'growthbook:experiment_preview', now(), ${canonicalSha256({ preview: true })},
        ${sql.json({ preview: true })}, 1, 'internal', '[]'::jsonb,
        ${randomUUID()}, 'human', 'operator-1'
      )
    `;
    await expect(
      sql.begin(async (tx) => {
        await store.insertProposal(proposal, tx as unknown as typeof sql);
        throw new Error("abort proposal transaction");
      }),
    ).rejects.toThrow("abort proposal transaction");
    expect(
      await store.findByIdempotencyKey(applicationId, proposal.idempotencyKey),
    ).toBeNull();
    await store.insertProposal(proposal);
    expect(
      await store.findByIdempotencyKey(applicationId, proposal.idempotencyKey),
    ).toMatchObject({ id: proposalId });
    const lanternExperimentId = randomUUID();
    const actionId = randomUUID();
    const hypothesisId = randomUUID();
    await sql`INSERT INTO hypotheses (application_id, id, specification)
      VALUES (${applicationId}, ${hypothesisId}, ${sql.json({ id: hypothesisId })})`;
    await sql`INSERT INTO experiments
      (application_id, id, hypothesis_id, title, status, specification)
      VALUES (${applicationId}, ${lanternExperimentId}, ${hypothesisId},
        'Checkout experiment', 'draft', ${sql.json({ id: lanternExperimentId })})`;
    await sql`INSERT INTO external_actions
      (application_id, id, action_type, idempotency_key, request_sha256,
       status, company_id, trace_id)
      VALUES (${applicationId}, ${actionId}, 'growthbook.experiment_actions',
        'growthbook-create-001', ${"e".repeat(64)}, 'approved',
        ${companyId}, ${randomUUID()})`;
    for (const eventType of ["intent", "response", "confirmed"] as const) {
      await store.recordCreateStep({
        applicationId,
        externalActionId: actionId,
        step: "experiment",
        eventType,
        requestSha256: "f".repeat(64),
        providerExperimentId: eventType === "intent" ? null : "exp_created",
        providerResponseDigest: eventType === "intent" ? null : "1".repeat(64),
      });
    }
    const binding = {
      applicationId,
      lanternExperimentId,
      integrationConnectionId: connectionId,
      providerExperimentId: "exp_created",
      projectId: "prj_1",
      environmentId: "production",
      featureId: "checkout",
      createdByActionId: actionId,
    };
    await expect(store.insertBinding(binding)).rejects.toThrow(
      "conflicts with the existing mapping",
    );
    for (const eventType of ["intent", "response", "confirmed"] as const) {
      await store.recordCreateStep({
        applicationId,
        externalActionId: actionId,
        step: "feature",
        eventType,
        requestSha256: "2".repeat(64),
        providerExperimentId: "exp_created",
        providerResponseDigest: eventType === "intent" ? null : "3".repeat(64),
      });
    }
    await store.insertBinding(binding);
    await store.insertBinding(binding);
    expect(await store.getBinding(applicationId, lanternExperimentId)).toEqual(
      binding,
    );
    expect(
      await store.getBinding(applicationId, lanternExperimentId, true),
    ).toBeNull();
    await sql`UPDATE external_actions SET status = 'succeeded', completed_at = now()
      WHERE application_id = ${applicationId} AND id = ${actionId}`;
    expect(
      await store.getBinding(applicationId, lanternExperimentId, true),
    ).toEqual(binding);
    const resultId = randomUUID();
    await store.insertResult({
      applicationId,
      externalActionId: actionId,
      id: resultId,
      outcome: "succeeded",
      proposalId,
      proposalRevision: 1,
      providerResponseDigest: "4".repeat(64),
      resultingEvidenceId: null,
      result: { verified: true },
    });
    await expect(sql`
      UPDATE growthbook_experiment_action_results SET outcome = 'failed'
       WHERE application_id = ${applicationId} AND id = ${resultId}
    `).rejects.toThrow("append-only");
    await expect(
      store.insertBinding({ ...binding, providerExperimentId: "exp_other" }),
    ).rejects.toThrow("conflicts with the existing mapping");
    const steps =
      await sql`SELECT event_type FROM growthbook_experiment_create_step_events
      WHERE application_id = ${applicationId} AND external_action_id = ${actionId}`;
    expect(steps).toHaveLength(6);
    await expect(sql`
      UPDATE growthbook_experiment_bindings SET provider_experiment_id = 'exp_other'
       WHERE application_id = ${applicationId}
         AND lantern_experiment_id = ${lanternExperimentId}
    `).rejects.toThrow("immutable");
    await expect(sql`
      UPDATE growthbook_experiment_create_step_events
         SET request_sha256 = ${"9".repeat(64)}
       WHERE application_id = ${applicationId} AND external_action_id = ${actionId}
    `).rejects.toThrow("append-only");
    await expect(sql`
      DELETE FROM growthbook_experiment_snapshots
       WHERE application_id = ${applicationId} AND id = ${snapshotId}
    `).rejects.toThrow("append-only");
    await expect(sql`
      UPDATE growthbook_experiment_proposals SET status = 'superseded'
       WHERE application_id = ${applicationId} AND id = ${proposalId}
    `).rejects.toThrow("append-only");
    await sql`DELETE FROM applications WHERE id = ${applicationId}`;
    const snapshots =
      await sql`SELECT id FROM growthbook_experiment_snapshots WHERE application_id = ${applicationId}`;
    const proposals =
      await sql`SELECT id FROM growthbook_experiment_proposals WHERE application_id = ${applicationId}`;
    const events =
      await sql`SELECT proposal_id FROM growthbook_experiment_proposal_events WHERE application_id = ${applicationId}`;
    const bindings =
      await sql`SELECT lantern_experiment_id FROM growthbook_experiment_bindings WHERE application_id = ${applicationId}`;
    const createEvents =
      await sql`SELECT event_type FROM growthbook_experiment_create_step_events WHERE application_id = ${applicationId}`;
    expect([
      snapshots.length,
      proposals.length,
      events.length,
      bindings.length,
      createEvents.length,
    ]).toEqual([0, 0, 0, 0, 0]);
  });
}
