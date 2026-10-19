import type {
  FeedbackRoadmapProposal,
  SupportRoadmapLineage,
  SupportRoadmapLineageUnavailableReason,
} from "@lantern/contracts";
import {
  SupportRoadmapLineageSchema,
  supportProductClusterMemberLimit,
  supportRoadmapLineageSourceLimit,
} from "@lantern/contracts";
import type { TransactionSql } from "postgres";
import {
  hydrateSupportSources,
  supportSourceRecallBlocked,
} from "./support-product-signal-store.js";

const maxSignals = supportProductClusterMemberLimit;
const maxSources = supportRoadmapLineageSourceLimit;

type ReceiptRow = {
  id: string;
  feedback_id: string;
  cluster_id: string;
  cluster_version: number;
  cluster_sha256: string;
  request_id: string;
  request_sha256: string;
  evidence_id: string;
};

function unavailable(
  receipt: Partial<ReceiptRow>,
  reason: SupportRoadmapLineageUnavailableReason,
  currentClusterVersion: number | null = null,
): SupportRoadmapLineage {
  return SupportRoadmapLineageSchema.parse({
    status: "unavailable",
    materializationId: receipt.id ?? null,
    feedbackId: receipt.feedback_id ?? null,
    clusterId: receipt.cluster_id ?? null,
    recordedClusterVersion: receipt.cluster_version ?? null,
    currentClusterVersion,
    reason,
    signalIds: [],
    sourceEvidenceIds: [],
  });
}

/**
 * The caller must provide a read-only REPEATABLE READ transaction so every
 * lineage check describes one consistent snapshot.
 */
