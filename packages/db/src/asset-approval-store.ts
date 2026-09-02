import { ApprovalSchema, type Approval } from "@lantern/contracts";
import type { Sql } from "postgres";

type ApprovalRow = {
  id: string;
  application_id: string;
  asset_id: string;
  status: string;
  requested_at: Date;
  resolved_at: Date | null;
  resolved_by: string | null;
  reason: string | null;
  asset_title?: string | null;
  asset_channel?: string | null;
  asset_format?: string | null;
  asset_risk?: string | null;
};

export class AssetApprovalStateError extends Error {
  override readonly name = "AssetApprovalStateError";
}

export interface AssetApprovalStore {
  list(applicationId: string): Promise<readonly Approval[]>;
  resolve(
    applicationId: string,
    approvalId: string,
    status: "approved" | "rejected",
    actorId: string,
    reason: string | null,
  ): Promise<Approval>;
}

export class PostgresAssetApprovalStore implements AssetApprovalStore {
  constructor(private readonly sql: Sql) {}

  async list(applicationId: string): Promise<readonly Approval[]> {
    const rows = await this.sql<ApprovalRow[]>`
      SELECT a.id::text, a.application_id::text, a.asset_id::text, a.status,
             a.requested_at, a.resolved_at, a.resolved_by, a.reason,
             ast.title AS asset_title, ast.channel AS asset_channel,
             ast.format AS asset_format, ast.risk::text AS asset_risk
        FROM approvals a
        JOIN assets ast ON ast.application_id = a.application_id AND ast.id = a.asset_id
       WHERE a.application_id = ${applicationId}
       ORDER BY a.requested_at DESC
    `;
    return rows.map(mapApproval);
  }

  async resolve(
    applicationId: string,
    approvalId: string,
    status: "approved" | "rejected",
    actorId: string,
    reason: string | null,
  ): Promise<Approval> {
    const resolved = await this.sql.begin(async (transaction) => {
      const rows = await transaction<ApprovalRow[]>`
        UPDATE approvals
           SET status = ${status}, resolved_at = clock_timestamp(),
               resolved_by = ${actorId}, reason = ${reason}
         WHERE application_id = ${applicationId} AND id = ${approvalId} AND status = 'pending'
        RETURNING id::text, application_id::text, asset_id::text, status,
                  requested_at, resolved_at, resolved_by, reason
      `;
      const approval = rows[0];
      if (!approval) return null;
      await transaction`
        UPDATE assets
           SET status = ${status === "approved" ? "approved" : "quality_rejected"},
               updated_at = clock_timestamp()
         WHERE application_id = ${applicationId} AND id = ${approval.asset_id}
      `;
      return mapApproval(approval);
    });
    if (!resolved) {
      throw new AssetApprovalStateError(
        "Asset approval is no longer pending or does not exist",
      );
    }
    return resolved;
  }
}

function mapApproval(row: ApprovalRow): Approval {
  return ApprovalSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    assetId: row.asset_id,
    status: row.status,
    requestedAt: row.requested_at.toISOString(),
    resolvedAt: row.resolved_at?.toISOString() ?? null,
    resolvedBy: row.resolved_by,
    reason: row.reason,
    ...(row.asset_title
      ? {
          assetTitle: row.asset_title,
          assetChannel: row.asset_channel ?? undefined,
          assetFormat: row.asset_format ?? undefined,
          assetRisk: row.asset_risk ?? undefined,
        }
      : {}),
  });
}
