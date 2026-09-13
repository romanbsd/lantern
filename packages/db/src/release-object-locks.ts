import type { Sql, TransactionSql } from "postgres";
import { requireTransactionHandle } from "./transaction-handle.js";

/**
 * A release object as the provider identifies it. Records that describe the
 * same object are ordered against each other, so everything that writes or
 * reads them must agree on this identity.
 */
export type ReleaseObjectIdentity = {
  artifactId: string;
  track: string;
  versionCode: string;
};

/**
 * Reads the release object a record describes from the record's own content.
 * The identity is never taken from a caller, so two records agree on the
 * object they order against only by naming the same one.
 */
export function releaseObjectIdentityFromContent(
  content: unknown,
): ReleaseObjectIdentity | null {
  if (typeof content !== "object" || content === null) return null;
  const { artifactId, track, versionCode } = content as {
    artifactId?: unknown;
    track?: unknown;
    versionCode?: unknown;
  };
  if (
    typeof artifactId !== "string" ||
    typeof track !== "string" ||
    (typeof versionCode !== "string" && typeof versionCode !== "number")
  ) {
    return null;
  }
  return { artifactId, track, versionCode: String(versionCode) };
}

/**
 * Serialises the writers and the readers of one release object's evidence.
 *
 * A transition that must commit against the newest record of a release cannot
 * get that guarantee from its own snapshot: under READ COMMITTED another
 * transaction may insert a newer record between the check and the commit. The
 * recorder of those records therefore takes this lock too, so a transition
 * holding it cannot be overtaken for the release it is deciding on.
 *
 * The handle is a union because the release-train callers pass a handle they
 * type as `Sql`; the lock is advisory-transaction-scoped, so it is only
 * meaningful when that handle is a transaction in flight, and one that is not
 * is refused rather than taking a lock that outlives nothing.
 */
export async function lockReleaseObjectEvidence(
  tx: Sql | TransactionSql,
  applicationId: string,
  release: ReleaseObjectIdentity,
): Promise<void> {
  requireTransactionHandle(tx, "lockReleaseObjectEvidence");
  await tx`
    SELECT pg_advisory_xact_lock(
      hashtextextended(
        ${`release-object-evidence:${applicationId}:${release.artifactId}:${release.track}:${release.versionCode}`},
        0
      )
    )
  `;
}
