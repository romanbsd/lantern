import { describe, expect, it } from "vitest";
import type { Sql } from "postgres";
import {
  GrowthBookFeatureExperimentSnapshotSchema,
  type GrowthBookFeatureExperimentSnapshot,
} from "@lantern/contracts";
import {
  GrowthBookProposalConflictError,
  PostgresGrowthBookExperimentStore,
} from "../src/growthbook-experiment-store.js";

const applicationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function snapshot(): GrowthBookFeatureExperimentSnapshot {
  return GrowthBookFeatureExperimentSnapshotSchema.parse({
    activePhase: null,
    environmentEnabled: false,
    featureValueType: "boolean",
    historicalPhases: [],
    identity: {
      applicationId,
      assignmentConfigurationSha256: "a".repeat(64),
      environmentId: "production",
      experimentId: null,
      featureId: "checkout",
      integrationConnectionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      projectId: "prj_1",
      providerRevision: 0,
    },
    observedAt: "2026-09-24T00:00:00.000Z",
    providerResponseDigest: "b".repeat(64),
    rollbackRevisions: [],
    status: "absent",
    variations: [
      { id: "var_control", key: "control", name: "Control", value: "off" },
      { id: "var_treatment", key: "treatment", name: "Treatment", value: "on" },
    ],
  });
}

function uniqueViolation(code: string, constraintName?: string): Error {
  const error = new Error(`postgres ${code}`);
  return Object.assign(error, { code, constraint_name: constraintName });
}

function fakeSql(options?: { beginError?: Error; rows?: unknown[] }) {
  const statements: string[] = [];
  const sql = (async (parts: TemplateStringsArray) => {
    statements.push(parts.join("?"));
    return options?.rows ?? [];
  }) as Sql;
  sql.json = ((value: unknown) => value) as Sql["json"];
  sql.begin = (async (callback: (tx: Sql) => Promise<void>) => {
    if (options?.beginError) throw options.beginError;
    await callback(sql);
  }) as unknown as typeof sql.begin;
  return { sql, statements };
}

describe("PostgresGrowthBookExperimentStore", () => {
  it("inserts a snapshot, a proposal event, and an action result", async () => {
    const { sql, statements } = fakeSql();
    const store = new PostgresGrowthBookExperimentStore(sql);
    await store.insertSnapshot(
      applicationId,
      "11111111-1111-4111-8111-111111111111",
      snapshot(),
    );
    await store.insertProposal({
      applicationId,
      approvalId: null,
      createdBy: "operator-1",
      decisionId: null,
      expectedAssignmentDigest: "a".repeat(64),
      expectedProviderRevision: 0,
      externalActionId: null,
      id: "22222222-2222-4222-8222-222222222222",
      idempotencyKey: "idem-key-001-okay",
      integrationConnectionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      operation: "stop_experiment",
      previewDigest: "c".repeat(64),
      previewEvidenceId: "33333333-3333-4333-8333-333333333333",
      proposal: { operation: "stop_experiment" },
      requestId: "44444444-4444-4444-8444-444444444444",
      requestSha256: "d".repeat(64),
      revision: 1,
      snapshotId: "11111111-1111-4111-8111-111111111111",
      status: "previewed",
    });
    await store.insertResult({
      applicationId,
      externalActionId: "55555555-5555-4555-8555-555555555555",
      id: "66666666-6666-4666-8666-666666666666",
      outcome: "succeeded",
      proposalId: "22222222-2222-4222-8222-222222222222",
      proposalRevision: 1,
      providerResponseDigest: "e".repeat(64),
      result: { status: "stopped" },
      resultingEvidenceId: "77777777-7777-4777-8777-777777777777",
    });
    expect(
      statements.some((sql) => sql.includes("growthbook_experiment_snapshots")),
    ).toBe(true);
    expect(
      statements.some((sql) =>
        sql.includes("growthbook_experiment_proposal_events"),
      ),
    ).toBe(true);
    expect(statements.some((sql) => sql.includes("ON CONFLICT"))).toBe(true);
  });

  it("maps an existing proposal and returns null when the key is new", async () => {
    const found = fakeSql({
      rows: [
        {
          approval_id: null,
          external_action_id: "55555555-5555-4555-8555-555555555555",
          id: "22222222-2222-4222-8222-222222222222",
          preview_digest: "c".repeat(64),
          preview_evidence_id: "33333333-3333-4333-8333-333333333333",
          request_sha256: "d".repeat(64),
          revision: 1,
          snapshot_id: "11111111-1111-4111-8111-111111111111",
          status: "previewed",
        },
      ],
    });
    const store = new PostgresGrowthBookExperimentStore(found.sql);
    await expect(
      store.findByIdempotencyKey(applicationId, "idem-key-001-okay"),
    ).resolves.toMatchObject({
      externalActionId: "55555555-5555-4555-8555-555555555555",
      requestSha256: "d".repeat(64),
    });
    const missing = new PostgresGrowthBookExperimentStore(fakeSql().sql);
    await expect(
      missing.findByIdempotencyKey(applicationId, "idem-key-001-okay"),
    ).resolves.toBeNull();
  });

  it("turns a unique violation into a conflict and rethrows other errors", async () => {
    const conflict = new PostgresGrowthBookExperimentStore(
      fakeSql({
        beginError: uniqueViolation(
          "23505",
          "growthbook_experiment_proposals_idempotency_unique",
        ),
      }).sql,
    );
    const input = {
      applicationId,
      approvalId: null,
      createdBy: "operator-1",
      decisionId: null,
      expectedAssignmentDigest: "a".repeat(64),
      expectedProviderRevision: 0,
      externalActionId: null,
      id: "22222222-2222-4222-8222-222222222222",
      idempotencyKey: "idem-key-001-okay",
      integrationConnectionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      operation: "stop_experiment" as const,
      previewDigest: "c".repeat(64),
      previewEvidenceId: "33333333-3333-4333-8333-333333333333",
      proposal: { operation: "stop_experiment" },
      requestId: "44444444-4444-4444-8444-444444444444",
      requestSha256: "d".repeat(64),
      revision: 1,
      snapshotId: "11111111-1111-4111-8111-111111111111",
      status: "refused" as const,
    };
    const error = await conflict.insertProposal(input).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(GrowthBookProposalConflictError);
    expect((error as Error).message).toBe(
      "GrowthBook proposal idempotency key already exists",
    );
    const other = new PostgresGrowthBookExperimentStore(
      fakeSql({ beginError: new Error("db down") }).sql,
    );
    await expect(other.insertProposal(input)).rejects.toThrow("db down");
    const notUnique = new PostgresGrowthBookExperimentStore(
      fakeSql({ beginError: uniqueViolation("23503") }).sql,
    );
    await expect(notUnique.insertProposal(input)).rejects.toMatchObject({
      code: "23503",
    });
  });
});
