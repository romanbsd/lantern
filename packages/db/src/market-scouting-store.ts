import type { JsonValue } from "@lantern/company-model";
import {
  MarketScoutingCycleReceiptSchema,
  MarketScoutingFindingProjectionCheckpointSchema,
  MarketScoutingFindingProjectionSchema,
  PublicDiscussionEvidenceContentSchema,
  publicDiscussionEvidenceSource,
  publicForumProvider,
  MarketScoutingPolicyConfigSchema,
  type MarketScoutingCycleReceipt,
  type MarketScoutingFindingProjection,
  type MarketScoutingPolicyConfig,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";
import type { Sql } from "postgres";

export type MarketScoutingPolicyHead = {
  applicationId: string;
  companyId: string;
  revision: number;
  policyDigest: string;
  config: MarketScoutingPolicyConfig;
  lifecycle: "active" | "paused";
  scheduleId: string | null;
  nextDueAt: string | null;
  activationRequestId: string;
  previewDigest: string;
  createdAt: string;
  updatedAt: string;
};

export type MarketScoutingCycleState = {
  id: string;
  applicationId: string;
  companyId: string;
  policyRevision: number;
  policyDigest: string;
  cycleKey: string;
  runId: string | null;
  scheduleId: string | null;
  status: MarketScoutingCycleReceipt["status"];
  startedAt: string;
  finishedAt: string | null;
  nextDueAt: string | null;
  progress: unknown;
};

export type MarketScoutingPolicyRevision = {
  applicationId: string;
  companyId: string;
  revision: number;
  policyDigest: string;
  config: MarketScoutingPolicyConfig;
  createdAt: string;
};
export type MarketScoutingPendingFindingsProjection = {
  cycleId: string;
  applicationId: string;
  companyId: string;
  receipt: MarketScoutingCycleReceipt;
  projection: JsonValue | null;
};
export type MarketScoutingCurrentFinding = MarketScoutingFindingProjection & {
  sourceUrl: string;
};
export type MarketScoutingActivationIntent = {
  applicationId: string;
  companyId: string;
  requestId: string;
  config: MarketScoutingPolicyConfig;
  policyDigest: string;
  previewDigest: string;
  actorId: string;
  expectedRevision: number | null;
  expectedLifecycle: "active" | "paused" | null;
  status: "pending" | "completed" | "superseded";
  scheduleId: string | null;
  policyRevision: number | null;
  createdAt: string;
  updatedAt: string;
};

type ActivationIntentRow = {
  application_id: string;
  company_id: string;
  request_id: string;
  config: unknown;
  policy_digest: string;
  preview_digest: string;
  created_by: string;
  expected_revision: number | null;
  expected_lifecycle: "active" | "paused" | null;
  status: MarketScoutingActivationIntent["status"];
  schedule_id: string | null;
  policy_revision: number | null;
  created_at: Date;
  updated_at: Date;
};

function mapActivationIntent(
  row: ActivationIntentRow,
): MarketScoutingActivationIntent {
  return {
    applicationId: row.application_id,
    companyId: row.company_id,
    requestId: row.request_id,
    config: MarketScoutingPolicyConfigSchema.parse(row.config),
    policyDigest: row.policy_digest,
    previewDigest: row.preview_digest,
    actorId: row.created_by,
    expectedRevision: row.expected_revision,
    expectedLifecycle: row.expected_lifecycle,
    status: row.status,
    scheduleId: row.schedule_id,
    policyRevision: row.policy_revision,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

type PolicyRow = {
  application_id: string;
  company_id: string;
  revision: number;
  policy_digest: string;
  config: unknown;
  lifecycle: "active" | "paused";
  schedule_id: string | null;
  next_due_at: Date | null;
  activation_request_id: string;
  preview_digest: string;
  created_at: Date;
  updated_at: Date;
};

function mapPolicy(row: PolicyRow): MarketScoutingPolicyHead {
  return {
    applicationId: row.application_id,
    companyId: row.company_id,
    revision: row.revision,
    policyDigest: row.policy_digest,
    config: MarketScoutingPolicyConfigSchema.parse(row.config),
    lifecycle: row.lifecycle,
    scheduleId: row.schedule_id,
    nextDueAt: row.next_due_at?.toISOString() ?? null,
    activationRequestId: row.activation_request_id,
    previewDigest: row.preview_digest,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export class PostgresMarketScoutingStore {
  constructor(private readonly sql: Sql) {}

  async prepareActivationIntent(input: {
    applicationId: string;
    companyId: string;
    requestId: string;
    config: MarketScoutingPolicyConfig;
    policyDigest: string;
    previewDigest: string;
    actorId: string;
    expectedRevision: number | null;
    expectedLifecycle: "active" | "paused" | null;
    now: string;
  }): Promise<MarketScoutingActivationIntent> {
    const config = MarketScoutingPolicyConfigSchema.parse(input.config);
    return this.sql.begin(async (tx) => {
      await tx`
        SELECT pg_advisory_xact_lock(
          hashtextextended('market_scouting:' || ${input.applicationId}, 0)
        )
      `;
      const existing = await tx<ActivationIntentRow[]>`
        SELECT * FROM market_scouting_activation_intents
        WHERE application_id = ${input.applicationId}
          AND request_id = ${input.requestId}
      `;
      if (existing[0]) {
        if (
          existing[0].preview_digest !== input.previewDigest ||
          existing[0].policy_digest !== input.policyDigest ||
          canonicalSha256(existing[0].config) !== canonicalSha256(config) ||
          existing[0].expected_revision !== input.expectedRevision ||
          existing[0].expected_lifecycle !== input.expectedLifecycle
        ) {
          throw new Error(
            "Market scouting request id was reused with a different preview",
          );
        }
        return mapActivationIntent(existing[0]);
      }
      const heads = await tx<
        Array<{ revision: number; lifecycle: "active" | "paused" }>
      >`
        SELECT revision, lifecycle FROM market_scouting_policy_heads
        WHERE application_id = ${input.applicationId} FOR UPDATE
      `;
      const head = heads[0];
      if (
        (head?.revision ?? null) !== input.expectedRevision ||
        (head?.lifecycle ?? null) !== input.expectedLifecycle
      ) {
        throw new Error("Market scouting policy changed since preview");
      }
      const rows = await tx<ActivationIntentRow[]>`
        INSERT INTO market_scouting_activation_intents
          (application_id, company_id, request_id, config, policy_digest,
           preview_digest, created_by, expected_revision, expected_lifecycle,
           status, created_at, updated_at)
        VALUES (
          ${input.applicationId}, ${input.companyId}, ${input.requestId},
          ${tx.json(config)}, ${input.policyDigest}, ${input.previewDigest},
          ${input.actorId}, ${input.expectedRevision}, ${input.expectedLifecycle},
          'pending', ${input.now}, ${input.now}
        )
        RETURNING *
      `;
      if (!rows[0])
        throw new Error("Market scouting activation intent was not persisted");
      return mapActivationIntent(rows[0]);
    });
  }

  async getActivationIntent(
    applicationId: string,
    requestId: string,
  ): Promise<MarketScoutingActivationIntent | null> {
    const rows = await this.sql<ActivationIntentRow[]>`
      SELECT * FROM market_scouting_activation_intents
      WHERE application_id = ${applicationId} AND request_id = ${requestId}
    `;
    return rows[0] ? mapActivationIntent(rows[0]) : null;
  }

  async listPendingActivationIntents(
    limit = 50,
  ): Promise<readonly MarketScoutingActivationIntent[]> {
    const safeLimit = Math.max(1, Math.min(1001, Math.floor(limit)));
    const rows = await this.sql<ActivationIntentRow[]>`
      SELECT * FROM market_scouting_activation_intents
      WHERE status = 'pending'
      ORDER BY updated_at, application_id, request_id
      LIMIT ${safeLimit}
    `;
    return rows.map(mapActivationIntent);
  }

  async linkActivationIntentSchedule(input: {
    applicationId: string;
    requestId: string;
    scheduleId: string;
    now: string;
  }): Promise<boolean> {
    const rows = await this.sql<Array<{ request_id: string }>>`
      UPDATE market_scouting_activation_intents
      SET schedule_id = ${input.scheduleId}, updated_at = ${input.now}
      WHERE application_id = ${input.applicationId}
        AND request_id = ${input.requestId} AND status = 'pending'
        AND (schedule_id IS NULL OR schedule_id = ${input.scheduleId})
      RETURNING request_id
    `;
    return rows.length === 1;
  }

  async completeActivationIntent(input: {
    applicationId: string;
    requestId: string;
    policyRevision: number;
    now: string;
  }): Promise<boolean> {
    const rows = await this.sql<Array<{ request_id: string }>>`
      UPDATE market_scouting_activation_intents intent
      SET status = 'completed', updated_at = ${input.now}
      WHERE intent.application_id = ${input.applicationId}
        AND intent.request_id = ${input.requestId}
        AND intent.status = 'pending'
        AND intent.policy_revision = ${input.policyRevision}
        AND EXISTS (
          SELECT 1 FROM market_scouting_policy_heads head
          WHERE head.application_id = intent.application_id
            AND head.revision = intent.policy_revision
            AND head.activation_request_id = intent.request_id
            AND head.lifecycle = 'active'
        )
      RETURNING intent.request_id
    `;
    return rows.length === 1;
  }

  async supersedeActivationIntent(input: {
    applicationId: string;
    requestId: string;
    now: string;
  }): Promise<boolean> {
    const rows = await this.sql<Array<{ request_id: string }>>`
      UPDATE market_scouting_activation_intents intent
      SET status = 'superseded', updated_at = ${input.now}
      WHERE intent.application_id = ${input.applicationId}
        AND intent.request_id = ${input.requestId}
        AND intent.status = 'pending'
        AND NOT EXISTS (
          SELECT 1 FROM market_scouting_policy_heads head
          WHERE head.application_id = intent.application_id
            AND head.revision = intent.policy_revision
            AND head.activation_request_id = intent.request_id
            AND head.lifecycle = 'active'
        )
      RETURNING intent.request_id
    `;
    return rows.length === 1;
  }

  async getPolicy(
    applicationId: string,
  ): Promise<MarketScoutingPolicyHead | null> {
    const rows = await this.sql<PolicyRow[]>`
      SELECT revision.config, revision.policy_digest, revision.created_at,
        head.application_id, head.company_id, head.revision, head.lifecycle,
        head.schedule_id, head.next_due_at, head.activation_request_id,
        head.preview_digest, head.updated_at
      FROM market_scouting_policy_heads head
      JOIN market_scouting_policy_revisions revision
        ON revision.application_id = head.application_id
        AND revision.revision = head.revision
      WHERE head.application_id = ${applicationId}
    `;
    return rows[0] ? mapPolicy(rows[0]) : null;
  }

  async getActivationRequest(
    applicationId: string,
    requestId: string,
  ): Promise<MarketScoutingPolicyHead | null> {
    const rows = await this.sql<PolicyRow[]>`
      SELECT revision.config, revision.policy_digest, revision.created_at,
        activation.application_id, activation.company_id, activation.revision,
        'active'::text AS lifecycle, activation.schedule_id,
        activation.next_due_at, activation.request_id AS activation_request_id,
        activation.preview_digest, activation.created_at AS updated_at
      FROM market_scouting_activation_requests activation
      JOIN market_scouting_policy_revisions revision
        ON revision.application_id = activation.application_id
        AND revision.revision = activation.revision
      WHERE activation.application_id = ${applicationId}
        AND activation.request_id = ${requestId}
    `;
    return rows[0] ? mapPolicy(rows[0]) : null;
  }

  async activatePolicy(input: {
    applicationId: string;
    companyId: string;
    config: MarketScoutingPolicyConfig;
    policyDigest: string;
    previewDigest: string;
    requestId: string;
    scheduleId: string;
    nextDueAt: string;
    actorId: string;
    now: string;
  }): Promise<MarketScoutingPolicyHead> {
    const config = MarketScoutingPolicyConfigSchema.parse(input.config);
    return this.sql.begin(async (tx) => {
      await tx`
        SELECT pg_advisory_xact_lock(
          hashtextextended('market_scouting:' || ${input.applicationId}, 0)
        )
      `;
      const request = await tx<PolicyRow[]>`
        SELECT revision.config, revision.policy_digest, revision.created_at,
          activation.application_id, activation.company_id, activation.revision,
          'active'::text AS lifecycle, activation.schedule_id,
          activation.next_due_at, activation.request_id AS activation_request_id,
          activation.preview_digest, activation.created_at AS updated_at
        FROM market_scouting_activation_requests activation
        JOIN market_scouting_policy_revisions revision
          ON revision.application_id = activation.application_id
          AND revision.revision = activation.revision
        WHERE activation.application_id = ${input.applicationId}
          AND activation.request_id = ${input.requestId}
      `;
      if (request[0]) {
        if (request[0].preview_digest !== input.previewDigest)
          throw new Error(
            "Market scouting request id was reused with a different preview",
          );
        return mapPolicy(request[0]);
      }
      const intents = await tx<ActivationIntentRow[]>`
        SELECT * FROM market_scouting_activation_intents
        WHERE application_id = ${input.applicationId}
          AND request_id = ${input.requestId}
        FOR UPDATE
      `;
      const intent = intents[0];
      if (
        intent?.status !== "pending" ||
        intent.preview_digest !== input.previewDigest ||
        intent.policy_digest !== input.policyDigest ||
        intent.schedule_id !== input.scheduleId ||
        canonicalSha256(intent.config) !== canonicalSha256(config)
      ) {
        throw new Error("Market scouting activation intent is not ready");
      }
      const prior = await tx<PolicyRow[]>`
        SELECT revision.config, revision.policy_digest, revision.created_at,
          head.application_id, head.company_id, head.revision, head.lifecycle,
          head.schedule_id, head.next_due_at, head.activation_request_id,
          head.preview_digest, head.updated_at
        FROM market_scouting_policy_heads head
        JOIN market_scouting_policy_revisions revision
          ON revision.application_id = head.application_id
          AND revision.revision = head.revision
        WHERE head.application_id = ${input.applicationId}
        FOR UPDATE OF head
      `;
      if (prior[0]?.activation_request_id === input.requestId) {
        if (prior[0].preview_digest !== input.previewDigest)
          throw new Error(
            "Market scouting request id was reused with a different preview",
          );
        return mapPolicy(prior[0]);
      }
      if (
        (prior[0]?.revision ?? null) !== intent.expected_revision ||
        (prior[0]?.lifecycle ?? null) !== intent.expected_lifecycle
      ) {
        throw new Error(
          "Market scouting policy changed since activation preview",
        );
      }
      const revisions = await tx<Array<{ revision: number }>>`
        SELECT COALESCE(max(revision), 0) AS revision
        FROM market_scouting_policy_revisions
        WHERE application_id = ${input.applicationId}
      `;
      const revision = (revisions[0]?.revision ?? 0) + 1;
      await tx`
        INSERT INTO market_scouting_policy_revisions
          (application_id, company_id, revision, config, policy_digest, created_by, created_at)
        VALUES (
          ${input.applicationId}, ${input.companyId}, ${revision},
          ${tx.json(config)}, ${input.policyDigest}, ${input.actorId}, ${input.now}
        )
      `;
      const rows = await tx<PolicyRow[]>`
        INSERT INTO market_scouting_policy_heads
          (application_id, company_id, revision, lifecycle, schedule_id,
           next_due_at, activation_request_id, preview_digest, updated_at)
        VALUES (
          ${input.applicationId}, ${input.companyId}, ${revision}, 'active',
          ${input.scheduleId}, ${input.nextDueAt}, ${input.requestId},
          ${input.previewDigest}, ${input.now}
        )
        ON CONFLICT (application_id) DO UPDATE SET
          company_id = EXCLUDED.company_id,
          revision = EXCLUDED.revision,
          lifecycle = 'active',
          schedule_id = EXCLUDED.schedule_id,
          next_due_at = EXCLUDED.next_due_at,
          activation_request_id = EXCLUDED.activation_request_id,
          preview_digest = EXCLUDED.preview_digest,
          updated_at = EXCLUDED.updated_at
        RETURNING application_id, company_id, revision, lifecycle, schedule_id,
          next_due_at, activation_request_id, preview_digest, updated_at
      `;
      const row = rows[0];
      if (!row)
        throw new Error("Market scouting policy activation returned no head");
      const result = mapPolicy({
        ...row,
        config,
        policy_digest: input.policyDigest,
        created_at: new Date(input.now),
      });
      await tx`
        INSERT INTO market_scouting_activation_requests
          (application_id, company_id, request_id, revision, policy_digest,
           preview_digest, schedule_id, next_due_at, created_at)
        VALUES (
          ${input.applicationId}, ${input.companyId}, ${input.requestId},
          ${revision}, ${input.policyDigest}, ${input.previewDigest},
          ${input.scheduleId}, ${input.nextDueAt}, ${input.now}
        )
      `;
      await tx`
        UPDATE market_scouting_activation_intents
        SET policy_revision = ${revision}, updated_at = ${input.now}
        WHERE application_id = ${input.applicationId}
          AND request_id = ${input.requestId} AND status = 'pending'
      `;
      return result;
    });
  }

  async pausePolicy(input: {
    applicationId: string;
    expectedRevision: number;
    now: string;
  }): Promise<boolean> {
    const rows = await this.sql<Array<{ application_id: string }>>`
      UPDATE market_scouting_policy_heads
      SET lifecycle = 'paused', updated_at = ${input.now}
      WHERE application_id = ${input.applicationId}
        AND revision = ${input.expectedRevision}
        AND lifecycle = 'active'
      RETURNING application_id
    `;
    return rows.length === 1;
  }

  async advanceNextDue(input: {
    applicationId: string;
    expectedRevision: number;
    nextDueAt: string;
    now: string;
  }): Promise<boolean> {
    const rows = await this.sql<Array<{ application_id: string }>>`
      UPDATE market_scouting_policy_heads
      SET next_due_at = ${input.nextDueAt}, updated_at = ${input.now}
      WHERE application_id = ${input.applicationId}
        AND revision = ${input.expectedRevision} AND lifecycle = 'active'
      RETURNING application_id
    `;
    return rows.length === 1;
  }

  async admitCycle(state: MarketScoutingCycleState): Promise<boolean> {
    const rows = await this.sql<Array<{ id: string }>>`
      INSERT INTO market_scouting_cycle_state
        (id, application_id, company_id, policy_revision, policy_digest,
         cycle_key, run_id, schedule_id, status, started_at, finished_at,
         next_due_at, progress)
      VALUES (
        ${state.id}, ${state.applicationId}, ${state.companyId},
        ${state.policyRevision}, ${state.policyDigest}, ${state.cycleKey},
        ${state.runId}, ${state.scheduleId}, ${state.status}, ${state.startedAt},
        ${state.finishedAt}, ${state.nextDueAt}, ${this.sql.json(state.progress ?? {})}
      )
      ON CONFLICT (application_id, policy_revision, cycle_key) DO NOTHING
      RETURNING id
    `;
    return rows.length === 1;
  }

  async updateCycleProgress(input: {
    applicationId: string;
    cycleId: string;
    progress: MarketScoutingCycleReceipt;
    status: MarketScoutingCycleReceipt["status"];
    nextDueAt: string | null;
    now: string;
  }): Promise<boolean> {
    const rows = await this.sql<Array<{ id: string }>>`
      UPDATE market_scouting_cycle_state
      SET progress = ${this.sql.json(input.progress)}, status = ${input.status},
        next_due_at = ${input.nextDueAt}, updated_at = ${input.now}
      WHERE application_id = ${input.applicationId} AND id = ${input.cycleId}
        AND NOT EXISTS (
          SELECT 1 FROM market_scouting_cycle_receipts receipt
          WHERE receipt.cycle_id = market_scouting_cycle_state.id
        )
      RETURNING id
    `;
    return rows.length === 1;
  }

  async settleCycle(receipt: MarketScoutingCycleReceipt): Promise<void> {
    const value = MarketScoutingCycleReceiptSchema.parse(receipt);
    await this.sql.begin(async (tx) => {
      const rows = await tx<Array<{ id: string }>>`
        UPDATE market_scouting_cycle_state
        SET status = ${value.status}, finished_at = ${value.finishedAt},
          next_due_at = ${value.nextDueAt}, progress = ${tx.json(value)},
          updated_at = now()
        WHERE id = ${value.id} AND application_id = ${value.applicationId}
          AND NOT EXISTS (
            SELECT 1 FROM market_scouting_cycle_receipts settled
            WHERE settled.cycle_id = market_scouting_cycle_state.id
          )
        RETURNING id
      `;
      if (rows.length !== 1)
        throw new Error("Market scouting cycle state is missing");
      await tx`
        INSERT INTO market_scouting_cycle_receipts
          (cycle_id, application_id, company_id, policy_revision, cycle_key, receipt)
        SELECT id, application_id, company_id, policy_revision, cycle_key, ${tx.json(value)}
        FROM market_scouting_cycle_state WHERE id = ${value.id}
        ON CONFLICT (cycle_id) DO NOTHING
      `;
    });
  }

  async getCycleState(
    applicationId: string,
    policyRevision: number,
    cycleKey: string,
  ): Promise<MarketScoutingCycleState | null> {
    const rows = await this.sql<
      Array<{
        id: string;
        application_id: string;
        company_id: string;
        policy_revision: number;
        policy_digest: string;
        cycle_key: string;
        run_id: string | null;
        schedule_id: string | null;
        status: MarketScoutingCycleState["status"];
        started_at: Date;
        finished_at: Date | null;
        next_due_at: Date | null;
        progress: unknown;
      }>
    >`
      SELECT * FROM market_scouting_cycle_state
      WHERE application_id = ${applicationId}
        AND policy_revision = ${policyRevision} AND cycle_key = ${cycleKey}
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      applicationId: row.application_id,
      companyId: row.company_id,
      policyRevision: row.policy_revision,
      policyDigest: row.policy_digest,
      cycleKey: row.cycle_key,
      runId: row.run_id,
      scheduleId: row.schedule_id,
      status: row.status,
      startedAt: row.started_at.toISOString(),
      finishedAt: row.finished_at?.toISOString() ?? null,
      nextDueAt: row.next_due_at?.toISOString() ?? null,
      progress: row.progress,
    };
  }

  async listCycleReceipts(
    applicationId: string,
    limit = 20,
    window?: { from: string; before: string },
  ): Promise<readonly MarketScoutingCycleReceipt[]> {
    const safeLimit = Math.max(1, Math.min(1001, Math.floor(limit)));
    const rows = await this.sql<Array<{ receipt: unknown }>>`
      SELECT receipt
      FROM market_scouting_cycle_receipts
      WHERE application_id = ${applicationId}
        AND (${window?.from ?? null}::timestamptz IS NULL
          OR (receipt->>'startedAt')::timestamptz >= ${window?.from ?? null}::timestamptz)
        AND (${window?.before ?? null}::timestamptz IS NULL
          OR (receipt->>'startedAt')::timestamptz < ${window?.before ?? null}::timestamptz)
      ORDER BY (receipt->>'startedAt')::timestamptz DESC
      LIMIT ${safeLimit}
    `;
    return rows.map((row) =>
      MarketScoutingCycleReceiptSchema.parse(row.receipt),
    );
  }

  async listPendingFindingsProjections(
    applicationId?: string,
    limit = 50,
    window?: { from: string; before: string },
    projectableOnly = false,
  ): Promise<readonly MarketScoutingPendingFindingsProjection[]> {
    const safeLimit = Math.max(1, Math.min(1001, Math.floor(limit)));
    const rows = await this.sql<
      Array<{
        cycle_id: string;
        application_id: string;
        company_id: string;
        receipt: unknown;
        findings_projection: unknown;
      }>
    >`
      SELECT cycle.id AS cycle_id, cycle.application_id, cycle.company_id,
             receipt.receipt, cycle.findings_projection
        FROM market_scouting_cycle_state cycle
        JOIN market_scouting_cycle_receipts receipt
          ON receipt.cycle_id = cycle.id
         AND receipt.application_id = cycle.application_id
         AND receipt.company_id = cycle.company_id
       WHERE (${applicationId ?? null}::uuid IS NULL
          OR cycle.application_id = ${applicationId ?? null}::uuid)
         AND cycle.findings_projected_at IS NULL
         AND (NOT ${projectableOnly} OR EXISTS (
           SELECT 1
             FROM market_scouting_policy_heads head
             JOIN applications app ON app.id = cycle.application_id
             JOIN application_controls controls
               ON controls.application_id = cycle.application_id
            WHERE head.application_id = cycle.application_id
              AND head.lifecycle = 'active'
              AND app.status = 'active'
              AND controls.external_actions_enabled = true
         ))
         AND (${window?.from ?? null}::timestamptz IS NULL
           OR cycle.started_at >= ${window?.from ?? null}::timestamptz)
         AND (${window?.before ?? null}::timestamptz IS NULL
           OR cycle.started_at < ${window?.before ?? null}::timestamptz)
       ORDER BY receipt.settled_at ASC, cycle.id ASC
       LIMIT ${safeLimit}
    `;
    return rows.map((row) => ({
      cycleId: row.cycle_id,
      applicationId: row.application_id,
      companyId: row.company_id,
      receipt: MarketScoutingCycleReceiptSchema.parse(row.receipt),
      projection:
        row.findings_projection === null
          ? null
          : MarketScoutingFindingProjectionCheckpointSchema.parse(
              row.findings_projection,
            ),
    }));
  }

  async countActiveCycles(
    applicationId: string,
    window?: { from: string; before: string },
  ): Promise<number> {
    const rows = await this.sql<Array<{ count: number }>>`
      SELECT count(*)::int AS count
        FROM market_scouting_cycle_state cycle
       WHERE cycle.application_id = ${applicationId}
         AND cycle.status IN ('admitted', 'executing')
         AND cycle.finished_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM market_scouting_cycle_receipts receipt
            WHERE receipt.cycle_id = cycle.id
              AND receipt.application_id = cycle.application_id
         )
         AND (${window?.from ?? null}::timestamptz IS NULL
           OR cycle.started_at >= ${window?.from ?? null}::timestamptz)
         AND (${window?.before ?? null}::timestamptz IS NULL
           OR cycle.started_at < ${window?.before ?? null}::timestamptz)
    `;
    return rows[0]?.count ?? 0;
  }

  async markFindingsProjectionComplete(input: {
    applicationId: string;
    cycleId: string;
    now: string;
    projection: JsonValue;
  }): Promise<boolean> {
    const rows = await this.sql<Array<{ id: string }>>`
      UPDATE market_scouting_cycle_state cycle
         SET findings_projected_at = ${input.now},
             findings_projection = ${this.sql.json(input.projection)},
             updated_at = ${input.now}
       WHERE cycle.application_id = ${input.applicationId}
         AND cycle.id = ${input.cycleId}
         AND cycle.findings_projected_at IS NULL
         AND EXISTS (
           SELECT 1 FROM market_scouting_cycle_receipts receipt
            WHERE receipt.cycle_id = cycle.id
              AND receipt.application_id = cycle.application_id
         )
      RETURNING cycle.id
    `;
    return rows.length === 1;
  }

  async getPolicyRevision(
    applicationId: string,
    revision: number,
  ): Promise<MarketScoutingPolicyRevision | null> {
    const rows = await this.sql<
      Array<{
        application_id: string;
        company_id: string;
        revision: number;
        config: unknown;
        policy_digest: string;
        created_at: Date;
      }>
    >`
      SELECT application_id, company_id, revision, config, policy_digest,
             created_at
        FROM market_scouting_policy_revisions
       WHERE application_id = ${applicationId} AND revision = ${revision}
       LIMIT 1
    `;
    const row = rows[0];
    return row
      ? {
          applicationId: row.application_id,
          companyId: row.company_id,
          revision: row.revision,
          policyDigest: row.policy_digest,
          config: MarketScoutingPolicyConfigSchema.parse(row.config),
          createdAt: row.created_at.toISOString(),
        }
      : null;
  }

  async listCurrentFindings(
    applicationId: string,
    options: {
      limit?: number;
      from?: string;
      before?: string;
      currentVerifiedClaims?: readonly string[];
    } = {},
  ): Promise<readonly MarketScoutingCurrentFinding[]> {
    const limit = Math.min(Math.max(Math.floor(options.limit ?? 20), 1), 1001);
    const currentVerifiedClaims = options.currentVerifiedClaims ?? [];
    const rows = await this.sql<
      Array<{
        finding: unknown;
        content: unknown;
        content_sha256: string;
        external_key_sha256: string;
        lifecycle: "active" | "deleted";
        source_updated_at: Date;
      }>
    >`
      SELECT finding.value AS finding, evidence.content,
             evidence.content_sha256, mention.external_key_sha256,
             mention.lifecycle, mention.source_updated_at
        FROM market_scouting_cycle_state cycle
        JOIN market_scouting_cycle_receipts receipt
          ON receipt.cycle_id = cycle.id
         AND receipt.application_id = cycle.application_id
         AND receipt.company_id = cycle.company_id
        CROSS JOIN LATERAL jsonb_array_elements(
          COALESCE(cycle.findings_projection->'findings', '[]'::jsonb)
        ) finding(value)
        JOIN social_listening_mentions mention
          ON mention.application_id = cycle.application_id
         AND mention.company_id = cycle.company_id
         AND mention.provider = ${publicForumProvider}
         AND mention.lifecycle = 'active'
         AND mention.current_evidence_id = (finding.value->>'evidenceId')::uuid
        JOIN evidence_records evidence
          ON evidence.application_id = cycle.application_id
         AND evidence.company_id = cycle.company_id
         AND evidence.id = mention.current_evidence_id
         AND evidence.source = ${publicDiscussionEvidenceSource}
         AND evidence.sensitivity IN ('public', 'internal')
         AND (evidence.expires_at IS NULL OR evidence.expires_at > statement_timestamp())
         AND evidence.content->>'lifecycle' = 'active'
       WHERE cycle.application_id = ${applicationId}
         AND cycle.findings_projected_at IS NOT NULL
        AND cycle.findings_projection->>'disposition' = 'projected'
        AND finding.value->>'claim' = ANY(${currentVerifiedClaims}::text[])
         AND (${options.from ?? null}::timestamptz IS NULL
           OR cycle.started_at >= ${options.from ?? null}::timestamptz)
         AND (${options.before ?? null}::timestamptz IS NULL
           OR cycle.started_at < ${options.before ?? null}::timestamptz)
       ORDER BY cycle.started_at DESC, finding.value->>'rank' DESC,
                finding.value->>'opportunityId' ASC
       LIMIT ${limit}
    `;
    return rows.map((row) => {
      const content = PublicDiscussionEvidenceContentSchema.safeParse(
        row.content,
      );
      if (
        !content.success ||
        row.lifecycle !== "active" ||
        content.data.lifecycle !== row.lifecycle ||
        content.data.externalKeySha256 !== row.external_key_sha256 ||
        content.data.capturedAt !== row.source_updated_at.toISOString() ||
        canonicalSha256(content.data) !== row.content_sha256
      )
        throw new Error(
          "Current public forum evidence failed source projection validation",
        );
      const finding = MarketScoutingFindingProjectionSchema.parse(row.finding);
      return { ...finding, sourceUrl: content.data.sourceUrl };
    });
  }
}
