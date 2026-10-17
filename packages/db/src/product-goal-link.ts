import { RoadmapItemGoalCommitmentLinkSchema } from "@lantern/contracts";
import type { TransactionSql } from "postgres";
import type { RoadmapItemGoalCommitmentLinkCreateRequest } from "./product-goal-commitment-store.js";

// Transaction primitive shared by explicit link requests and atomic proposals.
// Callers validate admission and serialize their logical request before insertion.
export async function insertRoadmapGoalLink(
  sql: TransactionSql,
  input: RoadmapItemGoalCommitmentLinkCreateRequest,
) {
  const record = RoadmapItemGoalCommitmentLinkSchema.parse(input);
  await sql`
    INSERT INTO product_roadmap_item_goal_commitment_links (
      application_id, id, roadmap_item_id, goal_commitment_id,
      request_id, request_sha256, created_by, created_at
    ) VALUES (
      ${record.applicationId}, ${record.id}, ${record.roadmapItemId},
      ${record.goalCommitmentId}, ${record.requestId}, ${record.requestSha256},
      ${record.createdBy}, ${record.createdAt}
    )
  `;
  return record;
}
