import {
  ApplicationConfigurationSchema,
  GoalCommitmentSchema,
  type RoadmapDecisionReasonCode,
  type RoadmapItem,
} from "@lantern/contracts";
import type { Sql, TransactionSql } from "postgres";
import { canonicalSha256 } from "./canonical-json.js";
import { requireFeedback } from "./product-feedback-store.js";
import {
  hydrateSupportSources,
  supportSourceRecallBlocked,
} from "./support-product-signal-store.js";

/** Canonical facts only. Never accept caller-authored availability descriptors. */
export async function roadmapAdmissionReasons(
  tx: TransactionSql,
  item: RoadmapItem,
  citedEvidenceId: string,
  stage: "proposal" | "commit",
): Promise<RoadmapDecisionReasonCode[]> {
  // Acquire the parent FK lock before configuration/source locks. Configuration
  // writers lock the application first; reversing that order can deadlock.
  await tx`SELECT id FROM applications WHERE id = ${item.applicationId} FOR KEY SHARE`;
  const proposal = item.feedbackProposal;
  const references = await tx<Array<{ id: string }>>`
    SELECT DISTINCT feedback.id::text
      FROM product_feedback_submissions feedback
      JOIN evidence_records evidence ON evidence.application_id = feedback.application_id
       AND evidence.content->>'kind' = 'customer_voice'
       AND evidence.content->>'provider' = feedback.provider
       AND evidence.content->>'externalKeySha256' = feedback.external_key_sha256
     WHERE feedback.application_id = ${item.applicationId}
       AND evidence.id = ANY(${[item.originEvidenceId, citedEvidenceId]}::uuid[])
  `;
  if (!proposal && references.length > 0) return ["feedback_proposal_required"];
  if (!proposal && stage === "proposal") return [];

  const reasons: RoadmapDecisionReasonCode[] = [];
  let feedbackExists = false;
  if (proposal) {
    const feedbackRows = await tx<Array<{ id: string }>>`
      SELECT id::text FROM product_feedback_submissions
       WHERE application_id = ${item.applicationId} AND id = ${proposal.feedbackId} FOR SHARE
    `;
    feedbackExists = feedbackRows.length === 1;
    if (
      !feedbackExists ||
      references.length !== 1 ||
      references[0]?.id !== proposal.feedbackId ||
      citedEvidenceId !== item.originEvidenceId
    )
      reasons.push("feedback_proposal_stale");
  }

  const parents = proposal
    ? await tx<Array<{ id: string }>>`
    SELECT source.evidence_id::text AS id FROM support_product_materializations materialization
      JOIN support_product_signal_cluster_evidence source
        ON source.application_id = materialization.application_id AND source.cluster_id = materialization.cluster_id
     WHERE materialization.application_id = ${item.applicationId}
       AND materialization.feedback_id = ${proposal.feedbackId}
  `
    : [];
  const sourceIds = [
    ...new Set([
      item.originEvidenceId,
      citedEvidenceId,
      ...parents.map((row) => row.id),
    ]),
  ].sort();
  // Lock the exact current source set before fresh hydration. A correction or
  // privacy operation that won the race is observed; a later one waits until
  // this decision commits. No global application lock or recursive traversal.
  await tx`SELECT id FROM evidence_records WHERE application_id = ${item.applicationId}
    AND id = ANY(${sourceIds}::uuid[]) ORDER BY id FOR SHARE`;
  await tx`SELECT current_evidence_id FROM customer_voice_items WHERE application_id = ${item.applicationId}
    AND current_evidence_id = ANY(${sourceIds}::uuid[]) ORDER BY provider, stream, external_key_sha256 FOR SHARE`;
  await tx`SELECT provider_message_id FROM support_investigation_message_state WHERE application_id = ${item.applicationId}
    AND evidence_id = ANY(${sourceIds}::uuid[]) ORDER BY provider_message_id FOR SHARE`;

  if (proposal && feedbackExists) {
    const feedback = await requireFeedback(
      tx as unknown as Sql,
      item.applicationId,
      proposal.feedbackId,
    );
    if (
      feedback.currentEvidenceId !== item.originEvidenceId ||
      feedback.version !== proposal.feedbackVersion ||
      feedback.lifecycle !== "active" ||
      feedback.status === "dismissed" ||
      feedback.status === "resolved"
    )
      reasons.push("feedback_proposal_stale");
    if (feedback.text === null) reasons.push("roadmap_evidence_unavailable");
  }
  if (proposal && !(await goalAvailable(tx, item, stage)))
    reasons.push("feedback_goal_unavailable");
  const sources = (
    await hydrateSupportSources(tx as unknown as Sql, sourceIds, {
      metadataOnly: true,
    })
  ).filter((source) => source.applicationId === item.applicationId);
  // Evaluate expiry after all potentially waiting goal/source locks.
  if (supportSourceRecallBlocked(sourceIds, sources))
    reasons.push("roadmap_evidence_unavailable");
  return [...new Set(reasons)].sort();
}

async function goalAvailable(
  tx: TransactionSql,
  item: RoadmapItem,
  stage: "proposal" | "commit",
) {
  const proposal = item.feedbackProposal;
  if (!proposal) return false;
  const rows = await tx<
    Array<{ specification: unknown }>
  >`SELECT specification FROM product_goal_commitments
    WHERE application_id = ${item.applicationId} AND id = ${proposal.goalCommitmentId} FOR SHARE`;
  if (!rows[0]) return false;
  const parsed = GoalCommitmentSchema.safeParse(rows[0].specification);
  if (!parsed.success) return false;
  const goal = parsed.data;
  if (
    goal.applicationId !== item.applicationId ||
    goal.id !== proposal.goalCommitmentId
  )
    return false;
  await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`${item.applicationId}:goal-commitment:${goal.goalSlug}`}, 0))`;
  const successors = await tx`SELECT id FROM product_goal_commitments
    WHERE application_id = ${item.applicationId} AND supersedes_commitment_id = ${goal.id}`;
  if (successors.length > 0) return false;
  const configurations = await tx<
    Array<{ configuration: unknown }>
  >`SELECT configuration FROM application_configurations
    WHERE application_id = ${item.applicationId} FOR SHARE`;
  const current = ApplicationConfigurationSchema.safeParse(
    configurations[0]?.configuration,
  );
  if (
    !current.success ||
    canonicalSha256(current.data) !== goal.configurationSha256
  )
    return false;
  const series =
    await tx`SELECT id FROM metric_series WHERE application_id = ${item.applicationId}
    AND id = ${goal.series.id} AND provider = ${goal.series.provider} AND stream = ${goal.series.stream}
    AND metric = ${goal.series.metric} AND unit = ${goal.series.unit}
    AND definition_sha256 = ${goal.series.definitionSha256} FOR SHARE`;
  if (series.length !== 1) return false;
  if (stage === "commit") {
    const links =
      await tx`SELECT id FROM product_roadmap_item_goal_commitment_links
      WHERE application_id = ${item.applicationId} AND roadmap_item_id = ${item.id}
        AND goal_commitment_id = ${goal.id}`;
    if (links.length === 0) return false;
  }
  return true;
}
