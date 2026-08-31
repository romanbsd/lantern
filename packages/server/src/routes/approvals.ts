import { Router } from "express";
import {
  ApprovalResolutionSchema,
  ApprovalSchema,
  ProjectIdSchema,
} from "@lantern/contracts";
import type { DatabaseClient } from "@lantern/db";
import { z } from "zod";
import { operatorFrom } from "../http.js";

type ApprovalRow = {
  id: string;
  project_id: string;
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

function mapApproval(row: ApprovalRow) {
  return ApprovalSchema.parse({
    id: row.id,
    projectId: row.project_id,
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

export function createApprovalsRouter(database: DatabaseClient): Router {
  const router = Router({ mergeParams: true });

  router.get<{ projectId: string }>("/", async (request, response) => {
    const projectId = ProjectIdSchema.parse(request.params.projectId);
    const rows = await database.sql<ApprovalRow[]>`
      SELECT a.id::text, a.project_id::text, a.asset_id::text, a.status,
             a.requested_at, a.resolved_at, a.resolved_by, a.reason,
             ast.title AS asset_title, ast.channel AS asset_channel,
             ast.format AS asset_format, ast.risk::text AS asset_risk
        FROM approvals a
        JOIN assets ast ON ast.project_id = a.project_id AND ast.id = a.asset_id
       WHERE a.project_id = ${projectId}
       ORDER BY a.requested_at DESC
    `;
    response.json({ approvals: rows.map(mapApproval) });
  });

  router.post<{ projectId: string; approvalId: string }>(
    "/:approvalId/resolve",
    async (request, response) => {
      const projectId = ProjectIdSchema.parse(request.params.projectId);
      const approvalId = z.string().uuid().parse(request.params.approvalId);
      const resolution = ApprovalResolutionSchema.parse(request.body);
      const operatorId = operatorFrom(response).id;
      const resolved = await database.sql.begin(async (transaction) => {
        const rows = await transaction<ApprovalRow[]>`
        UPDATE approvals
           SET status = ${resolution.status}, resolved_at = clock_timestamp(),
               resolved_by = ${operatorId}, reason = ${resolution.reason ?? null}
         WHERE project_id = ${projectId} AND id = ${approvalId} AND status = 'pending'
        RETURNING id::text, project_id::text, asset_id::text, status,
                  requested_at, resolved_at, resolved_by, reason
      `;
        const approval = rows[0];
        if (!approval) return null;
        await transaction`
        UPDATE assets
           SET status = ${resolution.status === "approved" ? "approved" : "quality_rejected"},
               updated_at = clock_timestamp()
         WHERE project_id = ${projectId} AND id = ${approval.asset_id}
      `;
        return mapApproval(approval);
      });
      if (!resolved) {
        response.status(409).json({ error: "approval_not_pending" });
        return;
      }
      response.json(resolved);
    },
  );

  return router;
}
