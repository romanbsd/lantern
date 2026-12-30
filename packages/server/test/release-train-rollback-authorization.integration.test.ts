import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  PostgresApplicationStore,
  PostgresExternalActionStore,
  PostgresReleaseTrainStore,
  ReleaseTrainConflictError,
} from "@lantern/db";
import { canonicalSha256 } from "@lantern/core";
import {
  CampaignIdSchema,
  EvidenceIdSchema,
  IdempotencyKeySchema,
  ReleaseArtifactIdSchema,
  RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY,
} from "@lantern/contracts";
import { ApprovalCommandService } from "../src/approval-command-service.js";
import { ReleaseTrainCommandService } from "../src/release-train-command-service.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("release train rollback authorization PostgreSQL", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_release_rollback_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "fccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const applicationId = "85555555-5555-4555-8555-555555555555";
  const campaignId = CampaignIdSchema.parse(
    "95555555-5555-4555-8555-555555555556",
  );
  const artifactId = ReleaseArtifactIdSchema.parse(
    "97777777-7777-4777-8777-777777777778",
  );
  const artifactEvidenceId = EvidenceIdSchema.parse(
    "a4444444-4444-4444-8444-444444444445",
  );
  const submissionActionId = "a6666666-6666-4666-8666-666666666667";
  const artifactSha256 = "2".repeat(64);
  const submissionRequestSha256 = "7".repeat(64);
  let sql: ReturnType<typeof postgres>;
  let commands: {
    requestReleaseTrainRollbackAuthorization: ReleaseTrainCommandService["requestReleaseTrainRollbackAuthorization"];
    commandReleaseTrain: ReleaseTrainCommandService["commandReleaseTrain"];
    resolveExternalAction: ApprovalCommandService["resolveExternalAction"];
  };
  let trains: PostgresReleaseTrainStore;
  let actions: PostgresExternalActionStore;

  function createRequest(
    requestId: string,
    requiresApproval = true,
  ): Parameters<PostgresReleaseTrainStore["create"]>[1] {
    return {
      requestId: IdempotencyKeySchema.parse(requestId),
      campaignId,
      artifactId,
      owner: { kind: "agent", id: "aso-release-manager" },
      gate: {
        evidenceId: artifactEvidenceId,
        decisionSha256: "8".repeat(64),
        maxAgeSeconds: 3600,
      },
      externalActionId: submissionActionId,
      rolloutStages: [
        { stageKey: "internal", track: "internal", rolloutPercentage: 5 },
        { stageKey: "beta", track: "beta", rolloutPercentage: 25 },
        { stageKey: "production", track: "production", rolloutPercentage: 100 },
      ],
      guardrails: [
        {
          metricKey: "crash_free_rate",
          comparison: "at_least",
          threshold: 0.995,
        },
      ],
      rollback: {
        requiresApproval,
        reconciledProviderStates: ["not_applied"],
      },
      observationMaxAgeSeconds: 600,
    };
  }

  /**
   * The caller's request ID is hashed into the key, so the key stays inside the
   * external-action limit however long the request ID is.
   */
  function rollbackKey(trainId: string, requestId: string): string {
    return `release-train-rollback:${trainId}:${canonicalSha256(requestId)}`;
  }

  /**
   * Creates a train and parks it where a rollback is legal. The rollout walk
   * itself belongs to the store suite; this one only needs a paused train.
   */
  async function pausedTrain(
    requestId: string,
    requiresApproval = true,
  ): Promise<string> {
    const created = await trains.create(
      applicationId,
      createRequest(requestId, requiresApproval),
      "operator-1",
      { revision: 2, sha256: artifactSha256 },
    );
    await sql`
      UPDATE release_trains
         SET state = 'paused', pause_reason = 'guardrail_breach',
             stage_index = 2, revision = 2, updated_at = now()
       WHERE application_id = ${applicationId} AND id = ${created.train.id}
    `;
    return created.train.id;
  }

  /** Creates a train parked mid-rollout, where no pause is pending. */
  async function rollingOutTrain(requestId: string): Promise<string> {
    const created = await trains.create(
      applicationId,
      createRequest(requestId),
      "operator-1",
      { revision: 2, sha256: artifactSha256 },
    );
    await sql`
      UPDATE release_trains
         SET state = 'rolling_out', stage_index = 1, revision = 2,
             updated_at = now()
       WHERE application_id = ${applicationId} AND id = ${created.train.id}
    `;
    return created.train.id;
  }

  /** Wires the service under test to a release-train store. */
  function buildCommands(
    releaseTrains: PostgresReleaseTrainStore,
    externalActions: PostgresExternalActionStore = actions,
  ): {
    requestReleaseTrainRollbackAuthorization: ReleaseTrainCommandService["requestReleaseTrainRollbackAuthorization"];
    commandReleaseTrain: ReleaseTrainCommandService["commandReleaseTrain"];
    resolveExternalAction: ApprovalCommandService["resolveExternalAction"];
  } {
    const applicationStore = new PostgresApplicationStore(sql);
    const audit = async () => undefined;
    const trains = new ReleaseTrainCommandService(
      applicationStore,
      externalActions,
      audit,
      releaseTrains,
    );
    const approvals = new ApprovalCommandService(
      applicationStore,
      { list: async () => [] } as never,
      externalActions,
      audit,
    );
    return {
      requestReleaseTrainRollbackAuthorization: (
        applicationId,
        trainId,
        request,
        actorId,
      ) =>
        trains.requestReleaseTrainRollbackAuthorization(
          applicationId,
          trainId,
          request,
          actorId,
        ),
      commandReleaseTrain: (applicationId, trainId, request, actorId) =>
        trains.commandReleaseTrain(applicationId, trainId, request, actorId),
      resolveExternalAction: (applicationId, actionId, input, actorId) =>
        approvals.resolveExternalAction(
          applicationId,
          actionId,
          input,
          actorId,
        ),
    };
  }

  /**
   * Wraps the store so another command can commit in the window between the
   * service's read of a train and its write. The store compares revisions
   * against the number the caller supplied, so that window is where a decision
   * derived from the snapshot the service read can be applied to a state that
   * has since moved on.
   */
  function storeWithCommitAfterRead(
    commit: () => Promise<void>,
  ): PostgresReleaseTrainStore {
    // Inherits every method from the real store; only the read is wrapped.
    const store = Object.create(trains) as PostgresReleaseTrainStore;
    store.detail = async (...args) => {
      const detail = await trains.detail(...args);
      await commit();
      return detail;
    };
    return store;
  }

  /**
   * Wraps the external-action store so a row another request committed stays
   * invisible to the first lookup. That is the window a racing request reads
   * in: the winner has not committed its row yet when the loser looks for it.
   */
  function storeMissingFirstLookup(): PostgresExternalActionStore {
    const store = Object.create(actions) as PostgresExternalActionStore;
    let first = true;
    store.list = async (applicationId: string) => {
      const listed = await actions.list(applicationId);
      if (!first) return listed;
      first = false;
      return listed.filter(
        (action) =>
          action.capability !== RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY,
      );
    };
    return store;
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
    await setup`
      INSERT INTO companies (id, slug, name, status)
      VALUES (${companyId}, 'rollback-company', 'Rollback Company', 'active')
    `;
    await setup`
      INSERT INTO applications
        (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
        (${applicationId}, ${companyId}, 'rollback-app', 'Rollback App', 'active', 1000000)
    `;
    await setup`
      INSERT INTO application_controls
        (application_id, external_actions_enabled, publishing_enabled)
      VALUES (${applicationId}, true, true)
    `;
    await setup`
      INSERT INTO application_configurations (application_id, configuration)
      VALUES (${applicationId}, ${setup.json({ productSummary: "Rollback app" })})
    `;
    await setup`
      INSERT INTO campaigns (application_id, id, name, status, brief, created_by)
      VALUES (${applicationId}, ${campaignId}, '2.5 launch', 'active',
        ${setup.json({
          objective: "Ship safely",
          audience: "Growers",
          message: "Reliable release",
          offer: null,
          constraints: [],
        })}, 'operator-1')
    `;
    await setup`
      INSERT INTO evidence_records
        (application_id, id, company_id, source, observed_at, content,
         content_sha256, confidence, sensitivity, trace_id, created_by_kind,
         created_by_id)
      VALUES
        (${applicationId}, ${artifactEvidenceId}, ${companyId}, 'ci',
         '2026-09-09T00:00:00.000Z',
         ${setup.json({ kind: "release_artifact_attestation" })},
         ${"3".repeat(64)}, 1, 'internal', ${randomUUID()}, 'service', 'ci')
    `;
    await setup`
      INSERT INTO release_artifacts
        (application_id, id, campaign_id, platform, kind, version_name,
         build_number, download_url, sha256, byte_size, ci_provenance, status,
         revision, artifact_evidence_id, test_evidence_ids, observed_sha256,
         observed_byte_size, verified_at, verified_by, request_id,
         request_sha256, created_by)
      VALUES
        (${applicationId}, ${artifactId}, ${campaignId}, 'google_play', 'aab',
         '2.5.0', '250', 'https://ci.example/artifacts/2.5.0.aab',
         ${artifactSha256}, 1024,
         ${setup.json({
           provider: "github-actions",
           repository: "roman/spore",
           workflow: "release",
           runId: "250",
           runUrl: "https://github.com/roman/spore/actions/runs/250",
           commitSha: "abcdef1234567890abcdef1234567890abcdef12",
           ref: "refs/tags/v2.5.0",
         })},
         'verified', 2, ${artifactEvidenceId},
         ARRAY[${artifactEvidenceId}]::uuid[], ${artifactSha256}, 1024, now(),
         'operator-1', 'artifact-2.5.0', ${"4".repeat(64)}, 'operator-1')
    `;
    await setup`
      INSERT INTO external_actions
        (application_id, id, company_id, action_type, idempotency_key, request,
         request_sha256, status, trace_id)
      VALUES
        (${applicationId}, ${submissionActionId}, ${companyId},
         'release.submit.google_play', 'release-submission-2.5.0',
         ${setup.json({ track: "internal" })}, ${submissionRequestSha256},
         'approved', ${randomUUID()})
    `;
    await setup.end({ timeout: 5 });
    sql = postgres(databaseUrl, {
      max: 4,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });

    trains = new PostgresReleaseTrainStore(sql);
    actions = new PostgresExternalActionStore(sql);
    commands = buildCommands(trains);
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("mints one pending approval per request ID against the real store", async () => {
    const trainId = await pausedTrain("rollback-authorization-create-1");
    const requestId = IdempotencyKeySchema.parse(
      "rollback-authorization-request-1",
    );

    const minted = await commands.requestReleaseTrainRollbackAuthorization(
      applicationId,
      trainId,
      { requestId },
      "operator-1",
    );

    expect(minted.authorization).toEqual({
      trainId,
      campaignId,
      artifactId,
      artifactSha256,
      stageKey: "production",
      trainRevision: 2,
    });
    const rows = await sql<
      {
        action_type: string;
        status: string;
        risk_class: number;
        idempotency_key: string;
        request_sha256: string;
        approval_id: string | null;
      }[]
    >`
      SELECT action_type, status, risk_class, idempotency_key, request_sha256,
             approval_id
        FROM external_actions
       WHERE application_id = ${applicationId} AND id = ${minted.actionId}
    `;
    expect(rows[0]).toMatchObject({
      action_type: RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY,
      status: "pending_approval",
      risk_class: 3,
      idempotency_key: rollbackKey(trainId, requestId),
      request_sha256: canonicalSha256(minted.authorization),
      approval_id: minted.approvalId,
    });
    const approvals = await sql<{ status: string }[]>`
      SELECT status FROM external_action_approvals
       WHERE application_id = ${applicationId} AND id = ${minted.approvalId}
    `;
    expect(approvals.map((row) => row.status)).toEqual(["pending"]);

    // The same logical request must not mint a second approval, and the
    // provider-side row count is what proves it.
    const retried = await commands.requestReleaseTrainRollbackAuthorization(
      applicationId,
      trainId,
      { requestId },
      "operator-1",
    );
    expect(retried.actionId).toBe(minted.actionId);
    const keyed = await sql<{ count: string }[]>`
      SELECT count(*)::text AS count FROM external_actions
       WHERE application_id = ${applicationId}
         AND action_type = ${RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY}
         AND idempotency_key = ${rollbackKey(trainId, requestId)}
    `;
    expect(keyed[0]?.count).toBe("1");
  });

  it("refuses to mint for a train whose rollback is not gated", async () => {
    const trainId = await pausedTrain("rollback-authorization-create-2", false);

    await expect(
      commands.requestReleaseTrainRollbackAuthorization(
        applicationId,
        trainId,
        {
          requestId: IdempotencyKeySchema.parse(
            "rollback-authorization-request-2",
          ),
        },
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "rollback_approval_not_required" });
    const rows = await sql<{ count: string }[]>`
      SELECT count(*)::text AS count FROM external_actions
       WHERE application_id = ${applicationId}
         AND action_type = ${RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY}
         AND idempotency_key LIKE ${`release-train-rollback:${trainId}:%`}
    `;
    expect(rows[0]?.count).toBe("0");
  });

  it("refuses to mint while the train has no pause to revert", async () => {
    const trainId = await rollingOutTrain("rollback-authorization-create-7");

    // An approval is the authorization to leave a pause, so minting one for a
    // rolling train would leave it live until some later pause consumed it.
    await expect(
      commands.requestReleaseTrainRollbackAuthorization(
        applicationId,
        trainId,
        {
          requestId: IdempotencyKeySchema.parse(
            "rollback-authorization-request-7",
          ),
        },
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "rollback_approval_not_pending" });
    const rows = await sql<{ count: string }[]>`
      SELECT count(*)::text AS count FROM external_actions
       WHERE application_id = ${applicationId}
         AND action_type = ${RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY}
         AND idempotency_key LIKE ${`release-train-rollback:${trainId}:%`}
    `;
    expect(rows[0]?.count).toBe("0");
  });

  it("refuses a rollback approval minted for an earlier pause", async () => {
    const trainId = await pausedTrain("rollback-authorization-create-8");
    const minted = await commands.requestReleaseTrainRollbackAuthorization(
      applicationId,
      trainId,
      {
        requestId: IdempotencyKeySchema.parse(
          "rollback-authorization-request-8",
        ),
      },
      "operator-1",
    );
    await commands.resolveExternalAction(
      applicationId,
      minted.actionId,
      { status: "approved", reason: "Rollback authorized" },
      "approver-1",
    );

    // The pause the approval was minted for was resumed, so the train stands on
    // a later revision: the same approval must not authorize it.
    await sql`
      UPDATE release_trains SET revision = 5, updated_at = now()
       WHERE application_id = ${applicationId} AND id = ${trainId}
    `;

    await expect(
      commands.commandReleaseTrain(
        applicationId,
        trainId,
        {
          requestId: IdempotencyKeySchema.parse(
            "rollback-command-later-pause-1",
          ),
          expectedRevision: 5,
          action: "start_rollback",
          reason: "Crash-free rate breached",
          externalActionId: minted.actionId,
        },
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "rollback_approval_binding_mismatch" });

    const after = await trains.get(applicationId, trainId);
    expect(after).toMatchObject({ state: "paused", revision: 5 });
  });

  it("replays the minted approval after the train moved to another stage", async () => {
    const trainId = await pausedTrain("rollback-authorization-create-4");
    const requestId = IdempotencyKeySchema.parse(
      "rollback-authorization-request-4",
    );
    const first = await commands.requestReleaseTrainRollbackAuthorization(
      applicationId,
      trainId,
      { requestId },
      "operator-1",
    );
    expect(first.authorization.stageKey).toBe("production");
    expect(first.replayed).toBe(false);

    // The train resumed and advanced, so a re-derived authorization would name
    // another stage and the store would reject the retry as a different
    // request for a key that already committed.
    await sql`
      UPDATE release_trains SET stage_index = 1
       WHERE application_id = ${applicationId} AND id = ${trainId}
    `;
    const retried = await commands.requestReleaseTrainRollbackAuthorization(
      applicationId,
      trainId,
      { requestId },
      "operator-1",
    );

    expect(retried.replayed).toBe(true);
    expect(retried.actionId).toBe(first.actionId);
    expect(retried.authorization).toEqual(first.authorization);
    const rows = await sql<{ count: string }[]>`
      SELECT count(*)::text AS count FROM external_actions
       WHERE application_id = ${applicationId}
         AND idempotency_key = ${rollbackKey(trainId, requestId)}
    `;
    expect(rows[0]?.count).toBe("1");
  });

  it("records the resolved approval as the rollback's lineage", async () => {
    const trainId = await pausedTrain("rollback-authorization-create-3");
    const minted = await commands.requestReleaseTrainRollbackAuthorization(
      applicationId,
      trainId,
      {
        requestId: IdempotencyKeySchema.parse(
          "rollback-authorization-request-3",
        ),
      },
      "operator-1",
    );

    // An unresolved approval authorizes nothing, so the transition fails
    // before any state change is written.
    await expect(
      commands.commandReleaseTrain(
        applicationId,
        trainId,
        {
          requestId: IdempotencyKeySchema.parse("rollback-command-unapproved"),
          expectedRevision: 2,
          action: "start_rollback",
          reason: "Crash-free rate breached",
          externalActionId: minted.actionId,
        },
        "operator-1",
      ),
    ).rejects.toMatchObject({ code: "rollback_approval_not_approved" });

    await commands.resolveExternalAction(
      applicationId,
      minted.actionId,
      { status: "approved", reason: "Rollback authorized" },
      "approver-1",
    );
    const result = await commands.commandReleaseTrain(
      applicationId,
      trainId,
      {
        requestId: IdempotencyKeySchema.parse("rollback-command-approved"),
        expectedRevision: 2,
        action: "start_rollback",
        reason: "Crash-free rate breached",
        externalActionId: minted.actionId,
      },
      "operator-1",
    );

    expect(result.train.state).toBe("rolling_back");
    const transitions = await sql<
      { rollback_approval: unknown; to_state: string }[]
    >`
      SELECT rollback_approval, to_state
        FROM release_train_transitions
       WHERE application_id = ${applicationId} AND train_id = ${trainId}
         AND action = 'start_rollback'
    `;
    expect(transitions).toHaveLength(1);
    expect(transitions[0]?.to_state).toBe("rolling_back");
    expect(transitions[0]?.rollback_approval).toEqual({
      actionId: minted.actionId,
      capability: RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY,
      requestSha256: minted.requestSha256,
      authorization: minted.authorization,
    });
  });

  it("replays a committed command from the revision the retry names", async () => {
    const trainId = await pausedTrain("rollback-authorization-retry-1");
    const minted = await commands.requestReleaseTrainRollbackAuthorization(
      applicationId,
      trainId,
      {
        requestId: IdempotencyKeySchema.parse(
          "rollback-authorization-retry-request-1",
        ),
      },
      "operator-1",
    );
    await commands.resolveExternalAction(
      applicationId,
      minted.actionId,
      { status: "approved", reason: "Rollback authorized" },
      "approver-1",
    );
    const request = {
      requestId: IdempotencyKeySchema.parse("rollback-command-retry-1"),
      expectedRevision: 2,
      action: "start_rollback",
      reason: "Crash-free rate breached",
      externalActionId: minted.actionId,
    } as const;

    const first = await commands.commandReleaseTrain(
      applicationId,
      trainId,
      request,
      "operator-1",
    );
    expect(first.replayed).toBe(false);
    expect(first.train).toMatchObject({ state: "rolling_back", revision: 3 });

    // The command being retried is the one that moved the train past the
    // revision the retry names, so the ledger has to answer before the
    // revision is compared.
    const retry = await commands.commandReleaseTrain(
      applicationId,
      trainId,
      request,
      "operator-1",
    );
    expect(retry.replayed).toBe(true);
    expect(retry.train).toEqual(first.train);

    const transitions = await sql<{ count: string }[]>`
      SELECT count(*)::text AS count FROM release_train_transitions
       WHERE application_id = ${applicationId} AND train_id = ${trainId}
         AND action = 'start_rollback'
    `;
    expect(transitions[0]?.count).toBe("1");
  });

  it("binds a rollback decision to the revision the service read", async () => {
    const trainId = await pausedTrain("rollback-authorization-binding-1");
    const minted = await commands.requestReleaseTrainRollbackAuthorization(
      applicationId,
      trainId,
      {
        requestId: IdempotencyKeySchema.parse(
          "rollback-authorization-binding-request-1",
        ),
      },
      "operator-1",
    );
    await commands.resolveExternalAction(
      applicationId,
      minted.actionId,
      { status: "approved", reason: "Rollback authorized" },
      "approver-1",
    );

    // Another operator's rollback commits between the service's read of the
    // paused train and the write this caller asked for, taking the train to
    // revision 3. The caller named that revision, and the store compares
    // against the caller's number, so a decision the service derived from the
    // paused revision 2 snapshot would be applied to a train that has already
    // rolled back.
    const binding = buildCommands(
      storeWithCommitAfterRead(async () => {
        await trains.applyCommand({
          applicationId,
          trainId,
          requestId: "rollback-command-concurrent-1",
          expectedRevision: 2,
          requestSha256: canonicalSha256({
            trainId,
            requestId: "rollback-command-concurrent-1",
          }),
          operation: "start_rollback",
          toState: "rolling_back",
          reason: "Crash-free rate breached",
          pauseReason: null,
          stageIndex: 2,
          eligibility: null,
          rollbackApproval: {
            actionId: minted.actionId,
            capability: RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY,
            requestSha256: minted.requestSha256,
            authorization: minted.authorization,
          },
          recordTransition: true,
          providerEvidenceGuard: null,
          guardrailEvidenceGuards: [],
          actorId: "operator-2",
        });
      }),
    );

    await expect(
      binding.commandReleaseTrain(
        applicationId,
        trainId,
        {
          requestId: IdempotencyKeySchema.parse(
            "rollback-command-stale-decision-1",
          ),
          expectedRevision: 3,
          action: "start_rollback",
          reason: "Crash-free rate breached",
          externalActionId: minted.actionId,
        },
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(ReleaseTrainConflictError);

    // Only the command that committed first stands, at the revision it left.
    const after = await trains.get(applicationId, trainId);
    expect(after?.state).toBe("rolling_back");
    expect(after?.revision).toBe(3);
    const transitions = await sql<{ count: string }[]>`
      SELECT count(*)::text AS count FROM release_train_transitions
       WHERE application_id = ${applicationId} AND train_id = ${trainId}
         AND action = 'start_rollback'
    `;
    expect(transitions[0]?.count).toBe("1");
  });

  it("mints for a request ID at the contract's maximum length", async () => {
    const trainId = await pausedTrain("rollback-authorization-create-5");
    // The composed key is what the external action stores, so the longest
    // request ID the contract accepts must still land an acceptable key.
    const requestId = IdempotencyKeySchema.parse(`r${"a".repeat(199)}`);

    const minted = await commands.requestReleaseTrainRollbackAuthorization(
      applicationId,
      trainId,
      { requestId },
      "operator-1",
    );

    const key = rollbackKey(trainId, requestId);
    expect(key.length).toBeLessThanOrEqual(200);
    const rows = await sql<{ idempotency_key: string }[]>`
      SELECT idempotency_key FROM external_actions
       WHERE application_id = ${applicationId} AND id = ${minted.actionId}
    `;
    expect(rows.map((row) => row.idempotency_key)).toEqual([key]);
  });

  it("reports one of two concurrent mints as the replay", async () => {
    const trainId = await pausedTrain("rollback-authorization-create-6");
    const requestId = IdempotencyKeySchema.parse(
      "rollback-authorization-request-6",
    );

    const [first, second] = await Promise.all([
      commands.requestReleaseTrainRollbackAuthorization(
        applicationId,
        trainId,
        { requestId },
        "operator-1",
      ),
      commands.requestReleaseTrainRollbackAuthorization(
        applicationId,
        trainId,
        { requestId },
        "operator-1",
      ),
    ]);

    // Both requests are one logical operation: whichever loses the insert race
    // gets the winner's approval back, and reports it as the replay it is.
    expect(first.actionId).toBe(second.actionId);
    expect(first.approvalId).toBe(second.approvalId);
    expect([first.replayed, second.replayed].sort()).toEqual([false, true]);
    const rows = await sql<{ count: string }[]>`
      SELECT count(*)::text AS count FROM external_actions
       WHERE application_id = ${applicationId}
         AND idempotency_key = ${rollbackKey(trainId, requestId)}
    `;
    expect(rows[0]?.count).toBe("1");
  });

  it("replays a committed approval the racing request's lookup missed", async () => {
    const trainId = await pausedTrain("rollback-authorization-create-7");
    const requestId = IdempotencyKeySchema.parse(
      "rollback-authorization-request-7",
    );
    const committed = await commands.requestReleaseTrainRollbackAuthorization(
      applicationId,
      trainId,
      { requestId },
      "operator-1",
    );

    // The pause this approval authorized is consumed between the racing
    // request's read of the train and its proposal, so a proposal evaluated now
    // would refuse the pause it no longer finds. The request is the same
    // logical operation either way, so it gets the committed approval back
    // instead of a conflict for the approval's own success.
    const racing = buildCommands(
      storeWithCommitAfterRead(async () => {
        await sql`
          UPDATE release_trains
             SET state = 'rolling_out', revision = revision + 1,
                 updated_at = now()
           WHERE application_id = ${applicationId} AND id = ${trainId}
        `;
      }),
      storeMissingFirstLookup(),
    );

    const retried = await racing.requestReleaseTrainRollbackAuthorization(
      applicationId,
      trainId,
      { requestId },
      "operator-1",
    );

    expect(retried.replayed).toBe(true);
    expect(retried.actionId).toBe(committed.actionId);
    expect(retried.approvalId).toBe(committed.approvalId);
    const rows = await sql<{ count: string }[]>`
      SELECT count(*)::text AS count FROM external_actions
       WHERE application_id = ${applicationId}
         AND idempotency_key = ${rollbackKey(trainId, requestId)}
    `;
    expect(rows[0]?.count).toBe("1");
  });
}
