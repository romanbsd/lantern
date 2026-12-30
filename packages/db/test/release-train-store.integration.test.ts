import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  IdempotencyKeySchema,
  ReleaseTrainIdSchema,
  CampaignIdSchema,
  EvidenceIdSchema,
  ReleaseArtifactIdSchema,
  RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY,
  type ApplicationId,
  type CreateReleaseTrainRequest,
  type DeliveryGatePolicy,
  type DeliveryGateReport,
  type ReleaseTrainCommandResult,
  type ReleaseTrainDetail,
  type ReleaseTrainObservationAssessment,
  type ReleaseTrainRollbackApproval,
} from "@lantern/contracts";
import {
  buildDeliveryGateEvidenceContent,
  evaluateDeliveryGate,
} from "@lantern/core";
import { canonicalSha256 } from "../src/canonical-json.js";
import {
  EvidenceIdempotencyConflictError,
  PostgresEvidenceStore,
  deriveIdempotentEvidenceId,
} from "../src/evidence-store.js";
import {
  PostgresReleaseTrainStore,
  ReleaseTrainConflictError,
  ReleaseTrainNotFoundError,
  ReleaseTrainPolicyError,
  type ReleaseTrainCommandStoreInput,
  type ReleaseTrainGuardrailSampleStoreInput,
  type ReleaseTrainObservationStoreInput,
} from "../src/release-train-store.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("release train PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_release_train_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "fbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const applicationId = "83333333-3333-4333-8333-333333333333";
  const otherApplicationId = "84444444-4444-4444-8444-444444444444";
  const campaignId = CampaignIdSchema.parse(
    "95555555-5555-4555-8555-555555555555",
  );
  const otherCampaignId = CampaignIdSchema.parse(
    "96666666-6666-4666-8666-666666666666",
  );
  const artifactId = ReleaseArtifactIdSchema.parse(
    "97777777-7777-4777-8777-777777777777",
  );
  const foreignArtifactId = ReleaseArtifactIdSchema.parse(
    "98888888-8888-4888-8888-888888888888",
  );
  const artifactEvidenceId = "a4444444-4444-4444-8444-444444444444";
  const foreignArtifactEvidenceId = "a4744444-4444-4444-8444-444444444444";
  const gateEvidenceId = EvidenceIdSchema.parse(
    "a5555555-5555-4555-8555-555555555555",
  );
  const externalActionId = "a6666666-6666-4666-8666-666666666666";
  const rollbackActionId = "a6777777-7777-4777-8777-777777777777";
  const artifactSha256 = "1".repeat(64);
  const externalActionRequestSha256 = "6".repeat(64);
  const rollbackActionRequestSha256 = "9".repeat(64);
  const artifactCommitSha = "abcdef1234567890abcdef1234567890abcdef12";
  let sql: ReturnType<typeof postgres>;

  /**
   * The delivery gate the trains pin. A rollout re-reads the evidence row and
   * re-derives the decision digest, so this has to be a real gate document
   * whose report names the artifact's CI commit.
   */
  const gateReport = {
    requestId: "bbbbbbbb-5555-4555-8555-555555555555",
    repository: { url: "https://github.com/example/repo", path: null },
    commitSha: artifactCommitSha,
    ref: "refs/heads/main",
    ci: {
      provider: "github",
      runId: "1",
      runUrl: "https://github.com/example/repo/actions/runs/1",
      workflow: "ci",
      attempt: 1,
      startedAt: "2026-09-10T23:40:00.000Z",
      completedAt: "2026-09-10T23:50:00.000Z",
    },
    producer: { kind: "bot", id: "ci" },
    reviewer: null,
    sources: [
      {
        kind: "tests",
        status: "passed",
        passed: 1,
        failed: 0,
        skipped: 0,
        errored: 0,
        durationMs: 1,
        suiteCount: 1,
      },
    ],
    sourceArtifacts: [],
    completedAt: "2026-09-10T23:50:00.000Z",
  } as unknown as DeliveryGateReport;
  const gatePolicy = {
    policyKey: "default",
    revision: 1,
    maxReportAgeSeconds: 31_536_000,
    requiredSourceKinds: ["tests"],
    requireIndependentReview: false,
    minTestCount: 1,
    minLineCoverageBps: 0,
    minBranchCoverageBps: 0,
    maxNewFindingsBySeverity: {
      critical: 0,
      high: 0,
      medium: 0,
      low: 0,
      unknown: 0,
    },
    alwaysBlockSeverities: [],
    nonPassingSourceHandling: {
      skipped: "inconclusive",
      cancelled: "inconclusive",
      error: "inconclusive",
      unsupported: "inconclusive",
    },
    baselineEvidenceId: null,
    baselineContentSha256: null,
    allowedTools: [],
  } as unknown as DeliveryGatePolicy;
  // Evaluated when the suite loads, then read back by rollouts that run within
  // the train's own maximum age; the report itself is old by policy design.
  const gateDecision = evaluateDeliveryGate(
    gateReport,
    gatePolicy,
    null,
    new Date().toISOString(),
  );
  const decisionSha256 = canonicalSha256(gateDecision);
  const gateContent = buildDeliveryGateEvidenceContent({
    applicationId: applicationId as ApplicationId,
    requestId: "cccccccc-5555-4555-8555-555555555555",
    report: gateReport,
    policy: gatePolicy,
    baseline: null,
    decision: gateDecision,
  });

  beforeAll(async () => {
    const setup = postgres(databaseUrl, { max: 1, prepare: false });
    await setup.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await setup.unsafe(`SET search_path TO ${quote(schema)}, public`);
    const source = readdirSync(new URL("../migrations/", import.meta.url))
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort()
      .map((name) =>
        readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"),
      )
      .join("\n");
    await setup.unsafe(source);
    await setup`INSERT INTO companies (id, slug, name, status) VALUES (${companyId}, 'train-company', 'Train Company', 'active')`;
    await setup`
      INSERT INTO applications
        (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
        (${applicationId}, ${companyId}, 'train-app', 'Train App', 'active', 1000000),
        (${otherApplicationId}, ${companyId}, 'other-train-app', 'Other App', 'active', 1000000)
    `;
    await setup`
      INSERT INTO campaigns
        (application_id, id, name, status, brief, created_by)
      VALUES
        (${applicationId}, ${campaignId}, '2.5 launch', 'active', ${setup.json({
          objective: "Ship safely",
          audience: "Growers",
          message: "Reliable release",
          offer: null,
          constraints: [],
        })}, 'operator-1'),
        (${otherApplicationId}, ${otherCampaignId}, 'other launch', 'active', ${setup.json(
          {
            objective: "Other",
            audience: "Other",
            message: "Other",
            offer: null,
            constraints: [],
          },
        )}, 'operator-1')
    `;
    await setup`
      INSERT INTO evidence_records
        (application_id, id, company_id, source, observed_at, content,
         content_sha256, confidence, sensitivity, trace_id, created_by_kind,
         created_by_id)
      VALUES
        (${applicationId}, ${artifactEvidenceId}, ${companyId}, 'ci',
         '2026-09-09T00:00:00.000Z', ${setup.json({ kind: "release_artifact_attestation" })},
         ${"3".repeat(64)}, 1, 'internal', ${randomUUID()}, 'service', 'ci'),
        (${otherApplicationId}, ${foreignArtifactEvidenceId}, ${companyId}, 'ci',
         '2026-09-09T00:00:00.000Z', ${setup.json({ kind: "release_artifact_attestation" })},
         ${"5".repeat(64)}, 1, 'internal', ${randomUUID()}, 'service', 'ci')
    `;
    // The delivery gate the train pins. Transitions into a rollout re-read this
    // row, so it must exist with no expiry for the fixtures to stay eligible.
    await setup`
      INSERT INTO evidence_records
        (application_id, id, company_id, source, observed_at, content,
         content_sha256, confidence, sensitivity, trace_id, created_by_kind,
         created_by_id)
      VALUES
        (${applicationId}, ${gateEvidenceId}, ${companyId},
         'engineering:delivery_gate',
         '2026-09-09T00:00:00.000Z', ${setup.json(gateContent)},
         ${canonicalSha256(gateContent)}, 1, 'internal', ${randomUUID()}, 'service', 'release-gate')
    `;
    for (const [appId, campaign, id, version, evidenceId] of [
      [applicationId, campaignId, artifactId, "2.5.0", artifactEvidenceId],
      [
        otherApplicationId,
        otherCampaignId,
        foreignArtifactId,
        "9.9.9",
        foreignArtifactEvidenceId,
      ],
    ] as const) {
      await setup`
        INSERT INTO release_artifacts
          (application_id, id, campaign_id, platform, kind, version_name,
           build_number, download_url, sha256, byte_size, ci_provenance, status,
           revision, artifact_evidence_id, test_evidence_ids, observed_sha256,
           observed_byte_size, verified_at, verified_by, request_id,
           request_sha256, created_by)
        VALUES
          (${appId}, ${id}, ${campaign}, 'google_play', 'aab', ${version}, '250',
           ${`https://ci.example/artifacts/${version}.aab`}, ${artifactSha256}, 1024,
           ${setup.json({
             provider: "github-actions",
             repository: "roman/spore",
             workflow: "release",
             runId: "250",
             runUrl: "https://github.com/roman/spore/actions/runs/250",
             commitSha: artifactCommitSha,
             ref: "refs/tags/v2.5.0",
           })},
           'verified', 2, ${evidenceId}, ARRAY[${evidenceId}]::uuid[],
           ${artifactSha256}, 1024, now(), 'operator-1', ${`artifact-${version}`},
           ${"4".repeat(64)}, 'operator-1')
      `;
    }
    await setup`
      INSERT INTO external_actions
        (application_id, id, company_id, action_type, idempotency_key, request,
         request_sha256, status, trace_id)
      VALUES
        (${applicationId}, ${externalActionId}, ${companyId},
         'release.submit.google_play', 'release-submission-2.5.0',
         ${setup.json({ track: "internal" })}, ${externalActionRequestSha256},
         'approved', ${randomUUID()}),
        (${applicationId}, ${rollbackActionId}, ${companyId},
         ${RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY}, 'release-rollback-2.5.0',
         ${setup.json({ track: "internal" })}, ${rollbackActionRequestSha256},
         'approved', ${randomUUID()})
    `;
    await setup`
      INSERT INTO application_controls
        (application_id, external_actions_enabled, publishing_enabled)
      VALUES
        (${applicationId}, true, true),
        (${otherApplicationId}, true, true)
    `;
    await setup.end({ timeout: 5 });
    sql = postgres(databaseUrl, {
      max: 4,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  function createRequest(
    requestId: string,
    artifact = artifactId,
  ): CreateReleaseTrainRequest {
    return {
      requestId: IdempotencyKeySchema.parse(requestId),
      campaignId,
      artifactId: artifact,
      owner: { kind: "agent", id: "aso-release-manager" },
      gate: { evidenceId: gateEvidenceId, decisionSha256, maxAgeSeconds: 3600 },
      externalActionId,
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
        requiresApproval: true,
        reconciledProviderStates: ["not_applied"],
      },
      observationMaxAgeSeconds: 600,
    };
  }

  /** The artifact revision the fixture's approving submission names. */
  const artifactBinding = { revision: 2, sha256: artifactSha256 };

  async function newTrain(
    requestId: string,
  ): Promise<ReleaseTrainCommandResult> {
    return new PostgresReleaseTrainStore(sql).create(
      applicationId,
      createRequest(requestId),
      "operator-1",
      artifactBinding,
    );
  }

  function commandInput(
    trainId: string,
    overrides: Partial<ReleaseTrainCommandStoreInput> = {},
  ): ReleaseTrainCommandStoreInput {
    return {
      applicationId,
      trainId,
      requestId: `command-${randomUUID()}`,
      expectedRevision: 1,
      requestSha256: canonicalSha256({ trainId, overrides: randomUUID() }),
      operation: "mark_eligible",
      toState: "eligible",
      reason: null,
      pauseReason: null,
      stageIndex: 0,
      eligibility: null,
      rollbackApproval: null,
      recordTransition: true,
      providerEvidenceGuard: null,
      guardrailEvidenceGuards: [],
      actorId: "operator-1",
      ...overrides,
    };
  }

  function assessment(
    overrides: Partial<ReleaseTrainObservationAssessment> = {},
  ): ReleaseTrainObservationAssessment {
    return {
      usable: true,
      stale: false,
      beforeStage: false,
      attested: true,
      stageKey: "internal",
      stageIndex: 0,
      providerState: "applied",
      breaches: [],
      unconfirmedMetrics: [],
      pauseRequired: false,
      pauseReason: null,
      advancesStage: false,
      ...overrides,
    };
  }

  function observationInput(
    trainId: string,
    overrides: Partial<ReleaseTrainObservationStoreInput> = {},
  ): ReleaseTrainObservationStoreInput {
    const requestId = `observe-${randomUUID()}`;
    return {
      applicationId,
      trainId,
      requestId,
      expectedRevision: 1,
      requestSha256: canonicalSha256({ requestId }),
      observation: {
        observationId: randomUUID(),
        observedAt: new Date().toISOString(),
        stageKey: "internal",
        source: {
          kind: "provider",
          reference: randomUUID(),
          externalActionId: null,
        },
        providerState: "applied",
        providerReference: "track-1",
        metrics: [{ metricKey: "crash_free_rate", value: 0.999 }],
        assessment: assessment(),
      },
      toState: "rolling_out",
      stageIndex: 0,
      pauseReason: null,
      transition: false,
      providerEvidenceGuard: null,
      guardrailEvidenceGuards: [],
      reason: null,
      issues: [],
      actorId: "operator-1",
      ...overrides,
    };
  }

  it("captures immutable intent and stays scoped to its application", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const created = await newTrain("train-create-000001");

    expect(created.replayed).toBe(false);
    expect(created.eligibility).toBeNull();
    expect(created.train).toMatchObject({
      applicationId,
      state: "draft",
      revision: 1,
      stageIndex: 0,
      pauseReason: null,
      rollbackReason: null,
      lastObservationAt: null,
      createdBy: "operator-1",
    });
    expect(created.train.intent).toMatchObject({
      artifactId,
      artifactRevision: 2,
      artifactSha256,
      campaignId,
      platform: "google_play",
      externalAction: {
        actionId: externalActionId,
        capability: "release.submit.google_play",
        requestSha256: externalActionRequestSha256,
      },
      observationMaxAgeSeconds: 600,
    });
    expect(
      created.train.intent.rolloutStages.map((stage) => stage.stageKey),
    ).toEqual(["internal", "beta", "production"]);

    const detail = await store.detail(applicationId, created.train.id);
    expect(detail?.transitions).toEqual([]);
    expect(detail?.observations).toEqual([]);

    await expect(
      store.get(otherApplicationId, created.train.id),
    ).resolves.toBeNull();
    await expect(
      store.detail(otherApplicationId, created.train.id),
    ).resolves.toBeNull();
    await expect(store.list(otherApplicationId)).resolves.toEqual([]);
    await expect(store.list(applicationId)).resolves.toHaveLength(1);
  });

  it("replays a create with the same request ID and rejects a changed payload", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const request = createRequest("train-create-000002");
    const first = await store.create(
      applicationId,
      request,
      "operator-1",
      artifactBinding,
    );
    const replay = await store.create(
      applicationId,
      request,
      "operator-1",
      artifactBinding,
    );

    expect(replay.replayed).toBe(true);
    expect(replay.train.id).toBe(first.train.id);
    expect(replay.train.revision).toBe(1);

    const trains = await store.list(applicationId);
    expect(trains.filter((train) => train.id === first.train.id)).toHaveLength(
      1,
    );

    await expect(
      store.create(
        applicationId,
        { ...request, observationMaxAgeSeconds: 601 },
        "operator-1",
        artifactBinding,
      ),
    ).rejects.toBeInstanceOf(ReleaseTrainConflictError);
  });

  it("reads a recorded create before revalidating moved state", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const request = createRequest("train-create-000010");
    const first = await store.create(
      applicationId,
      request,
      "operator-1",
      artifactBinding,
    );
    const requestSha256 = canonicalSha256({ applicationId, ...request });

    // The pinned artifact is superseded after the create committed, so any
    // re-validation of the binding would reject the retry the ledger recorded.
    await sql`
      UPDATE release_artifacts
         SET revision = revision + 1, sha256 = ${"f".repeat(64)}
       WHERE application_id = ${applicationId} AND id = ${artifactId}
    `;
    try {
      const replay = await store.replayCreate(
        applicationId,
        request.requestId,
        requestSha256,
      );
      expect(replay).toMatchObject({ replayed: true });
      expect(replay?.train.id).toBe(first.train.id);
      expect(replay?.train.intent.artifactSha256).toBe(artifactSha256);

      await expect(
        store.replayCreate(applicationId, request.requestId, "0".repeat(64)),
      ).rejects.toBeInstanceOf(ReleaseTrainConflictError);
      await expect(
        store.replayCreate(applicationId, "train-create-000011", requestSha256),
      ).resolves.toBeNull();

      // A request ID a command already used is a conflict, never a create replay.
      // The committed command stands in for any ledger entry, so it neither
      // claims eligibility nor changes state: the artifact above is stale.
      const applied = await store.applyCommand(
        commandInput(first.train.id, {
          requestId: "command-reused-000001",
          requestSha256: "1".repeat(64),
          toState: "draft",
          recordTransition: false,
        }),
      );
      expect(applied.replayed).toBe(false);
      await expect(
        store.replayCreate(
          applicationId,
          "command-reused-000001",
          "1".repeat(64),
        ),
      ).rejects.toBeInstanceOf(ReleaseTrainConflictError);
      await expect(
        store.create(applicationId, request, "operator-1", artifactBinding),
      ).resolves.toMatchObject({
        replayed: true,
        train: { id: first.train.id },
      });
    } finally {
      await sql`
        UPDATE release_artifacts
           SET revision = 2, sha256 = ${artifactSha256}
         WHERE application_id = ${applicationId} AND id = ${artifactId}
      `;
    }
  });

  it("refuses artifacts outside the application or campaign", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    await expect(
      store.create(
        applicationId,
        createRequest("train-create-000003", foreignArtifactId),
        "operator-1",
        artifactBinding,
      ),
    ).rejects.toBeInstanceOf(ReleaseTrainNotFoundError);

    await expect(
      store.create(
        applicationId,
        {
          ...createRequest("train-create-000004"),
          campaignId: otherCampaignId,
        },
        "operator-1",
        artifactBinding,
      ),
    ).rejects.toBeInstanceOf(ReleaseTrainPolicyError);
  });

  it("applies compare-and-set commands and rejects a stale revision", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const created = await newTrain("train-command-000001");
    const trainId = created.train.id;

    await expect(
      store.applyCommand(
        commandInput(trainId, { expectedRevision: 2, toState: "eligible" }),
      ),
    ).rejects.toBeInstanceOf(ReleaseTrainConflictError);

    const marked = await store.applyCommand(commandInput(trainId));
    expect(marked.train).toMatchObject({ state: "eligible", revision: 2 });

    const detail = await store.detail(applicationId, trainId);
    expect(detail?.transitions).toEqual([
      expect.objectContaining({
        sequence: 1,
        fromState: "draft",
        toState: "eligible",
        action: "mark_eligible",
        actorId: "operator-1",
      }),
    ]);

    await expect(
      store.applyCommand(
        commandInput(trainId, {
          expectedRevision: 1,
          operation: "start_rollout",
          toState: "rolling_out",
        }),
      ),
    ).rejects.toBeInstanceOf(ReleaseTrainConflictError);
  });

  it("lets exactly one of two concurrent commands win the revision", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const created = await newTrain("train-concurrent-000001");
    const trainId = created.train.id;

    const outcomes = await Promise.allSettled([
      store.applyCommand(
        commandInput(trainId, { requestId: `command-a-${randomUUID()}` }),
      ),
      store.applyCommand(
        commandInput(trainId, { requestId: `command-b-${randomUUID()}` }),
      ),
    ]);

    const fulfilled = outcomes.filter(
      (outcome) => outcome.status === "fulfilled",
    );
    const rejected = outcomes.filter(
      (outcome) => outcome.status === "rejected",
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0]! as PromiseRejectedResult).reason).toBeInstanceOf(
      ReleaseTrainConflictError,
    );

    const detail = await store.detail(applicationId, trainId);
    expect(detail?.train.revision).toBe(2);
    expect(detail?.transitions).toHaveLength(1);
  });

  it("replays an accepted command instead of re-applying it", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const created = await newTrain("train-idempotent-000001");
    const trainId = created.train.id;
    const input = commandInput(trainId);

    const first = await store.applyCommand(input);
    const replay = await store.applyCommand(input);
    expect(replay.replayed).toBe(true);
    expect(replay.train.revision).toBe(first.train.revision);

    const detail = await store.detail(applicationId, trainId);
    expect(detail?.train.revision).toBe(2);
    expect(detail?.transitions).toHaveLength(1);

    await expect(
      store.applyCommand({
        ...input,
        requestSha256: canonicalSha256({
          requestId: input.requestId,
          drift: true,
        }),
      }),
    ).rejects.toBeInstanceOf(ReleaseTrainConflictError);
  });

  it("replays a committed command before the current state forbids it", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const created = await newTrain("train-replay-000001");
    const trainId = created.train.id;
    const input = commandInput(trainId, {
      operation: "start_rollout",
      toState: "rolling_out",
    });
    const applied = await store.applyCommand(input);
    expect(applied.train.state).toBe("rolling_out");

    const replay = await store.replayCommand(
      applicationId,
      trainId,
      input.requestId,
      input.requestSha256,
      "start_rollout",
    );
    expect(replay).toMatchObject({
      replayed: true,
      train: { state: "rolling_out", revision: applied.train.revision },
    });

    await expect(
      store.replayCommand(
        applicationId,
        trainId,
        input.requestId,
        input.requestSha256,
        "pause",
      ),
    ).rejects.toBeInstanceOf(ReleaseTrainConflictError);

    await expect(
      store.replayCommand(
        applicationId,
        trainId,
        `command-missing-${randomUUID()}`,
        canonicalSha256({ requestId: "command-missing" }),
        "start_rollout",
      ),
    ).resolves.toBeNull();

    const observation = observationInput(trainId, { expectedRevision: 2 });
    await store.recordObservation(observation);
    await expect(
      store.replayCommand(
        applicationId,
        trainId,
        observation.requestId,
        observation.requestSha256,
        "start_rollout",
      ),
    ).rejects.toBeInstanceOf(ReleaseTrainConflictError);
  });

  it("refuses to pin an external action outside the application", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    await expect(
      store.create(
        otherApplicationId,
        {
          ...createRequest("train-create-000005", foreignArtifactId),
          campaignId: otherCampaignId,
        },
        "operator-1",
        artifactBinding,
      ),
    ).rejects.toMatchObject({ code: "external_action_missing" });
  });

  it("records a no-op evaluation without rewriting state", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const created = await newTrain("train-noop-000001");
    const trainId = created.train.id;

    const noop = await store.applyCommand(
      commandInput(trainId, {
        operation: "start_rollout",
        toState: "rolling_out",
        recordTransition: false,
      }),
    );
    expect(noop.train).toMatchObject({ state: "draft", revision: 2 });

    const detail = await store.detail(applicationId, trainId);
    expect(detail?.transitions).toEqual([]);
  });

  it("preserves a stale observation without changing state", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const created = await newTrain("train-stale-000001");
    const trainId = created.train.id;

    const recorded = await store.recordObservation(
      observationInput(trainId, {
        toState: "draft",
        observation: {
          ...observationInput(trainId).observation,
          observedAt: "2026-08-01T00:00:00.000Z",
          providerState: "rejected",
          assessment: assessment({
            usable: false,
            stale: true,
            providerState: "rejected",
          }),
        },
      }),
    );

    expect(recorded.train).toMatchObject({
      state: "draft",
      revision: 2,
      stageIndex: 0,
    });
    expect(recorded.assessment.stale).toBe(true);

    const detail = await store.detail(applicationId, trainId);
    expect(detail?.transitions).toEqual([]);
    expect(detail?.observations).toHaveLength(1);
    expect(detail?.observations[0]).toMatchObject({
      providerState: "rejected",
      assessment: expect.objectContaining({ stale: true, usable: false }),
    });
  });

  it("walks a train through rollout, pause, rollback, and lineage", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const created = await newTrain("train-lifecycle-000001");
    const trainId = created.train.id;

    await store.applyCommand(commandInput(trainId));
    await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 2,
        operation: "start_rollout",
        toState: "rolling_out",
      }),
    );

    const advanced = await store.recordObservation(
      observationInput(trainId, {
        expectedRevision: 3,
        stageIndex: 1,
        transition: true,
        observation: {
          ...observationInput(trainId).observation,
          assessment: assessment({ stageIndex: 0, advancesStage: true }),
        },
      }),
    );
    expect(advanced.train).toMatchObject({
      state: "rolling_out",
      revision: 4,
      stageIndex: 1,
    });

    const paused = await store.recordObservation(
      observationInput(trainId, {
        expectedRevision: 4,
        toState: "paused",
        stageIndex: 1,
        pauseReason: "provider_state_ambiguous",
        transition: true,
        observation: {
          ...observationInput(trainId).observation,
          stageKey: "beta",
          providerState: "ambiguous",
          assessment: assessment({
            stageKey: "beta",
            stageIndex: 1,
            providerState: "ambiguous",
            pauseRequired: true,
            pauseReason: "provider_state_ambiguous",
          }),
        },
      }),
    );
    expect(paused.train).toMatchObject({
      state: "paused",
      revision: 5,
      pauseReason: "provider_state_ambiguous",
      lastObservationAt: expect.any(String),
    });

    const rollingBack = await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 5,
        operation: "start_rollback",
        toState: "rolling_back",
        stageIndex: 1,
        reason: "Ambiguous provider state",
        pauseReason: null,
      }),
    );
    expect(rollingBack.train).toMatchObject({
      state: "rolling_back",
      revision: 6,
      rollbackReason: "Ambiguous provider state",
      pauseReason: null,
    });

    const finished = await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 6,
        operation: "finish_rollback",
        toState: "rolled_back",
        stageIndex: 1,
        reason: null,
      }),
    );
    expect(finished.train).toMatchObject({ state: "rolled_back", revision: 7 });

    const detail = await store.detail(applicationId, trainId);
    expect(
      detail?.transitions.map((transition) => [
        transition.sequence,
        transition.action,
        transition.fromState,
        transition.toState,
      ]),
    ).toEqual([
      [1, "mark_eligible", "draft", "eligible"],
      [2, "start_rollout", "eligible", "rolling_out"],
      [3, "observe", "rolling_out", "rolling_out"],
      [4, "observe", "rolling_out", "paused"],
      [5, "start_rollback", "paused", "rolling_back"],
      [6, "finish_rollback", "rolling_back", "rolled_back"],
    ]);
    expect(detail?.observations).toHaveLength(2);
    expect(
      detail?.observations.map(
        (observation) => observation.assessment.advancesStage,
      ),
    ).toEqual([true, false]);
  });

  function rollbackApproval(
    trainId: string,
    trainRevision: number,
  ): ReleaseTrainRollbackApproval {
    return {
      actionId: rollbackActionId,
      capability: RELEASE_TRAIN_ROLLBACK_AUTHORIZATION_CAPABILITY,
      requestSha256: rollbackActionRequestSha256,
      authorization: {
        trainId: ReleaseTrainIdSchema.parse(trainId),
        campaignId,
        artifactId,
        artifactSha256,
        stageKey: "internal",
        trainRevision,
      },
    };
  }

  it("persists the rollback approval with the transition that used it", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const created = await newTrain("train-rollback-approval-000001");
    const trainId = created.train.id;
    const approval = rollbackApproval(trainId, 4);

    await store.applyCommand(commandInput(trainId));
    await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 2,
        operation: "start_rollout",
        toState: "rolling_out",
      }),
    );
    await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 3,
        operation: "pause",
        toState: "paused",
        reason: "Operator decision",
        pauseReason: "operator_request",
      }),
    );
    const rollingBack = await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 4,
        operation: "start_rollback",
        toState: "rolling_back",
        reason: "Breach",
        rollbackApproval: approval,
      }),
    );
    expect(rollingBack.train.state).toBe("rolling_back");

    const detail = await store.detail(applicationId, trainId);
    expect(detail?.transitions.at(-1)).toMatchObject({
      action: "start_rollback",
      rollbackApproval: approval,
    });
    expect(
      detail?.transitions.filter(
        (transition) => transition.rollbackApproval !== null,
      ),
    ).toHaveLength(1);

    // The event written in the same transaction as the state change carries the
    // authorization too, so lineage does not depend on an audit sink.
    const events = await sql<
      Array<{ payload: { rollbackApproval?: unknown } }>
    >`
      SELECT payload FROM company_events
       WHERE application_id = ${applicationId}
         AND event_type = 'release_train.start_rollback'
    `;
    expect(events[0]?.payload.rollbackApproval).toEqual(approval);
  });

  it("refuses a rollback whose approving action left its approved status", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const created = await newTrain("train-stale-rollback-approval-000001");
    const trainId = created.train.id;
    await store.applyCommand(commandInput(trainId));
    await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 2,
        operation: "start_rollout",
        toState: "rolling_out",
      }),
    );
    await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 3,
        operation: "pause",
        toState: "paused",
        reason: "Operator decision",
        pauseReason: "operator_request",
      }),
    );

    // The service read this approval before the command; it failed in between.
    await sql`
      UPDATE external_actions SET status = 'failed'
       WHERE application_id = ${applicationId} AND id = ${rollbackActionId}
    `;
    try {
      await expect(
        store.applyCommand(
          commandInput(trainId, {
            expectedRevision: 4,
            operation: "start_rollback",
            toState: "rolling_back",
            reason: "Breach",
            rollbackApproval: rollbackApproval(trainId, 4),
          }),
        ),
      ).rejects.toMatchObject({ code: "rollback_approval_not_approved" });

      const detail = await store.detail(applicationId, trainId);
      expect(detail?.train).toMatchObject({ state: "paused", revision: 4 });
      expect(detail?.transitions).toHaveLength(3);
    } finally {
      await sql`
        UPDATE external_actions SET status = 'approved'
         WHERE application_id = ${applicationId} AND id = ${rollbackActionId}
      `;
    }
  });

  it("rejects a rollback approval recorded on a transition that is not a rollback", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const created = await newTrain("train-approval-check-000001");
    const trainId = created.train.id;
    await store.applyCommand(commandInput(trainId));

    await expect(
      sql`
        INSERT INTO release_train_transitions (
          application_id, train_id, sequence, from_state, to_state, action,
          reason, pause_reason, stage_index, actor_id, request_id, occurred_at,
          rollback_approval
        ) VALUES (
          ${applicationId}, ${trainId}, 2, 'eligible', 'rolling_out',
          'start_rollout', null, null, 0, 'operator-1',
          ${`forced-${randomUUID()}`}, now(),
          ${sql.json({ actionId: externalActionId })}
        )
      `,
    ).rejects.toThrow(/release_train_transitions_rollback_approval_check/);
  });

  it("rejects a rollback approval minted for the pause a resume already left", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const created = await newTrain("train-stale-pause-approval-000001");
    const trainId = created.train.id;
    await store.applyCommand(commandInput(trainId));
    await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 2,
        operation: "start_rollout",
        toState: "rolling_out",
      }),
    );
    await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 3,
        operation: "pause",
        toState: "paused",
        reason: "Operator decision",
        pauseReason: "operator_request",
      }),
    );

    // The service read this approval while the train was paused at revision 3;
    // the pause was resumed and re-entered, so revision 4 is a later pause.
    await expect(
      store.applyCommand(
        commandInput(trainId, {
          expectedRevision: 4,
          operation: "start_rollback",
          toState: "rolling_back",
          reason: "Breach",
          rollbackApproval: rollbackApproval(trainId, 3),
        }),
      ),
    ).rejects.toMatchObject({ code: "rollback_approval_binding_mismatch" });

    const detail = await store.detail(applicationId, trainId);
    expect(detail?.train).toMatchObject({ state: "paused", revision: 4 });
    expect(detail?.transitions).toHaveLength(3);
  });

  it("refuses to enter a rollout once the kill switch is engaged", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const eligible = await newTrain("train-kill-switch-eligible-000001");
    const paused = await newTrain("train-kill-switch-paused-000001");
    await store.applyCommand(commandInput(eligible.train.id));
    await store.applyCommand(commandInput(paused.train.id));
    await store.applyCommand(
      commandInput(paused.train.id, {
        expectedRevision: 2,
        operation: "start_rollout",
        toState: "rolling_out",
      }),
    );
    await store.applyCommand(
      commandInput(paused.train.id, {
        expectedRevision: 3,
        operation: "pause",
        toState: "paused",
        reason: "Operator decision",
        pauseReason: "operator_request",
      }),
    );

    await sql`
      UPDATE application_controls
         SET external_actions_enabled = false, publishing_enabled = false
       WHERE application_id = ${applicationId}
    `;
    try {
      await expect(
        store.applyCommand(
          commandInput(eligible.train.id, {
            expectedRevision: 2,
            operation: "start_rollout",
            toState: "rolling_out",
          }),
        ),
      ).rejects.toMatchObject({ code: "kill_switch_engaged" });
      await expect(
        store.applyCommand(
          commandInput(paused.train.id, {
            expectedRevision: 4,
            operation: "resume",
            toState: "rolling_out",
            reason: "Guardrails recovered",
          }),
        ),
      ).rejects.toMatchObject({ code: "kill_switch_engaged" });

      // Neither command left a transition or a revision bump behind.
      const detail = await store.detail(applicationId, eligible.train.id);
      expect(detail?.train).toMatchObject({ state: "eligible", revision: 2 });
      expect(detail?.transitions).toHaveLength(1);
    } finally {
      await sql`
        UPDATE application_controls
           SET external_actions_enabled = true, publishing_enabled = true
         WHERE application_id = ${applicationId}
      `;
    }
  });

  it("refuses a stage advance once the kill switch is engaged", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const created = await newTrain("train-kill-switch-advance-000001");
    const trainId = created.train.id;
    await store.applyCommand(commandInput(trainId));
    await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 2,
        operation: "start_rollout",
        toState: "rolling_out",
      }),
    );

    // The same request is replayed after the switch clears, so the refusal has
    // to leave nothing behind for the retry to collide with.
    const requestId = "observe-kill-switch-advance-000001";
    const advance = observationInput(trainId, {
      requestId,
      requestSha256: canonicalSha256({ requestId }),
      expectedRevision: 3,
      stageIndex: 1,
      transition: true,
      observation: {
        ...observationInput(trainId).observation,
        stageKey: "beta",
        assessment: assessment({
          stageKey: "beta",
          stageIndex: 1,
          advancesStage: true,
        }),
      },
    });

    await sql`
      UPDATE application_controls
         SET publishing_enabled = false
       WHERE application_id = ${applicationId}
    `;
    try {
      await expect(store.recordObservation(advance)).rejects.toMatchObject({
        code: "kill_switch_engaged",
      });
    } finally {
      await sql`
        UPDATE application_controls
           SET external_actions_enabled = true, publishing_enabled = true
         WHERE application_id = ${applicationId}
      `;
    }

    const blocked = await store.detail(applicationId, trainId);
    expect(blocked?.train).toMatchObject({
      state: "rolling_out",
      revision: 3,
      stageIndex: 0,
    });
    expect(blocked?.observations).toHaveLength(0);

    const advanced = await store.recordObservation(advance);
    expect(advanced.replayed).toBe(false);
    expect(advanced.train).toMatchObject({
      state: "rolling_out",
      revision: 4,
      stageIndex: 1,
    });
  });

  it("records a pause behind the kill switch without advancing a stage", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const created = await newTrain("train-kill-switch-pause-000001");
    const trainId = created.train.id;
    await store.applyCommand(commandInput(trainId));
    await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 2,
        operation: "start_rollout",
        toState: "rolling_out",
      }),
    );

    await sql`
      UPDATE applications SET status = 'paused' WHERE id = ${applicationId}
    `;
    try {
      // A breaching observation is still recorded: the switch freezes the
      // rollout, and stopping it is the direction the switch asks for, so its
      // evidence must never be dropped.
      const paused = await store.recordObservation(
        observationInput(trainId, {
          expectedRevision: 3,
          toState: "paused",
          stageIndex: 0,
          pauseReason: "guardrail_breach",
          reason: "Guardrail breached",
          transition: true,
          observation: {
            ...observationInput(trainId).observation,
            assessment: assessment({
              breaches: [
                {
                  metricKey: "crash_free_rate",
                  comparison: "at_least",
                  threshold: 0.995,
                  observedValue: 0.9,
                },
              ],
              pauseRequired: true,
              pauseReason: "guardrail_breach",
            }),
          },
        }),
      );
      expect(paused.train).toMatchObject({
        state: "paused",
        revision: 4,
        stageIndex: 0,
        pauseReason: "guardrail_breach",
      });
    } finally {
      await sql`
        UPDATE applications SET status = 'active' WHERE id = ${applicationId}
      `;
    }

    const detail = await store.detail(applicationId, trainId);
    expect(detail?.observations).toHaveLength(1);
    expect(detail?.transitions.at(-1)).toMatchObject({
      fromState: "rolling_out",
      toState: "paused",
      pauseReason: "guardrail_breach",
      stageIndex: 0,
    });
  });

  it("refuses to enter a rollout once eligibility was lost under it", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const eligible = async (requestId: string) => {
      const created = await newTrain(requestId);
      await store.applyCommand(commandInput(created.train.id));
      return created.train.id;
    };

    const startRollout = (trainId: string) =>
      store.applyCommand(
        commandInput(trainId, {
          expectedRevision: 2,
          operation: "start_rollout",
          toState: "rolling_out",
        }),
      );

    // The artifact was re-verified at a new revision after this train pinned it.
    const artifactTrain = await eligible("train-eligibility-artifact-000001");
    await sql`
      UPDATE release_artifacts
         SET revision = revision + 1, observed_sha256 = ${"7".repeat(64)}
       WHERE application_id = ${applicationId} AND id = ${artifactId}
    `;
    try {
      await expect(startRollout(artifactTrain)).rejects.toMatchObject({
        code: "eligibility_lost",
      });
    } finally {
      await sql`
        UPDATE release_artifacts
           SET revision = revision - 1, observed_sha256 = ${artifactSha256}
         WHERE application_id = ${applicationId} AND id = ${artifactId}
      `;
    }

    // The pinned submission left the statuses that still carry its approval.
    const actionTrain = await eligible("train-eligibility-action-000001");
    await sql`
      UPDATE external_actions SET status = 'failed'
       WHERE application_id = ${applicationId} AND id = ${externalActionId}
    `;
    try {
      await expect(startRollout(actionTrain)).rejects.toMatchObject({
        code: "eligibility_lost",
      });
    } finally {
      await sql`
        UPDATE external_actions SET status = 'approved'
         WHERE application_id = ${applicationId} AND id = ${externalActionId}
      `;
    }

    // The delivery gate the train pinned expired while it waited.
    const gateTrain = await eligible("train-eligibility-gate-000001");
    await sql`
      UPDATE evidence_records SET expires_at = now() - interval '1 minute'
       WHERE application_id = ${applicationId} AND id = ${gateEvidenceId}
    `;
    try {
      await expect(startRollout(gateTrain)).rejects.toMatchObject({
        code: "eligibility_lost",
      });
    } finally {
      await sql`
        UPDATE evidence_records SET expires_at = NULL
         WHERE application_id = ${applicationId} AND id = ${gateEvidenceId}
      `;
    }

    // Every refusal rolled back: each train is still eligible at revision 2.
    for (const trainId of [artifactTrain, actionTrain, gateTrain]) {
      const detail = await store.detail(applicationId, trainId);
      expect(detail?.train).toMatchObject({ state: "eligible", revision: 2 });
      expect(detail?.transitions).toHaveLength(1);
    }
  });

  it("refuses to mark a train eligible once its inputs moved", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const markEligible = (trainId: string) =>
      store.applyCommand(commandInput(trainId));

    // The delivery gate the train pinned expired before `eligible` was written.
    const gateTrain = (await newTrain("train-mark-eligibility-gate-000001"))
      .train.id;
    await sql`
      UPDATE evidence_records SET expires_at = now() - interval '1 minute'
       WHERE application_id = ${applicationId} AND id = ${gateEvidenceId}
    `;
    try {
      await expect(markEligible(gateTrain)).rejects.toMatchObject({
        code: "eligibility_lost",
      });
    } finally {
      await sql`
        UPDATE evidence_records SET expires_at = NULL
         WHERE application_id = ${applicationId} AND id = ${gateEvidenceId}
      `;
    }

    // The artifact was re-verified at a new revision after the train pinned it.
    const artifactTrain = (
      await newTrain("train-mark-eligibility-artifact-000001")
    ).train.id;
    await sql`
      UPDATE release_artifacts
         SET revision = revision + 1, observed_sha256 = ${"7".repeat(64)}
       WHERE application_id = ${applicationId} AND id = ${artifactId}
    `;
    try {
      await expect(markEligible(artifactTrain)).rejects.toMatchObject({
        code: "eligibility_lost",
      });
    } finally {
      await sql`
        UPDATE release_artifacts
           SET revision = revision - 1, observed_sha256 = ${artifactSha256}
         WHERE application_id = ${applicationId} AND id = ${artifactId}
      `;
    }

    // Neither refusal wrote anything: both trains are the drafts they were.
    for (const trainId of [gateTrain, artifactTrain]) {
      const detail = await store.detail(applicationId, trainId);
      expect(detail?.train).toMatchObject({ state: "draft", revision: 1 });
      expect(detail?.transitions).toEqual([]);
    }
  });

  it("judges gate freshness after the locks a command waits on, not before", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const created = await newTrain(`train-gate-clock-${randomUUID()}`);
    const trainId = created.train.id;
    await store.applyCommand(commandInput(trainId));

    // The gate is valid for two more seconds, so a command that starts inside
    // that window may roll out. One that then waits on the gate's own row lock
    // has to be refused when it commits instead of being admitted on the window
    // that was still open when it started.
    await sql`
      UPDATE evidence_records
         SET expires_at = clock_timestamp() + interval '2 seconds'
       WHERE application_id = ${applicationId} AND id = ${gateEvidenceId}
    `;
    const holder = postgres(databaseUrl, {
      max: 1,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
    let locked!: () => void;
    const acquired = new Promise<void>((resolve) => {
      locked = resolve;
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holding = holder.begin(async (transaction) => {
      await transaction`
        SELECT id FROM evidence_records
         WHERE application_id = ${applicationId} AND id = ${gateEvidenceId}
         FOR UPDATE
      `;
      locked();
      await held;
    });
    await acquired;
    try {
      let settled = false;
      const contended = store
        .applyCommand(
          commandInput(trainId, {
            expectedRevision: 2,
            operation: "start_rollout",
            toState: "rolling_out",
          }),
        )
        .finally(() => {
          settled = true;
        })
        .then(
          (result) => ({ ok: true as const, result }),
          (error: unknown) => ({ ok: false as const, error }),
        );

      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(settled).toBe(false);
      // Let the gate expire while the command waits on its row.
      await new Promise((resolve) => setTimeout(resolve, 2_500));

      release();
      const outcome = await contended;
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(outcome.error).toMatchObject({
          code: "eligibility_lost",
          issues: [
            {
              code: "gate_evidence_expired",
              message: expect.any(String) as string,
            },
          ],
        });
      }

      const detail = await store.detail(applicationId, trainId);
      expect(detail?.train).toMatchObject({ state: "eligible", revision: 2 });
      expect(detail?.transitions).toHaveLength(1);
    } finally {
      release();
      await holding;
      await holder.end({ timeout: 5 });
      await sql`
        UPDATE evidence_records SET expires_at = NULL
         WHERE application_id = ${applicationId} AND id = ${gateEvidenceId}
      `;
    }
  }, 15_000);

  it("refuses to resume on a gate whose decision aged out", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const created = await newTrain("train-resume-gate-age-000001");
    const trainId = created.train.id;
    await store.applyCommand(commandInput(trainId));
    await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 2,
        operation: "start_rollout",
        toState: "rolling_out",
      }),
    );
    await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 3,
        operation: "pause",
        toState: "paused",
        reason: "Operator decision",
        pauseReason: "operator_request",
      }),
    );

    // The evidence row keeps no expiry and the decision digest the train
    // pinned is kept consistent, so only the intent's maximum age can reject
    // this resume.
    const agedDecision = {
      ...gateDecision,
      evaluatedAt: "2026-01-01T00:00:00.000Z",
    };
    const agedSha256 = canonicalSha256(agedDecision);
    await sql`
      UPDATE evidence_records
         SET content = ${sql.json({ ...gateContent, decision: agedDecision })}
       WHERE application_id = ${applicationId} AND id = ${gateEvidenceId}
    `;
    await sql`
      UPDATE release_trains
         SET intent = jsonb_set(intent, '{gate,decisionSha256}',
                                to_jsonb(${agedSha256}::text))
       WHERE application_id = ${applicationId} AND id = ${trainId}
    `;
    try {
      await expect(
        store.applyCommand(
          commandInput(trainId, {
            expectedRevision: 4,
            operation: "resume",
            toState: "rolling_out",
            reason: "Guardrails recovered",
          }),
        ),
      ).rejects.toMatchObject({
        code: "eligibility_lost",
        issues: [
          {
            code: "gate_evidence_stale",
            message: expect.any(String) as string,
          },
        ],
      });

      const detail = await store.detail(applicationId, trainId);
      expect(detail?.train).toMatchObject({ state: "paused", revision: 4 });
      expect(detail?.transitions).toHaveLength(3);
    } finally {
      await sql`
        UPDATE evidence_records
           SET content = ${sql.json(gateContent)}
         WHERE application_id = ${applicationId} AND id = ${gateEvidenceId}
      `;
      await sql`
        UPDATE release_trains
           SET intent = jsonb_set(intent, '{gate,decisionSha256}',
                                  to_jsonb(${decisionSha256}::text))
         WHERE application_id = ${applicationId} AND id = ${trainId}
      `;
    }
  });

  it("refuses a repeated observation ID and notes the refusal in lineage", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const created = await newTrain("train-duplicate-000001");
    const trainId = created.train.id;
    const first = observationInput(trainId);
    await store.recordObservation(first);

    await expect(
      store.recordObservation({
        ...observationInput(trainId, { expectedRevision: 2 }),
        observation: {
          ...observationInput(trainId).observation,
          observationId: first.observation.observationId,
        },
      }),
    ).rejects.toBeInstanceOf(ReleaseTrainConflictError);
  });

  it("reports the observation recorded last when two cite the same instant", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const created = await newTrain("train-observation-tie-01");
    const trainId = created.train.id;
    // The evaluators read the last observation for an instant, and both the ID
    // and the instant are the caller's, so only the order they were written in
    // separates these two. The earlier write sorts higher.
    const observedAt = new Date().toISOString();
    await store.recordObservation(
      observationInput(trainId, {
        observation: {
          ...observationInput(trainId).observation,
          observationId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
          observedAt,
        },
      }),
    );
    const last = "00000000-0000-4000-8000-000000000000";
    await store.recordObservation(
      observationInput(trainId, {
        expectedRevision: 2,
        observation: {
          ...observationInput(trainId).observation,
          observationId: last,
          observedAt,
        },
      }),
    );

    const detail = await store.detail(applicationId, trainId);
    expect(detail?.observations.map((row) => row.observationId)).toEqual([
      "ffffffff-ffff-4fff-8fff-ffffffffffff",
      last,
    ]);
    expect(
      Date.parse(detail?.observations[1]?.createdAt ?? ""),
    ).toBeGreaterThanOrEqual(
      Date.parse(detail?.observations[0]?.createdAt ?? ""),
    );
  });

  it("holds the observation ID so two trains cannot claim it at once", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const first = await newTrain(`train-observation-id-${randomUUID()}`);
    const second = await newTrain(`train-observation-id-${randomUUID()}`);
    // Observation IDs are unique for the application, but observations for
    // different trains lock different rows. Only a lock on the ID itself keeps
    // a second command from passing the duplicate check and then failing the
    // insert on the key, which is not a conflict the domain classifies.
    const observationId = randomUUID();
    const holder = postgres(databaseUrl, {
      max: 1,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
    let locked!: () => void;
    const acquired = new Promise<void>((resolve) => {
      locked = resolve;
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holding = holder.begin(async (transaction) => {
      await transaction`
        SELECT pg_advisory_xact_lock(hashtextextended(${`release-train-observation:${applicationId}:${observationId}`}, 0))
      `;
      locked();
      await held;
    });
    await acquired;
    const claiming = (trainId: string) =>
      store.recordObservation(
        observationInput(trainId, {
          observation: {
            ...observationInput(trainId).observation,
            observationId,
          },
        }),
      );
    try {
      let settled = 0;
      const contended = [first.train.id, second.train.id].map((trainId) =>
        claiming(trainId)
          .finally(() => {
            settled += 1;
          })
          .then(
            (result) => ({ ok: true as const, result }),
            (error: unknown) => ({ ok: false as const, error }),
          ),
      );

      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(settled).toBe(0);

      release();
      const outcomes = await Promise.all(contended);
      expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);
      const refusals = outcomes.flatMap((outcome) =>
        outcome.ok ? [] : [outcome.error],
      );
      expect(refusals).toHaveLength(1);
      expect(refusals[0]).toBeInstanceOf(ReleaseTrainConflictError);
    } finally {
      release();
      await holding;
      await holder.end({ timeout: 5 });
    }
  }, 15_000);

  it("rejects commands for a train in another application", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const created = await newTrain("train-scope-000001");

    await expect(
      store.applyCommand(
        commandInput(created.train.id, { applicationId: otherApplicationId }),
      ),
    ).rejects.toBeInstanceOf(ReleaseTrainNotFoundError);

    await expect(
      store.recordObservation(
        observationInput(created.train.id, {
          applicationId: otherApplicationId,
        }),
      ),
    ).rejects.toBeInstanceOf(ReleaseTrainNotFoundError);

    await expect(
      store.applyCommand(commandInput(randomUUID())),
    ).rejects.toBeInstanceOf(ReleaseTrainNotFoundError);
  });

  it("cancels a draft train and records the lineage", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const created = await newTrain("train-cancel-000001");

    const cancelled = await store.applyCommand(
      commandInput(created.train.id, {
        operation: "cancel",
        toState: "cancelled",
        reason: "Superseded by a hotfix",
      }),
    );
    expect(cancelled.train).toMatchObject({ state: "cancelled", revision: 2 });

    const detail = await store.detail(applicationId, created.train.id);
    expect(detail?.transitions).toEqual([
      expect.objectContaining({
        action: "cancel",
        toState: "cancelled",
        reason: "Superseded by a hotfix",
      }),
    ]);
  });

  it("reports the newest observation of a release, not a superseded one", async () => {
    const release = {
      artifactId,
      track: "internal",
      versionCode: 250,
    };
    const rows = [
      [
        "b1111111-1111-4111-8111-111111111111",
        "published",
        null,
        "2026-09-10T23:00:00.000Z",
      ],
      [
        "b2222222-2222-4222-8222-222222222222",
        "published",
        null,
        "2026-09-10T23:30:00.000Z",
      ],
      // Newer than both, but expired: it must not win the lookup.
      [
        "b3333333-3333-4333-8333-333333333333",
        "rejected",
        "2026-09-10T23:50:00.000Z",
        "2026-09-10T23:45:00.000Z",
      ],
      // Newer than everything, but dated past the database's clock: it is not
      // fresh enough to cite, so it must not win the lookup either.
      [
        "b4444444-4444-4444-8444-444444444444",
        "rejected",
        null,
        secondsAhead(86_400),
      ],
    ] as const;
    for (const [id, lifecycleState, expiresAt, observedAt] of rows) {
      const content = {
        artifactId,
        track: release.track,
        versionCode: release.versionCode,
        lifecycleState,
      };
      await sql`
        INSERT INTO evidence_records
          (application_id, id, company_id, source, observed_at, content,
           content_sha256, confidence, sensitivity, trace_id, created_by_kind,
           created_by_id, expires_at)
        VALUES
          (${applicationId}, ${id}, ${companyId},
           'google-play-mcp:release-lifecycle', ${observedAt},
           ${sql.json(content)}, ${canonicalSha256(content)}, 1, 'internal',
           ${randomUUID()}, 'service', 'release-lifecycle',
           ${expiresAt})
      `;
    }

    const evidence = new PostgresEvidenceStore(sql);
    const newest = await evidence.getNewestReleaseObservation(
      applicationId,
      "google-play-mcp:release-lifecycle",
      release,
    );
    expect(newest?.id).toBe("b2222222-2222-4222-8222-222222222222");

    // The release identity is part of the key: another track or version code
    // describes a different release object.
    expect(
      await evidence.getNewestReleaseObservation(
        applicationId,
        "google-play-mcp:release-lifecycle",
        { ...release, track: "production" },
      ),
    ).toBeNull();
    expect(
      await evidence.getNewestReleaseObservation(
        applicationId,
        "google-play-mcp:release-lifecycle",
        { ...release, versionCode: 251 },
      ),
    ).toBeNull();
    expect(
      await evidence.getNewestReleaseObservation(
        otherApplicationId,
        "google-play-mcp:release-lifecycle",
        release,
      ),
    ).toBeNull();
  });

  it("reads a detail from one snapshot while commands commit", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const created = await newTrain("train-detail-snapshot-1");
    const trainId = created.train.id;
    const reads: ReleaseTrainDetail[] = [];
    let revision = created.train.revision;
    for (let step = 0; step < 6; step += 1) {
      const [next] = await Promise.all([
        store.applyCommand(
          commandInput(trainId, {
            requestId: `detail-snapshot-${String(step)}`,
            expectedRevision: revision,
            // Alternate a state transition with a revision-only no-op, so a
            // detail assembled from separate reads can disagree with itself.
            ...(step % 2 === 0 ? {} : { recordTransition: false }),
          }),
        ),
        ...Array.from({ length: 3 }, () =>
          store.detail(applicationId, trainId).then((detail) => {
            if (detail) reads.push(detail);
          }),
        ),
      ]);
      revision = next.train.revision;
    }

    expect(reads.length).toBeGreaterThan(0);
    for (const detail of reads) {
      expect(detail.train.revision).toBeGreaterThanOrEqual(
        1 + detail.transitions.length,
      );
      const last = detail.transitions.at(-1);
      // A train with no transition history has never left its initial state.
      expect(last?.toState ?? "draft").toBe(detail.train.state);
      if (last) {
        expect(last.stageIndex).toBe(detail.train.stageIndex);
      }
    }
  });

  it("refuses to pin an artifact revision that moved after the approval", async () => {
    const store = new PostgresReleaseTrainStore(sql);

    await expect(
      store.create(
        applicationId,
        createRequest(`train-binding-${randomUUID()}`),
        "operator-1",
        { revision: 1, sha256: artifactSha256 },
      ),
    ).rejects.toMatchObject({ code: "artifact_revision_changed" });

    await expect(
      store.create(
        applicationId,
        createRequest(`train-binding-${randomUUID()}`),
        "operator-1",
        { revision: 2, sha256: "f".repeat(64) },
      ),
    ).rejects.toMatchObject({ code: "artifact_checksum_changed" });

    // The revision the approval was validated against is the one pinned.
    const created = await newTrain(`train-binding-${randomUUID()}`);
    expect(created.train.intent).toMatchObject({
      artifactRevision: 2,
      artifactSha256,
    });
  });

  /**
   * An instant `seconds` before this run, so a fixture record is inside the
   * train's freshness window whenever the suite runs instead of only on the
   * day the timestamp was written.
   */
  function secondsAgo(seconds: number): string {
    return new Date(Date.now() - seconds * 1_000).toISOString();
  }

  /** An instant `seconds` after this run, for a writer whose clock runs ahead. */
  function secondsAhead(seconds: number): string {
    return new Date(Date.now() + seconds * 1_000).toISOString();
  }

  /** One provider lifecycle record for the release the guards below cite. */
  async function recordReleaseLifecycle(
    id: string,
    lifecycleState: string,
    observedAt: string,
    releaseArtifactId = artifactId,
    versionCode = 251,
  ): Promise<void> {
    const content = {
      artifactId: releaseArtifactId,
      track: "internal",
      versionCode,
      lifecycleState,
    };
    await sql`
      INSERT INTO evidence_records
        (application_id, id, company_id, source, observed_at, content,
         content_sha256, confidence, sensitivity, trace_id, created_by_kind,
         created_by_id)
      VALUES
        (${applicationId}, ${id}, ${companyId},
         'google-play-mcp:release-lifecycle', ${observedAt},
         ${sql.json(content)}, ${canonicalSha256(content)}, 1, 'internal',
         ${randomUUID()}, 'service', 'release-lifecycle')
    `;
  }

  const lifecycleGuard = (evidenceId: string) => ({
    source: "google-play-mcp:release-lifecycle",
    evidenceId,
  });

  it("keeps a current provider record newest when a future-dated poll exists", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const currentId = "cc111111-1111-4111-8111-111111111111";
    const futureId = "cc222222-2222-4222-8222-222222222222";
    await recordReleaseLifecycle(currentId, "published", secondsAgo(300));
    // A poller whose clock runs ahead files a record the database's clock has
    // not reached. That record is not fresh, so it cannot stand in for current
    // provider state, and it must not supersede the one that can.
    await recordReleaseLifecycle(futureId, "rejected", secondsAhead(3_600));

    const created = await newTrain(`train-guard-future-${randomUUID()}`);
    const trainId = created.train.id;
    await store.applyCommand(commandInput(trainId));

    const completed = await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 2,
        operation: "complete",
        toState: "completed",
        providerEvidenceGuard: lifecycleGuard(currentId),
        guardrailEvidenceGuards: [],
      }),
    );

    expect(completed.train).toMatchObject({ state: "completed", revision: 3 });
  });

  it("refuses a command whose cited provider record a newer poll replaced", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const supersededId = "c1111111-1111-4111-8111-111111111111";
    const currentId = "c2222222-2222-4222-8222-222222222222";
    await recordReleaseLifecycle(supersededId, "published", secondsAgo(500));
    await recordReleaseLifecycle(currentId, "rejected", secondsAgo(300));

    const created = await newTrain(`train-guard-command-${randomUUID()}`);
    const trainId = created.train.id;
    await store.applyCommand(commandInput(trainId));

    // The newest record of a release the train did not pin must not stand in.
    const foreignReleaseId = "c5555555-5555-4555-8555-555555555555";
    await recordReleaseLifecycle(
      foreignReleaseId,
      "published",
      secondsAgo(100),
      foreignArtifactId,
    );

    await expect(
      store.applyCommand(
        commandInput(trainId, {
          expectedRevision: 2,
          operation: "complete",
          toState: "completed",
          providerEvidenceGuard: lifecycleGuard(supersededId),
          guardrailEvidenceGuards: [],
        }),
      ),
    ).rejects.toMatchObject({ code: "provider_evidence_superseded" });

    // A citation that resolves to no record, or to another release altogether,
    // fails closed the same way.
    await expect(
      store.applyCommand(
        commandInput(trainId, {
          expectedRevision: 2,
          operation: "complete",
          toState: "completed",
          providerEvidenceGuard: lifecycleGuard(randomUUID()),
          guardrailEvidenceGuards: [],
        }),
      ),
    ).rejects.toMatchObject({ code: "provider_evidence_missing" });

    await expect(
      store.applyCommand(
        commandInput(trainId, {
          expectedRevision: 2,
          operation: "complete",
          toState: "completed",
          providerEvidenceGuard: lifecycleGuard(foreignReleaseId),
          guardrailEvidenceGuards: [],
        }),
      ),
    ).rejects.toMatchObject({ code: "provider_evidence_missing" });

    const refused = await store.detail(applicationId, trainId);
    expect(refused?.train).toMatchObject({ state: "eligible", revision: 2 });
    expect(refused?.transitions).toHaveLength(1);

    // The newest record of the release is what the transition may rest on.
    const completed = await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 2,
        operation: "complete",
        toState: "completed",
        providerEvidenceGuard: lifecycleGuard(currentId),
        guardrailEvidenceGuards: [],
      }),
    );
    expect(completed.train).toMatchObject({ state: "completed", revision: 3 });
  });

  it("refuses a stage advance whose cited provider record a newer poll replaced", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const supersededId = "c3333333-3333-4333-8333-333333333333";
    const currentId = "c4444444-4444-4444-8444-444444444444";
    await recordReleaseLifecycle(supersededId, "published", secondsAgo(500));
    await recordReleaseLifecycle(currentId, "rejected", secondsAgo(300));

    const created = await newTrain(`train-guard-observe-${randomUUID()}`);
    const trainId = created.train.id;
    await store.applyCommand(commandInput(trainId));
    await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 2,
        operation: "start_rollout",
        toState: "rolling_out",
      }),
    );

    await expect(
      store.recordObservation(
        observationInput(trainId, {
          expectedRevision: 3,
          stageIndex: 1,
          transition: true,
          providerEvidenceGuard: lifecycleGuard(supersededId),
          guardrailEvidenceGuards: [],
        }),
      ),
    ).rejects.toMatchObject({ code: "provider_evidence_superseded" });

    const refused = await store.detail(applicationId, trainId);
    expect(refused?.train).toMatchObject({
      state: "rolling_out",
      revision: 3,
      stageIndex: 0,
    });
    expect(refused?.observations).toEqual([]);

    const advanced = await store.recordObservation(
      observationInput(trainId, {
        expectedRevision: 3,
        stageIndex: 1,
        transition: true,
        providerEvidenceGuard: lifecycleGuard(currentId),
        guardrailEvidenceGuards: [],
      }),
    );
    expect(advanced.train).toMatchObject({
      state: "rolling_out",
      revision: 4,
      stageIndex: 1,
    });
  });

  it("refuses a stage advance citing one of two records sharing an observation time", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    // A poll and a rejection reported for the same instant. The IDs are
    // arbitrary, so neither record can be ordered after the other and the
    // citation must not pick whichever sorts first.
    const rejectedId = "ce111111-1111-4111-8111-111111111111";
    const publishedId = "ce999999-9999-4999-8999-999999999999";
    const observedAt = secondsAgo(300);
    await recordReleaseLifecycle(publishedId, "published", observedAt);
    await recordReleaseLifecycle(rejectedId, "rejected", observedAt);

    const created = await newTrain(`train-guard-tied-provider-${randomUUID()}`);
    const trainId = created.train.id;
    await store.applyCommand(commandInput(trainId));
    await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 2,
        operation: "start_rollout",
        toState: "rolling_out",
      }),
    );

    await expect(
      store.recordObservation(
        observationInput(trainId, {
          expectedRevision: 3,
          stageIndex: 1,
          transition: true,
          providerEvidenceGuard: lifecycleGuard(publishedId),
          guardrailEvidenceGuards: [],
        }),
      ),
    ).rejects.toMatchObject({ code: "provider_evidence_ambiguous" });

    const refused = await store.detail(applicationId, trainId);
    expect(refused?.train).toMatchObject({
      state: "rolling_out",
      revision: 3,
      stageIndex: 0,
    });
    expect(refused?.observations).toEqual([]);
  });

  it("refuses a stage advance on a provider record older than the train allows", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const agedId = "cb666666-6666-4666-8666-666666666666";
    await recordReleaseLifecycle(
      agedId,
      "published",
      secondsAgo(700),
      artifactId,
      262,
    );
    const created = await newTrain(`train-aged-provider-${randomUUID()}`);
    const trainId = created.train.id;
    await store.applyCommand(commandInput(trainId));
    await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 2,
        operation: "start_rollout",
        toState: "rolling_out",
      }),
    );

    // The record was inside the window when the advance was decided, and the
    // advance is judged against it again here: a record the train's window has
    // since closed cannot prove the provider state the advance rests on.
    await expect(
      store.recordObservation(
        observationInput(trainId, {
          expectedRevision: 3,
          stageIndex: 1,
          transition: true,
          providerEvidenceGuard: lifecycleGuard(agedId),
          guardrailEvidenceGuards: [],
        }),
      ),
    ).rejects.toMatchObject({ code: "observation_stale" });

    const refused = await store.detail(applicationId, trainId);
    expect(refused?.train).toMatchObject({
      state: "rolling_out",
      revision: 3,
      stageIndex: 0,
    });
    expect(refused?.observations).toEqual([]);
  });

  /**
   * One captured guardrail sample for the release the guard test cites. The
   * record is written the way a pinned measurement adapter writes one: service
   * authorship and a tool provenance entry carrying the adapter revision that
   * produced the number.
   */
  async function recordGuardrailSample(
    trainId: string,
    id: string,
    value: number,
    observedAt: string,
    versionCode = 251,
  ): Promise<void> {
    const content = {
      schemaVersion: "1.0.0",
      applicationId,
      trainId,
      artifactId,
      track: "internal",
      versionCode,
      metricKey: "crash_free_rate",
      value,
      observedAt,
      captureMethod: "test-capture",
      untrusted: true,
    };
    const contentSha256 = canonicalSha256(content);
    await sql`
      INSERT INTO evidence_records
        (application_id, id, company_id, source, observed_at, content,
         content_sha256, confidence, sensitivity, provenance, trace_id,
         created_by_kind, created_by_id)
      VALUES
        (${applicationId}, ${id}, ${companyId},
         'release-train:guardrail_sample', ${observedAt},
         ${sql.json(content)}, ${contentSha256}, 0.5, 'internal',
         ${sql.json([
           {
             kind: "tool",
             source: "guardrail-capture",
             observedAt,
             contentSha256,
             revision: "guardrail-capture@1",
           },
         ])},
         ${randomUUID()}, 'service', 'guardrail-capture')
    `;
  }

  /**
   * The record the command service hands the store for one captured sample,
   * with the ID derived from the request ID exactly as the service derives it.
   */
  function sampleInput(
    trainId: string,
    requestId: string,
    value: number,
    identity: {
      metricKey?: string;
      track?: string;
      /** Files the sample as `metricKey` while its content claims this one. */
      contentMetricKey?: string;
      /** Files the sample for `artifactId` while its content names this one. */
      contentArtifactId?: string;
      /** Files the sample for `trainId` while its content names this one. */
      contentTrainId?: string;
    } = {},
  ): ReleaseTrainGuardrailSampleStoreInput {
    const observedAt = new Date().toISOString();
    const metricKey = identity.metricKey ?? "crash_free_rate";
    const track = identity.track ?? "internal";
    const content = {
      schemaVersion: "1.0.0",
      applicationId,
      trainId: identity.contentTrainId ?? trainId,
      artifactId: identity.contentArtifactId ?? artifactId,
      track,
      versionCode: 251,
      metricKey: identity.contentMetricKey ?? metricKey,
      value,
      observedAt,
      captureMethod: "play-vitals",
      untrusted: true,
    };
    const contentSha256 = canonicalSha256(content);
    return {
      applicationId,
      trainId,
      metricKey,
      track,
      evidence: {
        id: deriveIdempotentEvidenceId(
          applicationId,
          "release-train:guardrail_sample",
          requestId,
        ),
        type: "evidence",
        schemaVersion: "1.0.0",
        companyId,
        applicationId,
        createdAt: observedAt,
        createdBy: { kind: "human", id: "operator-1" },
        traceId: randomUUID(),
        causationId: null,
        correlationId: null,
        provenance: [
          {
            kind: "human",
            source: "play-vitals",
            observedAt,
            contentSha256,
            revision: null,
          },
        ],
        source: "release-train:guardrail_sample",
        observedAt,
        content,
        contentSha256,
        confidence: 0.5,
        sensitivity: "internal",
        // The release identity is carried in the content; the column is a
        // foreign key to `raw_artifacts`, which this record has none of.
        artifactId: null,
        expiresAt: null,
      },
    };
  }

  it("refuses a stage advance whose cited guardrail sample a newer sample replaced", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const lifecycleId = "c6666666-6666-4666-8666-666666666666";
    await recordReleaseLifecycle(lifecycleId, "published", secondsAgo(200));
    const supersededSample = "c7777777-7777-4777-8777-777777777777";
    const newestSample = "c8888888-8888-4888-8888-888888888888";

    const created = await newTrain(`train-guard-sample-${randomUUID()}`);
    const trainId = created.train.id;
    await recordGuardrailSample(
      trainId,
      supersededSample,
      0.999,
      secondsAgo(500),
    );
    await recordGuardrailSample(trainId, newestSample, 0.9, secondsAgo(300));

    await store.applyCommand(commandInput(trainId));
    await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 2,
        operation: "start_rollout",
        toState: "rolling_out",
      }),
    );

    const sample = (evidenceId: string) => ({
      metricKey: "crash_free_rate",
      value: 0.999,
      evidenceId,
    });
    const advancing = (evidenceId: string) =>
      observationInput(trainId, {
        expectedRevision: 3,
        stageIndex: 1,
        transition: true,
        providerEvidenceGuard: lifecycleGuard(lifecycleId),
        guardrailEvidenceGuards: [{ metricKey: "crash_free_rate", evidenceId }],
        observation: {
          observationId: randomUUID(),
          observedAt: new Date().toISOString(),
          stageKey: "internal",
          source: {
            kind: "provider",
            reference: lifecycleId,
            externalActionId: null,
          },
          providerState: "applied",
          providerReference: "track-1",
          metrics: [sample(evidenceId)],
          assessment: assessment(),
        },
      });

    // A sample a later capture replaced cannot clear the guardrail it names,
    // however healthy the earlier value was.
    await expect(
      store.recordObservation(advancing(supersededSample)),
    ).rejects.toMatchObject({ code: "guardrail_evidence_superseded" });

    const refused = await store.detail(applicationId, trainId);
    expect(refused?.train).toMatchObject({
      state: "rolling_out",
      revision: 3,
      stageIndex: 0,
    });
    expect(refused?.observations).toEqual([]);

    // The newest sample of the metric is what the advance may rest on, and the
    // guard orders samples rather than judging them.
    const advanced = await store.recordObservation(advancing(newestSample));
    expect(advanced.train).toMatchObject({
      state: "rolling_out",
      revision: 4,
      stageIndex: 1,
    });
  });

  it("refuses a stage advance citing one of two samples sharing an observation time", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const lifecycleId = "c6666666-6666-4666-8666-666666666668";
    await recordReleaseLifecycle(lifecycleId, "published", secondsAgo(200));
    // A breach and a healthy reading reported for the same instant, so neither
    // can be shown to be the newer sample of the metric.
    const breachingSample = "cf111111-1111-4111-8111-111111111111";
    const healthySample = "cf999999-9999-4999-8999-999999999999";
    const observedAt = secondsAgo(300);

    const created = await newTrain(`train-guard-tied-sample-${randomUUID()}`);
    const trainId = created.train.id;
    await recordGuardrailSample(trainId, healthySample, 0.999, observedAt);
    await recordGuardrailSample(trainId, breachingSample, 0.9, observedAt);

    await store.applyCommand(commandInput(trainId));
    await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 2,
        operation: "start_rollout",
        toState: "rolling_out",
      }),
    );

    await expect(
      store.recordObservation(
        observationInput(trainId, {
          expectedRevision: 3,
          stageIndex: 1,
          transition: true,
          providerEvidenceGuard: lifecycleGuard(lifecycleId),
          guardrailEvidenceGuards: [
            { metricKey: "crash_free_rate", evidenceId: healthySample },
          ],
        }),
      ),
    ).rejects.toMatchObject({ code: "guardrail_evidence_ambiguous" });

    const refused = await store.detail(applicationId, trainId);
    expect(refused?.train).toMatchObject({
      state: "rolling_out",
      revision: 3,
      stageIndex: 0,
    });
    expect(refused?.observations).toEqual([]);
  });

  it("keeps another train's guardrail sample from superseding this train's", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    // Two trains roll out the same release, so both capture samples of the same
    // artifact, track, version, and metric.
    const versionCode = 271;
    const lifecycleId = "cd111111-1111-4111-8111-111111111111";
    await recordReleaseLifecycle(
      lifecycleId,
      "published",
      secondsAgo(200),
      artifactId,
      versionCode,
    );
    const first = await newTrain(`train-guard-owner-first-${randomUUID()}`);
    const second = await newTrain(`train-guard-owner-second-${randomUUID()}`);
    const ownSample = "cd222222-2222-4222-8222-222222222222";
    const otherSample = "cd333333-3333-4333-8333-333333333333";
    await recordGuardrailSample(
      first.train.id,
      ownSample,
      0.999,
      secondsAgo(500),
      versionCode,
    );
    // The second train's sample is the newest of the release, but it reports
    // that train's rollout and is the only sample a citation of it may name.
    await recordGuardrailSample(
      second.train.id,
      otherSample,
      0.9,
      secondsAgo(300),
      versionCode,
    );
    for (const created of [first, second]) {
      await store.applyCommand(commandInput(created.train.id));
      await store.applyCommand(
        commandInput(created.train.id, {
          expectedRevision: 2,
          operation: "start_rollout",
          toState: "rolling_out",
        }),
      );
    }

    const advanced = await store.recordObservation(
      observationInput(first.train.id, {
        expectedRevision: 3,
        stageIndex: 1,
        transition: true,
        providerEvidenceGuard: lifecycleGuard(lifecycleId),
        guardrailEvidenceGuards: [
          { metricKey: "crash_free_rate", evidenceId: ownSample },
        ],
        observation: {
          ...observationInput(first.train.id).observation,
          assessment: assessment(),
        },
      }),
    );
    expect(advanced.train).toMatchObject({ stageIndex: 1, revision: 4 });

    // The other train's sample is not this train's to cite.
    await expect(
      store.recordObservation(
        observationInput(second.train.id, {
          expectedRevision: 3,
          stageIndex: 1,
          transition: true,
          providerEvidenceGuard: lifecycleGuard(lifecycleId),
          guardrailEvidenceGuards: [
            { metricKey: "crash_free_rate", evidenceId: ownSample },
          ],
          observation: {
            ...observationInput(second.train.id).observation,
            assessment: assessment(),
          },
        }),
      ),
    ).rejects.toMatchObject({ code: "guardrail_evidence_missing" });
    const refused = await store.detail(applicationId, second.train.id);
    expect(refused?.train).toMatchObject({ stageIndex: 0, revision: 3 });
  });

  it("refuses a stage advance on a guardrail sample older than the train allows", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    // Recorded at a release identity of their own: the guards below resolve the
    // newest record of the release they cite, and the schema is shared with the
    // samples other cases wrote.
    const lifecycleId = "cb111111-1111-4111-8111-111111111111";
    await recordReleaseLifecycle(
      lifecycleId,
      "published",
      secondsAgo(100),
      artifactId,
      259,
    );
    const created = await newTrain(`train-stale-sample-${randomUUID()}`);
    const trainId = created.train.id;
    const agedSample = "cb222222-2222-4222-8222-222222222222";
    const freshSample = "cb333333-3333-4333-8333-333333333333";
    await recordGuardrailSample(
      trainId,
      agedSample,
      0.999,
      secondsAgo(700),
      259,
    );
    await store.applyCommand(commandInput(trainId));
    await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 2,
        operation: "start_rollout",
        toState: "rolling_out",
      }),
    );

    const advancing = (evidenceId: string) =>
      observationInput(trainId, {
        expectedRevision: 3,
        stageIndex: 1,
        transition: true,
        providerEvidenceGuard: lifecycleGuard(lifecycleId),
        guardrailEvidenceGuards: [{ metricKey: "crash_free_rate", evidenceId }],
        observation: {
          observationId: randomUUID(),
          observedAt: new Date().toISOString(),
          stageKey: "internal",
          source: {
            kind: "provider",
            reference: lifecycleId,
            externalActionId: null,
          },
          providerState: "applied",
          providerReference: "track-1",
          metrics: [{ metricKey: "crash_free_rate", value: 0.999 }],
          assessment: assessment(),
        },
      });

    // The sample was inside the window when the decision was taken, and the
    // advance is judged against it again here: a sample the train's window has
    // since closed cannot confirm the guardrail the decision read from it.
    await expect(
      store.recordObservation(advancing(agedSample)),
    ).rejects.toMatchObject({ code: "guardrail_evidence_stale" });

    const refused = await store.detail(applicationId, trainId);
    expect(refused?.train).toMatchObject({
      state: "rolling_out",
      revision: 3,
      stageIndex: 0,
    });
    expect(refused?.observations).toEqual([]);

    // A sample the window still covers is what the advance may rest on.
    await recordGuardrailSample(
      trainId,
      freshSample,
      0.999,
      secondsAgo(5),
      259,
    );
    const advanced = await store.recordObservation(advancing(freshSample));
    expect(advanced.train).toMatchObject({
      state: "rolling_out",
      revision: 4,
      stageIndex: 1,
    });
  });

  it("refuses to complete a rollout on a guardrail sample a newer sample replaced", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const created = await newTrain(`train-complete-guard-${randomUUID()}`);
    const trainId = created.train.id;
    await store.applyCommand(commandInput(trainId));
    await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 2,
        operation: "start_rollout",
        toState: "rolling_out",
      }),
    );

    const healthy = "ca111111-1111-4111-8111-111111111111";
    const later = "ca222222-2222-4222-8222-222222222222";
    await recordGuardrailSample(trainId, healthy, 0.999, secondsAgo(500));
    await recordGuardrailSample(trainId, later, 0.9, secondsAgo(300));

    // A completion ends the rollout, so the sample it rests on is re-read: the
    // later sample of the same metric supersedes the healthy reading, and the
    // train is not completed on evidence a capture has already replaced.
    await expect(
      store.applyCommand(
        commandInput(trainId, {
          expectedRevision: 3,
          operation: "complete",
          toState: "completed",
          stageIndex: 2,
          guardrailEvidenceGuards: [
            { metricKey: "crash_free_rate", evidenceId: healthy },
          ],
        }),
      ),
    ).rejects.toMatchObject({ code: "guardrail_evidence_superseded" });

    const refused = await store.detail(applicationId, trainId);
    expect(refused?.train).toMatchObject({
      state: "rolling_out",
      revision: 3,
      stageIndex: 0,
    });
  });

  it("refuses to complete a rollout on a guardrail sample older than the train allows", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const created = await newTrain(`train-complete-stale-${randomUUID()}`);
    const trainId = created.train.id;
    await store.applyCommand(commandInput(trainId));
    await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 2,
        operation: "start_rollout",
        toState: "rolling_out",
      }),
    );

    const aged = "cb444444-4444-4444-8444-444444444444";
    await recordGuardrailSample(trainId, aged, 0.999, secondsAgo(700), 260);

    await expect(
      store.applyCommand(
        commandInput(trainId, {
          expectedRevision: 3,
          operation: "complete",
          toState: "completed",
          stageIndex: 2,
          guardrailEvidenceGuards: [
            { metricKey: "crash_free_rate", evidenceId: aged },
          ],
        }),
      ),
    ).rejects.toMatchObject({ code: "guardrail_evidence_stale" });

    const refused = await store.detail(applicationId, trainId);
    expect(refused?.train).toMatchObject({
      state: "rolling_out",
      revision: 3,
      stageIndex: 0,
    });
  });

  it("keeps a current guardrail sample newest when a future-dated sample exists", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const created = await newTrain(`train-sample-future-${randomUUID()}`);
    const trainId = created.train.id;
    await store.applyCommand(commandInput(trainId));
    await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 2,
        operation: "start_rollout",
        toState: "rolling_out",
      }),
    );

    const current = "ca555555-5555-4555-8555-555555555555";
    const future = "ca666666-6666-4666-8666-666666666666";
    await recordGuardrailSample(trainId, current, 0.999, secondsAgo(300));
    // A capture whose clock runs ahead files a sample the database's clock has
    // not reached. It is not fresh, so it cannot confirm the guardrail, and it
    // must not supersede the sample that does.
    await recordGuardrailSample(trainId, future, 0.9, secondsAhead(3_600));

    const completed = await store.applyCommand(
      commandInput(trainId, {
        expectedRevision: 3,
        operation: "complete",
        toState: "completed",
        stageIndex: 2,
        guardrailEvidenceGuards: [
          { metricKey: "crash_free_rate", evidenceId: current },
        ],
      }),
    );

    expect(completed.train).toMatchObject({ state: "completed", revision: 4 });
  });

  it("refuses to complete a rollout on a provider record older than the train allows", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const agedId = "cb555555-5555-4555-8555-555555555555";
    await recordReleaseLifecycle(
      agedId,
      "published",
      secondsAgo(700),
      artifactId,
      261,
    );
    const created = await newTrain(`train-complete-aged-${randomUUID()}`);
    const trainId = created.train.id;
    await store.applyCommand(commandInput(trainId));

    await expect(
      store.applyCommand(
        commandInput(trainId, {
          expectedRevision: 2,
          operation: "complete",
          toState: "completed",
          providerEvidenceGuard: lifecycleGuard(agedId),
          guardrailEvidenceGuards: [],
        }),
      ),
    ).rejects.toMatchObject({ code: "observation_stale" });

    const refused = await store.detail(applicationId, trainId);
    expect(refused?.train).toMatchObject({ state: "eligible", revision: 2 });
    expect(refused?.transitions).toHaveLength(1);
  });

  it("refuses a guardrail sample whose request ID another train already used", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const first = await newTrain(`train-sample-first-${randomUUID()}`);
    const second = await newTrain(`train-sample-second-${randomUUID()}`);
    const requestId = `sample-shared-${randomUUID()}`;

    const recorded = await store.recordGuardrailSample(
      sampleInput(first.train.id, requestId, 0.999),
    );
    expect(recorded.recorded).toBe(true);

    // The request ID addresses the same record for either train, but the sample
    // it describes names a different train, so it is refused rather than
    // reported as a replay of the first train's sample.
    await expect(
      store.recordGuardrailSample(
        sampleInput(second.train.id, requestId, 0.999),
      ),
    ).rejects.toBeInstanceOf(EvidenceIdempotencyConflictError);
  });

  it("records a guardrail sample once per request ID under retries", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const created = await newTrain(`train-sample-write-${randomUUID()}`);
    const trainId = created.train.id;
    const requestId = `sample-${randomUUID()}`;

    // A retry carries the same measurement, so the record it addresses is the
    // one the first call wrote.
    const input = sampleInput(trainId, requestId, 0.999);
    const first = await store.recordGuardrailSample(input);
    expect(first.recorded).toBe(true);

    const replay = await store.recordGuardrailSample(input);
    expect(replay.recorded).toBe(false);
    expect(replay.evidence.id).toBe(first.evidence.id);

    // Two identical retries that arrive together must not both report that
    // they recorded the sample.
    const retryRequestId = `sample-${randomUUID()}`;
    const retryInput = sampleInput(trainId, retryRequestId, 0.999);
    const concurrent = await Promise.all(
      Array.from({ length: 4 }, () => store.recordGuardrailSample(retryInput)),
    );
    expect(concurrent.filter((result) => result.recorded)).toHaveLength(1);
    expect(new Set(concurrent.map((result) => result.evidence.id)).size).toBe(
      1,
    );

    // Exactly one stored row per request ID, read by the IDs those requests
    // address rather than by source: every test in this file shares a schema.
    const stored = await sql<Array<{ count: string }>>`
      SELECT count(*)::text AS count FROM evidence_records
       WHERE application_id = ${applicationId}
         AND id IN (
           ${deriveIdempotentEvidenceId(applicationId, "release-train:guardrail_sample", requestId)},
           ${deriveIdempotentEvidenceId(applicationId, "release-train:guardrail_sample", retryRequestId)}
         )
    `;
    expect(stored[0]?.count).toBe("2");

    // A retry that changed the measurement must not overwrite what the first
    // call recorded.
    await expect(
      store.recordGuardrailSample(sampleInput(trainId, requestId, 0.5)),
    ).rejects.toBeInstanceOf(EvidenceIdempotencyConflictError);

    // A sample is only captured for a metric the train guards and on a track it
    // rolls out on, judged from the identity the record itself carries.
    await expect(
      store.recordGuardrailSample(
        sampleInput(trainId, `sample-${randomUUID()}`, 0.999, {
          metricKey: "anr_rate",
        }),
      ),
    ).rejects.toMatchObject({ code: "guardrail_evidence_mismatch" });
    await expect(
      store.recordGuardrailSample(
        sampleInput(trainId, `sample-${randomUUID()}`, 0.999, {
          track: "staging",
        }),
      ),
    ).rejects.toMatchObject({ code: "guardrail_evidence_mismatch" });

    // Metadata that disagrees with the record's content is refused, so a sample
    // cannot be cleared as one metric and later read as another.
    await expect(
      store.recordGuardrailSample(
        sampleInput(trainId, `sample-${randomUUID()}`, 0.999, {
          contentMetricKey: "anr_rate",
        }),
      ),
    ).rejects.toMatchObject({ code: "guardrail_evidence_mismatch" });

    // Nor a sample that reads as a release this train never pinned.
    await expect(
      store.recordGuardrailSample(
        sampleInput(trainId, `sample-${randomUUID()}`, 0.999, {
          contentArtifactId: randomUUID(),
        }),
      ),
    ).rejects.toMatchObject({ code: "guardrail_evidence_mismatch" });
  });

  it("serialises commands that reuse one request ID for different trains", async () => {
    const store = new PostgresReleaseTrainStore(sql);
    const first = await newTrain(`train-request-lock-1-${randomUUID()}`);
    const second = await newTrain(`train-request-lock-2-${randomUUID()}`);
    const sharedRequestId = `command-shared-${randomUUID()}`;

    // The mutation ledger is unique per application, so the request lock has to
    // reach across trains: hold it from another connection and the command that
    // reuses the ID must wait rather than race the insert.
    const holder = postgres(databaseUrl, { max: 1, prepare: false });
    let locked!: () => void;
    const acquired = new Promise<void>((resolve) => {
      locked = resolve;
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holding = holder.begin(async (transaction) => {
      await transaction`SELECT pg_advisory_xact_lock(hashtextextended(${`release-train-request:${applicationId}:${sharedRequestId}`}, 0))`;
      locked();
      await held;
    });
    await acquired;
    try {
      let settled = false;
      const contended = store
        .applyCommand(
          commandInput(first.train.id, { requestId: sharedRequestId }),
        )
        .finally(() => {
          settled = true;
        })
        .then(
          (result) => ({ ok: true as const, result }),
          (error: unknown) => ({ ok: false as const, error }),
        );

      // A different request is not serialised by this lock.
      await expect(
        store.applyCommand(
          commandInput(second.train.id, {
            requestId: `command-unrelated-${randomUUID()}`,
          }),
        ),
      ).resolves.toMatchObject({ train: { state: "eligible" } });

      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(settled).toBe(false);

      release();
      const outcome = await contended;
      expect(outcome.ok).toBe(true);
      if (outcome.ok) {
        expect(outcome.result.train).toMatchObject({ state: "eligible" });
      }

      // Once the ID is spent, reusing it for another train is the deterministic
      // conflict rather than a raw unique-constraint failure.
      await expect(
        store.applyCommand(
          commandInput(second.train.id, { requestId: sharedRequestId }),
        ),
      ).rejects.toBeInstanceOf(ReleaseTrainConflictError);
    } finally {
      release();
      await holding;
      await holder.end({ timeout: 5 });
    }
  });
}
