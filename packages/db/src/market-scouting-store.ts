import {
  MarketScoutingCycleReceiptSchema,
  MarketScoutingPolicyConfigSchema,
  type MarketScoutingCycleReceipt,
  type MarketScoutingPolicyConfig,
} from "@lantern/contracts";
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
  ): Promise<readonly MarketScoutingCycleReceipt[]> {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const rows = await this.sql<Array<{ receipt: unknown }>>`
      SELECT receipt
      FROM market_scouting_cycle_receipts
      WHERE application_id = ${applicationId}
      ORDER BY settled_at DESC
      LIMIT ${safeLimit}
    `;
    return rows.map((row) =>
      MarketScoutingCycleReceiptSchema.parse(row.receipt),
    );
  }
}
