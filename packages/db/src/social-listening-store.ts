import type { CollectionCursor, Evidence } from "@lantern/company-model";
import {
  ApplicationIdSchema,
  PublicDiscussionEvidenceContentSchema,
  publicDiscussionEvidenceSource,
  publicForumProvider,
  MastodonMentionEvidenceContentSchema,
  SOCIAL_LISTENING_MASTODON_MENTION_SOURCE,
  SocialListeningOperatorMentionContentSchema,
  SocialListeningOperatorMentionSchema,
  mastodonProvider,
  type SocialListeningOperatorMention,
} from "@lantern/contracts";
import type { Sql } from "postgres";
import {
  EvidenceDigestMismatchError,
  recordEvidenceInTransaction,
} from "./evidence-store.js";
import { canonicalSha256 } from "./canonical-json.js";
import { PostgresMeasurementStore } from "./measurement-store.js";

export type SocialListeningMentionState = {
  companyId: string;
  applicationId: string;
  provider: string;
  connectionId: string;
  externalKeySha256: string;
  evidence: Evidence;
  lifecycle: "active" | "deleted";
  sourceUpdatedAt: string;
  seenAt: string;
  normalizedContentSha256?: string;
};

export class SocialListeningConflictError extends Error {
  override readonly name = "SocialListeningConflictError";
}

export class SocialListeningProjectionError extends Error {
  override readonly name = "SocialListeningProjectionError";
}

/**
 * Additive-correction upsert mirroring recordCustomerVoiceItemInTransaction:
 * history stays in evidence_records (immutable); only the current-state
 * projection row is compared/replaced, keyed by (application, provider,
 * external key) and ordered by the source's own updated timestamp so an
 * out-of-order/replayed page can never regress a newer known state.
 */
export async function recordSocialListeningMentionInTransaction(
  transaction: Sql,
  input: SocialListeningMentionState,
): Promise<"created" | "updated" | "unchanged" | "stale"> {
  await lockSocialListeningMentionKey(transaction, input);
  const currentRows = await transaction<
    Array<{
      current_evidence_id: string;
      lifecycle: "active" | "deleted";
      source_updated_at: Date;
      content: Evidence["content"];
      content_sha256: string;
      source: string;
    }>
  >`
SELECT item.current_evidence_id, item.lifecycle, item.source_updated_at,
evidence.content, evidence.content_sha256, evidence.source
FROM social_listening_mentions item
JOIN evidence_records evidence
 ON evidence.application_id = item.application_id
 AND evidence.id = item.current_evidence_id
WHERE item.application_id = ${input.applicationId}
 AND item.provider = ${input.provider}
 AND item.external_key_sha256 = ${input.externalKeySha256}
FOR UPDATE OF item
  `;
  const current = currentRows[0];
  if (input.provider === publicForumProvider)
    assertPublicForumMentionState(
      input,
      input.evidence.content,
      input.evidence.source,
      input.lifecycle,
      input.sourceUpdatedAt,
      input.evidence.applicationId,
    );
  if (!current) {
    const evidence = await recordEvidenceInTransaction(
      transaction,
      input.evidence,
    );
    await transaction`
      INSERT INTO social_listening_mentions (
        application_id, company_id, provider, connection_id,
        external_key_sha256, current_evidence_id, lifecycle,
        source_updated_at, first_seen_at, last_seen_at
      ) VALUES (
        ${input.applicationId}, ${input.companyId}, ${input.provider},
        ${input.connectionId}, ${input.externalKeySha256},
        ${evidence.id}, ${input.lifecycle}, ${input.sourceUpdatedAt},
        ${input.seenAt}, ${input.seenAt}
      )
    `;
    return "created";
  }
  const incomingTime = new Date(input.sourceUpdatedAt).getTime();
  const currentTime = current.source_updated_at.getTime();
  assertStoredEvidenceDigest(current.content, current.content_sha256);
  if (input.provider === publicForumProvider)
    assertPublicForumMentionState(
      input,
      current.content,
      current.source,
      current.lifecycle,
      current.source_updated_at.toISOString(),
    );
  if (incomingTime < currentTime) {
    // Public discussion intake deliberately refuses a stale capture before it
    // becomes model evidence. Existing provider collectors retain their
    // historical immutable observation trail for stale pages.
    if (input.provider === publicForumProvider) return "stale";
    await recordEvidenceInTransaction(transaction, input.evidence);
    return "stale";
  }
  if (
    input.normalizedContentSha256 &&
    current.lifecycle === input.lifecycle &&
    readNormalizedContentSha256(current.content) ===
      input.normalizedContentSha256
  ) {
    await transaction`
UPDATE social_listening_mentions SET last_seen_at = GREATEST(last_seen_at, ${input.seenAt})
WHERE application_id = ${input.applicationId}
 AND provider = ${input.provider}
 AND external_key_sha256 = ${input.externalKeySha256}
`;
    return "unchanged";
  }
  const evidence = await recordEvidenceInTransaction(
    transaction,
    input.evidence,
  );
  if (incomingTime === currentTime) {
    if (current.current_evidence_id !== evidence.id) {
      throw new SocialListeningConflictError(
        "A mention source version changed without a newer timestamp",
      );
    }
    await transaction`
      UPDATE social_listening_mentions SET last_seen_at = GREATEST(last_seen_at, ${input.seenAt})
       WHERE application_id = ${input.applicationId}
         AND provider = ${input.provider} AND external_key_sha256 = ${input.externalKeySha256}
    `;
    return "unchanged";
  }
  await transaction`
    UPDATE social_listening_mentions SET current_evidence_id = ${evidence.id},
           lifecycle = ${input.lifecycle}, source_updated_at = ${input.sourceUpdatedAt},
           last_seen_at = GREATEST(last_seen_at, ${input.seenAt})
     WHERE application_id = ${input.applicationId}
       AND provider = ${input.provider} AND external_key_sha256 = ${input.externalKeySha256}
  `;
  return "updated";
}