export async function readSupportRoadmapLineage(
  sql: TransactionSql,
  applicationId: string,
  proposal: FeedbackRoadmapProposal | undefined,
  originEvidenceId: string,
): Promise<SupportRoadmapLineage | null> {
  if (!proposal) return null;

  const receipts = await sql<ReceiptRow[]>`
    SELECT id::text, feedback_id::text, cluster_id::text, cluster_version,
           cluster_sha256, request_id::text, request_sha256, evidence_id::text
      FROM support_product_materializations
     WHERE application_id = ${applicationId} AND feedback_id = ${proposal.feedbackId}
     ORDER BY created_at, id
     LIMIT 2
  `;
  const [receipt] = receipts;
  if (!receipt) return null;
  if (receipts.length !== 1)
    return unavailable(
      { feedback_id: proposal.feedbackId },
      "ambiguous_receipt",
    );

  const feedbackRows = await sql<
    Array<{
      version: number;
      status: string;
      lifecycle: string;
      current_evidence_id: string;
    }>
  >`
    SELECT feedback.version, feedback.status, voice.lifecycle,
           voice.current_evidence_id::text
      FROM product_feedback_submissions feedback
      JOIN customer_voice_items voice
        ON voice.application_id = feedback.application_id
       AND voice.provider = feedback.provider
       AND voice.stream = feedback.stream
       AND voice.external_key_sha256 = feedback.external_key_sha256
     WHERE feedback.application_id = ${applicationId}
       AND feedback.id = ${proposal.feedbackId}
  `;
  const feedback = feedbackRows[0];
  if (!feedback) return unavailable(receipt, "feedback_mismatch");
  if (
    receipt.evidence_id !== originEvidenceId ||
    feedback.version !== proposal.feedbackVersion ||
    feedback.lifecycle !== "active" ||
    feedback.status === "resolved" ||
    feedback.status === "dismissed" ||
    feedback.current_evidence_id !== receipt.evidence_id
  )
    return unavailable(receipt, "feedback_mismatch");

  const clusterRows = await sql<
    Array<{
      version: number;
      canonical_sha256: string;
      status: string;
      event_sequence: number | null;
      event_request_id: string | null;
      event_request_sha256: string | null;
      event_kind: string | null;
      event_status: string | null;
    }>
  >`
    SELECT cluster.version, cluster.canonical_sha256, cluster.status,
           event.sequence AS event_sequence, event.request_id::text AS event_request_id,
           event.request_sha256 AS event_request_sha256, event.kind AS event_kind,
           event.status AS event_status
      FROM support_product_signal_clusters cluster
      LEFT JOIN LATERAL (
        SELECT sequence, request_id, request_sha256, kind, status
          FROM support_product_signal_cluster_events
         WHERE application_id = cluster.application_id
           AND cluster_id = cluster.id
         ORDER BY sequence DESC
         LIMIT 1
      ) event ON true
     WHERE cluster.application_id = ${applicationId} AND cluster.id = ${receipt.cluster_id}
  `;
  const cluster = clusterRows[0];
  if (!cluster) return unavailable(receipt, "cluster_changed");
  const currentVersion = cluster.version;
  // Materialization atomically advances the cluster version and appends the
  // matching validated event at that same sequence.
  if (
    cluster.version !== receipt.cluster_version + 1 ||
    cluster.canonical_sha256 !== receipt.cluster_sha256 ||
    cluster.status !== "validated" ||
    cluster.event_sequence !== cluster.version ||
    cluster.event_kind !== "materialized" ||
    cluster.event_status !== "validated" ||
    cluster.event_request_id !== receipt.request_id ||
    cluster.event_request_sha256 !== receipt.request_sha256
  )
    return unavailable(receipt, "cluster_changed", currentVersion);

  const members = await sql<
    Array<{
      signal_id: string;
      membership_state: string;
      signal_status: string;
    }>
  >`
    SELECT member.signal_id::text, member.membership_state, signal.status AS signal_status
      FROM support_product_signal_cluster_members member
      JOIN support_product_signals signal
        ON signal.application_id = member.application_id AND signal.id = member.signal_id
     WHERE member.application_id = ${applicationId} AND member.cluster_id = ${receipt.cluster_id}
     ORDER BY member.signal_id
     LIMIT ${maxSignals + 1}
  `;
  if (members.length === 0)
    return unavailable(receipt, "member_invalid", currentVersion);
  if (members.length > maxSignals)
    return unavailable(receipt, "member_limit_exceeded", currentVersion);
  if (
    members.some(
      (member) =>
        member.membership_state !== "validated" ||
        member.signal_status !== "validated",
    )
  )
    return unavailable(receipt, "member_invalid", currentVersion);

  const sourceRows = await sql<Array<{ evidence_id: string }>>`
    SELECT evidence_id::text
      FROM support_product_signal_cluster_evidence
     WHERE application_id = ${applicationId} AND cluster_id = ${receipt.cluster_id}
     ORDER BY evidence_id
     LIMIT ${maxSources + 1}
  `;
  if (sourceRows.length === 0 || sourceRows.length > maxSources)
    return unavailable(
      receipt,
      sourceRows.length > maxSources
        ? "source_limit_exceeded"
        : "source_unavailable",
      currentVersion,
    );

  const sourceEvidenceIds = sourceRows.map((row) => row.evidence_id);
  // The receipt is derived feedback with its own privacy lifecycle; metadata-only
  // hydration retains availability flags without projecting source content.
  const hydratedIds = [...new Set([...sourceEvidenceIds, receipt.evidence_id])];
  const hydrated = await hydrateSupportSources(sql, hydratedIds, {
    metadataOnly: true,
  });
  if (
    hydrated.some((source) => source.applicationId !== applicationId) ||
    supportSourceRecallBlocked(hydratedIds, hydrated)
  )
    return unavailable(receipt, "source_unavailable", currentVersion);

  return SupportRoadmapLineageSchema.parse({
    status: "available",
    materializationId: receipt.id,
    feedbackId: receipt.feedback_id,
    clusterId: receipt.cluster_id,
    recordedClusterVersion: receipt.cluster_version,
    currentClusterVersion: cluster.version,
    signalIds: members.map((member) => member.signal_id),
    sourceEvidenceIds,
  });
}
