import {
  AutonomyEvidenceSnapshotSchema,
  type AutonomyEvidenceSnapshot,
} from "@lantern/contracts";
import type { TransactionSql } from "postgres";
import { canonicalSha256 } from "./canonical-json.js";
import { EvidenceDigestMismatchError } from "./evidence-store.js";

/** Public-only canonical metadata; no raw evidence crosses this read boundary. */
export async function readAutonomyEvidenceSnapshot(
  sql: TransactionSql,
  applicationId: string,
  capability: string,
  actionType: string,
  asOf: string,
  evidenceIds: readonly string[],
): Promise<AutonomyEvidenceSnapshot> {
  // Validate before UUID array casts and reject duplicate/overbroad requests.
  const base = AutonomyEvidenceSnapshotSchema.parse({
    source: "canonical_public_evidence",
    applicationId,
    capability,
    actionType,
    asOf,
    available: true,
    references: [],
    unavailableIds: evidenceIds,
    dispatchPermissionGranted: false,
  });
  const ids = base.unavailableIds;
  const rows = ids.length
    ? await sql<
        {
          id: string;
          observed_at: Date;
          expires_at: Date | null;
          content: unknown;
          content_sha256: string;
        }[]
      >`
    SELECT e.id::text, e.observed_at, e.expires_at, e.content, e.content_sha256
    FROM evidence_records e JOIN applications a ON a.id = e.application_id AND a.company_id = e.company_id
    WHERE e.application_id = ${applicationId} AND e.id = ANY(${sql.array(ids)}::uuid[])
      AND e.sensitivity = 'public' AND e.observed_at <= ${asOf}::timestamptz
      AND e.created_at <= ${asOf}::timestamptz
      AND (e.expires_at IS NULL OR e.expires_at > ${asOf}::timestamptz)`
    : [];
  const found = new Map(rows.map((row) => [row.id, row]));
  const references = ids.flatMap((id) => {
    const row = found.get(id);
    if (!row) return [];
    if (canonicalSha256(row.content) !== row.content_sha256)
      throw new EvidenceDigestMismatchError(
        "Canonical autonomy evidence digest mismatch",
      );
    return [
      {
        id,
        observedAt: row.observed_at.toISOString(),
        expiresAt: row.expires_at?.toISOString() ?? null,
        contentSha256: row.content_sha256,
      },
    ];
  });
  return AutonomyEvidenceSnapshotSchema.parse({
    ...base,
    references,
    unavailableIds: ids.filter((id) => !found.has(id)),
  });
}