function readNormalizedContentSha256(
  content: Evidence["content"],
): string | null {
  if (typeof content !== "object" || content === null || Array.isArray(content))
    return null;
  const digest = (content as Record<string, unknown>).normalizedContentSha256;
  return typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest)
    ? digest
    : null;
}

function assertStoredEvidenceDigest(
  content: Evidence["content"],
  contentSha256: string,
): void {
  if (canonicalSha256(content) !== contentSha256)
    throw new EvidenceDigestMismatchError(
      "Current social listening evidence failed canonical digest validation",
    );
}

function assertPublicForumMentionState(
  state: Pick<
    SocialListeningMentionState,
    "applicationId" | "provider" | "externalKeySha256"
  >,
  content: Evidence["content"],
  source: string,
  lifecycle: "active" | "deleted",
  sourceUpdatedAt: string,
  evidenceApplicationId = state.applicationId,
): void {
  if (
    state.provider !== publicForumProvider ||
    evidenceApplicationId !== state.applicationId
  )
    throw new SocialListeningProjectionError(
      "Public forum evidence has a mismatched provider or application scope",
    );
  if (source !== publicDiscussionEvidenceSource)
    throw new SocialListeningProjectionError(
      "Public forum evidence has an unexpected source namespace",
    );
  const parsed = PublicDiscussionEvidenceContentSchema.safeParse(content);
  if (
    !parsed.success ||
    parsed.data.externalKeySha256 !== state.externalKeySha256 ||
    parsed.data.lifecycle !== lifecycle ||
    parsed.data.capturedAt !== sourceUpdatedAt
  ) {
    throw new SocialListeningProjectionError(
      "Public forum evidence does not match its current source identity or capture ordering",
    );
  }
}

async function lockSocialListeningMentionKey(
  transaction: Sql,
  input: SocialListeningMentionState,
): Promise<void> {
  const lockKey = canonicalSha256({
    applicationId: input.applicationId,
    provider: input.provider,
    externalKeySha256: input.externalKeySha256,
  });
  await transaction`
SELECT pg_advisory_xact_lock(hashtextextended(${`social-listening-mention:${lockKey}`}, 0))
`;
}

export type SocialListeningMentionRow = {
  externalKeySha256: string;
  lifecycle: "active" | "deleted";
  sourceUpdatedAt: string;
  firstSeenAt: string;
  lastSeenAt: string;
  evidenceId: string;
  content: Evidence["content"];
};

export interface SocialListeningStore {
  getCursor(
    applicationId: string,
    provider: string,
    stream: string,
  ): Promise<CollectionCursor | null>;
  recordCollectionSuccess(cursor: CollectionCursor): Promise<CollectionCursor>;
  recordCollectionFailure(cursor: CollectionCursor): Promise<CollectionCursor>;
  getMentionState(
    applicationId: string,
    provider: string,
    externalKeySha256: string,
  ): Promise<{
    lifecycle: "active" | "deleted";
    sourceUpdatedAt: string;
  } | null>;
  getMentionEvidenceState(
    applicationId: string,
    provider: string,
    externalKeySha256: string,
  ): Promise<SocialListeningMentionRow | null>;
  recordMention(
    input: SocialListeningMentionState,
  ): Promise<"created" | "updated" | "unchanged" | "stale">;
  listMentions(
    applicationId: string,
    options?: { limit?: number; includeDeleted?: boolean },
  ): Promise<readonly SocialListeningMentionRow[]>;
}

export class PostgresSocialListeningStore implements SocialListeningStore {
  private readonly cursors: PostgresMeasurementStore;

  constructor(private readonly sql: Sql) {
    this.cursors = new PostgresMeasurementStore(sql);
  }

  getCursor(applicationId: string, provider: string, stream: string) {
    return this.cursors.getCursor(applicationId, provider, stream);
  }

  recordCollectionSuccess(cursor: CollectionCursor) {
    return this.cursors.recordCollectionSuccess(cursor);
  }

  recordCollectionFailure(cursor: CollectionCursor) {
    return this.cursors.recordCollectionFailure(cursor);
  }

  /**
   * Lets callers reuse an already-recorded lifecycle/timestamp instead of
   * minting a fresh one on every re-observation (e.g. a provider-supplied
   * deletion tombstone has no source timestamp of its own).
   */
  async getMentionState(
    applicationId: string,
    provider: string,
    externalKeySha256: string,
  ): Promise<{
    lifecycle: "active" | "deleted";
    sourceUpdatedAt: string;
  } | null> {
    const rows = await this.sql<
      Array<{ lifecycle: "active" | "deleted"; source_updated_at: Date }>
    >`
      SELECT lifecycle, source_updated_at
        FROM social_listening_mentions
       WHERE application_id = ${applicationId}
         AND provider = ${provider}
         AND external_key_sha256 = ${externalKeySha256}
    `;
    const row = rows[0];
    if (!row) return null;
    return {
      lifecycle: row.lifecycle,
      sourceUpdatedAt: row.source_updated_at.toISOString(),
    };
  }

  async getMentionEvidenceState(
    applicationId: string,
    provider: string,
    externalKeySha256: string,
  ): Promise<SocialListeningMentionRow | null> {
    const rows = await this.sql<
      Array<{
        external_key_sha256: string;
        lifecycle: "active" | "deleted";
        source_updated_at: Date;
        first_seen_at: Date;
        last_seen_at: Date;
        evidence_id: string;
        content: Evidence["content"];
        content_sha256: string;
        source: string;
      }>
    >`
      SELECT item.external_key_sha256, item.lifecycle, item.source_updated_at,
        item.first_seen_at, item.last_seen_at,
        item.current_evidence_id AS evidence_id,
        evidence.content, evidence.content_sha256, evidence.source
      FROM social_listening_mentions item
      JOIN evidence_records evidence
        ON evidence.application_id = item.application_id
        AND evidence.id = item.current_evidence_id
      WHERE item.application_id = ${applicationId}
        AND item.provider = ${provider}
        AND item.external_key_sha256 = ${externalKeySha256}
      LIMIT 1
    `;
    const row = rows[0];
    if (!row) return null;
    assertStoredEvidenceDigest(row.content, row.content_sha256);
    if (provider === publicForumProvider)
      assertPublicForumMentionState(
        { applicationId, provider, externalKeySha256 },
        row.content,
        row.source,
        row.lifecycle,
        row.source_updated_at.toISOString(),
      );
    return {
      externalKeySha256: row.external_key_sha256,
      lifecycle: row.lifecycle,
      sourceUpdatedAt: row.source_updated_at.toISOString(),
      firstSeenAt: row.first_seen_at.toISOString(),
      lastSeenAt: row.last_seen_at.toISOString(),
      evidenceId: row.evidence_id,
      content: row.content,
    };
  }

  async recordMention(
    input: SocialListeningMentionState,
  ): Promise<"created" | "updated" | "unchanged" | "stale"> {
    return this.sql.begin((rawTransaction) =>
      recordSocialListeningMentionInTransaction(
        rawTransaction as unknown as Sql,
        input,
      ),
    );
  }

  async listMentions(
    applicationId: string,
    options: { limit?: number; includeDeleted?: boolean } = {},
  ): Promise<readonly SocialListeningMentionRow[]> {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    const includeDeleted = options.includeDeleted ?? false;
    const rows = await this.sql<
      Array<{
        external_key_sha256: string;
        lifecycle: "active" | "deleted";
        source_updated_at: Date;
        first_seen_at: Date;
        last_seen_at: Date;
        evidence_id: string;
        content: Evidence["content"];
      }>
    >`
      SELECT item.external_key_sha256, item.lifecycle, item.source_updated_at,
             item.first_seen_at, item.last_seen_at,
             item.current_evidence_id AS evidence_id, evidence.content
        FROM social_listening_mentions item
        JOIN evidence_records evidence
          ON evidence.application_id = item.application_id
         AND evidence.id = item.current_evidence_id
       WHERE item.application_id = ${applicationId}
         AND (${includeDeleted} OR item.lifecycle = 'active')
       ORDER BY item.source_updated_at DESC, item.external_key_sha256 ASC
       LIMIT ${limit}
    `;
    return rows.map((row) => ({
      externalKeySha256: row.external_key_sha256,
      lifecycle: row.lifecycle,
      sourceUpdatedAt: row.source_updated_at.toISOString(),
      firstSeenAt: row.first_seen_at.toISOString(),
      lastSeenAt: row.last_seen_at.toISOString(),
      evidenceId: row.evidence_id,
      content: row.content,
    }));
  }

  async listOperatorMentions(
    rawApplicationId: string,
    options: { limit?: number } = {},
  ): Promise<readonly SocialListeningOperatorMention[]> {
    const applicationId = ApplicationIdSchema.parse(
      rawApplicationId.trim(),
    ).toLowerCase();
    const limit = options.limit ?? 50;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200)
      throw new RangeError(
        "Operator mention limit must be an integer from 1 to 200",
      );

    const rows = await this.sql<
      Array<{
        application_id: string;
        external_key_sha256: string;
        lifecycle: "active" | "deleted";
        source_updated_at: Date;
        first_seen_at: Date;
        last_seen_at: Date;
        evidence_id: string;
        content: unknown;
        content_sha256: string;
      }>
    >`
      SELECT item.application_id::text, item.external_key_sha256,
             item.lifecycle, item.source_updated_at,
             item.first_seen_at, item.last_seen_at,
             evidence.id::text AS evidence_id, evidence.content,
             evidence.content_sha256
        FROM social_listening_mentions item
        JOIN applications app
          ON app.id = item.application_id
         AND app.company_id = item.company_id
        JOIN evidence_records evidence
          ON evidence.application_id = item.application_id
         AND evidence.company_id = item.company_id
         AND evidence.id = item.current_evidence_id
       WHERE item.application_id = ${applicationId}
         AND item.provider = ${mastodonProvider}
         AND item.lifecycle = 'active'
         AND evidence.source = ${SOCIAL_LISTENING_MASTODON_MENTION_SOURCE}
         AND evidence.sensitivity IN ('public', 'internal')
         AND (evidence.expires_at IS NULL OR evidence.expires_at > statement_timestamp())
         AND evidence.content ->> 'lifecycle' = 'active'
         AND evidence.content ->> 'provider' = ${mastodonProvider}
         AND evidence.content ->> 'visibility' = 'public'
       ORDER BY item.source_updated_at DESC, item.external_key_sha256 ASC
       LIMIT ${limit}
    `;

    return rows.map((row) => {
      const parsed = MastodonMentionEvidenceContentSchema.safeParse(
        row.content,
      );
      if (!parsed.success)
        throw new SocialListeningProjectionError(
          `Persisted Mastodon mention content is invalid for application ${row.application_id}, evidence ${row.evidence_id}`,
        );
      const parsedContent = parsed.data;
      // Recheck query-enforced scope/lifecycle/visibility against future predicate changes.
      if (
        row.application_id !== applicationId ||
        row.lifecycle !== parsedContent.lifecycle ||
        parsedContent.visibility !== "public" ||
        parsedContent.externalKeySha256 !== row.external_key_sha256
      ) {
        throw new SocialListeningProjectionError(
          `Persisted Mastodon mention projection is inconsistent for application ${row.application_id}, evidence ${row.evidence_id}`,
        );
      }
      if (canonicalSha256(parsedContent) !== row.content_sha256)
        throw new EvidenceDigestMismatchError(
          `Canonical social listening evidence digest mismatch for application ${row.application_id}, evidence ${row.evidence_id}`,
        );

      return SocialListeningOperatorMentionSchema.parse({
        applicationId,
        evidenceId: row.evidence_id,
        sourceUpdatedAt: row.source_updated_at.toISOString(),
        firstSeenAt: row.first_seen_at.toISOString(),
        lastSeenAt: row.last_seen_at.toISOString(),
        lifecycle: "active",
        content:
          SocialListeningOperatorMentionContentSchema.strip().parse(
            parsedContent,
          ),
      });
    });
  }
}
