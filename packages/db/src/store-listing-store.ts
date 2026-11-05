import { randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import type { Evidence } from "@lantern/company-model";
import { parseCompanyDefinition } from "@lantern/company-model";
import {
  GooglePlayListingCollectionInputSchema,
  StoreListingProposalInputSchema,
  StoreListingProposalSchema,
  StoreListingSnapshotInputSchema,
  StoreListingSnapshotSchema,
  type StoreListingProposal,
  type StoreListingProposalInput,
  type StoreListingSnapshot,
  type StoreListingSnapshotInput,
  type StorePlatform,
  googlePlayListingCollectionCapability,
  googlePlayMcpProvider,
  googlePlayPublisherScope,
} from "@lantern/contracts";
import {
  diffStoreListingContent,
  storeListingContentSha256,
  storeListingRevisionSha256,
} from "@lantern/core";
import { createLogger, normalizeError } from "@lantern/observability";
import { canonicalSha256 } from "./canonical-json.js";
import { readOwnedReviewCapture } from "./owned-review-read.js";
import { recordOwnedReviewRatingObservation } from "./owned-review-snapshot.js";
import { loadSnapshotRatingObservations } from "./owned-review-snapshot-read.js";
import {
  MODEL_EVIDENCE_BATCH_LIMIT,
  PostgresEvidenceStore,
  recordEvidenceInTransaction,
} from "./evidence-store.js";

const logger = createLogger({ service: "lantern-db" });

export class StoreListingNotFoundError extends Error {
  override readonly name = "StoreListingNotFoundError";
}

export class StoreListingConflictError extends Error {
  override readonly name = "StoreListingConflictError";
}

export type StoreListingFilter = {
  platform?: StorePlatform;
  externalAppId?: string;
};

export interface StoreListingStore {
  requireSnapshot(
    applicationId: string,
    snapshotId: string,
  ): Promise<StoreListingSnapshot>;
  listSnapshots(
    applicationId: string,
    filter?: StoreListingFilter,
  ): Promise<readonly StoreListingSnapshot[]>;
  latestSnapshot(
    applicationId: string,
    platform: StorePlatform,
    externalAppId: string,
  ): Promise<StoreListingSnapshot | null>;
  recordSnapshot(
    applicationId: string,
    input: StoreListingSnapshotInput,
    actorId: string,
  ): Promise<StoreListingSnapshot>;
  recordCollectedSnapshot(
    applicationId: string,
    evidence: Evidence,
    input: StoreListingSnapshotInput,
    actorId: string,
  ): Promise<StoreListingSnapshot>;
  listProposals(
    applicationId: string,
  ): Promise<readonly StoreListingProposal[]>;
  requireProposal(
    applicationId: string,
    proposalId: string,
  ): Promise<StoreListingProposal>;
  createProposal(
    applicationId: string,
    input: StoreListingProposalInput,
    actorId: string,
  ): Promise<StoreListingProposal>;
  requireCurrentProposal(
    applicationId: string,
    proposalId: string,
  ): Promise<StoreListingProposal>;
}

type SnapshotRow = {
  application_id: string;
  id: string;
  platform: StorePlatform;
  external_app_id: string;
  version: number;
  source_revision: string;
  revision_sha256: string;
  content: unknown;
  source_updated_at: Date | string | null;
  collected_at: Date | string;
  created_by: string;
  created_at: Date | string;
  evidence_ids: string[];
  request_sha256?: string;
};

type ProposalRow = {
  application_id: string;
  id: string;
  platform: StorePlatform;
  external_app_id: string;
  base_snapshot_id: string;
  base_revision_sha256: string;
  target_content: unknown;
  target_content_sha256: string;
  diff: unknown;
  request_sha256?: string;
  created_by: string;
  created_at: Date | string;
  evidence_ids: string[];
  opportunity_ids: string[];
  status: "current" | "stale";
};

const snapshotColumns = `
  snapshot.application_id::text, snapshot.id::text, snapshot.platform,
  snapshot.external_app_id, snapshot.version, snapshot.source_revision,
  snapshot.revision_sha256, snapshot.content, snapshot.source_updated_at,
  snapshot.collected_at, snapshot.created_by, snapshot.created_at,
  COALESCE(array_agg(DISTINCT evidence.evidence_id::text ORDER BY evidence.evidence_id::text)
    FILTER (WHERE evidence.evidence_id IS NOT NULL), ARRAY[]::text[]) AS evidence_ids
`;

const proposalColumns = `
  proposal.application_id::text, proposal.id::text, proposal.platform,
  proposal.external_app_id, proposal.base_snapshot_id::text,
  proposal.base_revision_sha256, proposal.target_content,
  proposal.target_content_sha256, proposal.diff, proposal.created_by,
  proposal.created_at,
  COALESCE(array_agg(DISTINCT evidence.evidence_id::text ORDER BY evidence.evidence_id::text)
    FILTER (WHERE evidence.evidence_id IS NOT NULL), ARRAY[]::text[]) AS evidence_ids,
  COALESCE(array_agg(DISTINCT opportunity.opportunity_id::text ORDER BY opportunity.opportunity_id::text)
    FILTER (WHERE opportunity.opportunity_id IS NOT NULL), ARRAY[]::text[]) AS opportunity_ids,
  CASE WHEN proposal.base_revision_sha256 = latest.revision_sha256
    THEN 'current' ELSE 'stale' END AS status
`;

export class PostgresStoreListingStore implements StoreListingStore {
  constructor(private readonly sql: Sql) {}

  requireSnapshot(
    applicationId: string,
    snapshotId: string,
  ): Promise<StoreListingSnapshot> {
    return requireSnapshot(this.sql, applicationId, snapshotId);
  }

  async listSnapshots(
    applicationId: string,
    filter: StoreListingFilter = {},
  ): Promise<readonly StoreListingSnapshot[]> {
    const rows = await this.sql<SnapshotRow[]>`
      SELECT ${this.sql.unsafe(snapshotColumns)}
        FROM store_listing_snapshots snapshot
        LEFT JOIN store_listing_snapshot_evidence evidence
          ON evidence.application_id = snapshot.application_id
         AND evidence.snapshot_id = snapshot.id
       WHERE snapshot.application_id = ${applicationId}
         AND (${filter.platform ?? null}::text IS NULL
           OR snapshot.platform = ${filter.platform ?? null})
         AND (${filter.externalAppId ?? null}::text IS NULL
           OR snapshot.external_app_id = ${filter.externalAppId ?? null})
       GROUP BY snapshot.application_id, snapshot.id
       ORDER BY snapshot.collected_at DESC, snapshot.version DESC, snapshot.id
       LIMIT 500
    `;
    return hydrateSnapshots(this.sql, rows);
  }

  async latestSnapshot(
    applicationId: string,
    platform: StorePlatform,
    externalAppId: string,
  ): Promise<StoreListingSnapshot | null> {
    const rows = await this.sql<SnapshotRow[]>`
      SELECT ${this.sql.unsafe(snapshotColumns)}
        FROM store_listing_snapshots snapshot
        LEFT JOIN store_listing_snapshot_evidence evidence
          ON evidence.application_id = snapshot.application_id
         AND evidence.snapshot_id = snapshot.id
       WHERE snapshot.application_id = ${applicationId}
         AND snapshot.platform = ${platform}
         AND snapshot.external_app_id = ${externalAppId}
       GROUP BY snapshot.application_id, snapshot.id
       ORDER BY snapshot.version DESC
       LIMIT 1
    `;
    return rows[0]
      ? ((await hydrateSnapshots(this.sql, rows))[0] ?? null)
      : null;
  }

  async recordSnapshot(
    applicationId: string,
    input: StoreListingSnapshotInput,
    actorId: string,
  ): Promise<StoreListingSnapshot> {
    return this.recordSnapshotInternal(applicationId, input, actorId);
  }

  async recordCollectedSnapshot(
    applicationId: string,
    evidence: Evidence,
    input: StoreListingSnapshotInput,
    actorId: string,
  ): Promise<StoreListingSnapshot> {
    const parsedEvidence = parseCompanyDefinition<Evidence>(
      "Evidence",
      evidence,
    );
    const parsedInput = normalizeSnapshotInput(input);
    if (
      parsedEvidence.applicationId !== applicationId ||
      parsedInput.evidenceIds.length !== 1 ||
      parsedInput.evidenceIds[0] !== parsedEvidence.id
    ) {
      throw new StoreListingConflictError(
        "Collected store listing evidence must match the application and snapshot",
      );
    }
    const requestSha256 = canonicalSha256(parsedInput);
    try {
      return await this.sql.begin(
        "isolation level repeatable read",
        async (rawTransaction) => {
          const transaction = rawTransaction as unknown as Sql;
          await lockApplication(transaction, applicationId);
          const existing = await findRequest(
            transaction,
            applicationId,
            parsedInput.requestId,
          );
          if (existing) {
            if (existing.request_sha256 !== requestSha256)
              throw new StoreListingConflictError(
                "Store listing snapshot request was reused with different input",
              );
            return requireSnapshot(transaction, applicationId, existing.id);
          }

          const sampledRows = await transaction<Array<{ sampled_at: string }>>`
            SELECT to_char(date_trunc('milliseconds', transaction_timestamp()) AT TIME ZONE 'UTC',
              'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS sampled_at
          `;
          const sampledAtValue = sampledRows[0]?.sampled_at;
          if (!sampledAtValue)
            throw new StoreListingConflictError(
              "Collected snapshot sampling time could not be established",
            );
          const sampledAt = new Date(sampledAtValue);
          const { capture } =
            parsedInput.platform === "google_play"
              ? await readOwnedReviewCapture(
                  transaction,
                  applicationId,
                  sampledAt,
                  { lockForCapture: true },
                )
              : { capture: null };
          let trustedListingCompanyId: string | null = null;
          if (parsedInput.platform === "google_play" && capture) {
            if (capture.externalAppId !== parsedInput.externalAppId)
              throw new StoreListingConflictError(
                "Owned review source package does not match the collected listing",
              );
            trustedListingCompanyId =
              await assertTrustedGooglePlayListingEvidence(
                transaction,
                applicationId,
                parsedEvidence,
                parsedInput,
              );
          }
          const observationCompanyId = trustedListingCompanyId;
          await recordEvidenceInTransaction(transaction, parsedEvidence);
          return this.recordSnapshotInternal(
            applicationId,
            parsedInput,
            actorId,
            transaction,
            capture && observationCompanyId
              ? async (tx, snapshotId, revisionSha256) =>
                  recordOwnedReviewRatingObservation(tx, {
                    applicationId,
                    companyId: observationCompanyId,
                    snapshotId,
                    revisionSha256,
                    sourceRevision: parsedInput.sourceRevision,
                    listingEvidence: parsedEvidence,
                    capture,
                  })
              : undefined,
          );
        },
      );
    } catch (error) {
      if (!isKnownSnapshotAbort(error)) throw error;
      const winner = await findRequest(
        this.sql,
        applicationId,
        parsedInput.requestId,
      );
      if (!winner) throw error;
      if (winner.request_sha256 !== requestSha256)
        throw new StoreListingConflictError(
          "Store listing snapshot request was reused with different input",
        );
      logger.warn(
        {
          eventType: "store_listing.snapshot_abort_recovered",
          applicationId,
          actor: { kind: "service", id: actorId },
          requestId: parsedInput.requestId,
          snapshotId: winner.id,
          err: normalizeError(error),
        },
        "Collected store listing snapshot resolved to the committed request winner after an aborted transaction",
      );
      return requireSnapshot(this.sql, applicationId, winner.id);
    }
  }

  private async recordSnapshotInternal(
    applicationId: string,
    rawInput: StoreListingSnapshotInput,
    actorId: string,
    transaction?: Sql,
    captureObservation?: (
      tx: Sql,
      snapshotId: string,
      revisionSha256: string,
    ) => Promise<string>,
  ): Promise<StoreListingSnapshot> {
    const input = normalizeSnapshotInput(rawInput);
    const revisionSha256 = storeListingRevisionSha256(input);
    const requestSha256 = canonicalSha256(input);
    const execute = async (
      rawTransaction: Sql,
    ): Promise<StoreListingSnapshot> => {
      const tx = rawTransaction;
      await lockApplication(tx, applicationId);
      const requestRows = await tx<
        Array<{ id: string; request_sha256: string }>
      >`
        SELECT id::text, request_sha256
          FROM store_listing_snapshots
         WHERE application_id = ${applicationId} AND request_id = ${input.requestId}
      `;
      if (requestRows[0]) {
        if (requestRows[0].request_sha256 !== requestSha256) {
          throw new StoreListingConflictError(
            "Store listing snapshot request was reused with different input",
          );
        }
        return requireSnapshot(tx, applicationId, requestRows[0].id);
      }
      // A new request is a fresh immutable observation even when provider state
      // is unchanged. Its state digest stays stable, so proposals are not stale.
      await assertReferences(
        tx,
        applicationId,
        input.evidenceIds,
        [],
        [input.content],
      );
      const versions = await tx<Array<{ version: number }>>`
        SELECT COALESCE(max(version), 0)::int + 1 AS version
          FROM store_listing_snapshots
         WHERE application_id = ${applicationId}
           AND platform = ${input.platform}
           AND external_app_id = ${input.externalAppId}
      `;
      const id = randomUUID();
      await tx`
        INSERT INTO store_listing_snapshots (
          application_id, id, platform, external_app_id, version,
          source_revision, revision_sha256, content, source_updated_at,
          collected_at, request_sha256, request_id, created_by
        ) VALUES (
          ${applicationId}, ${id}, ${input.platform}, ${input.externalAppId},
          ${versions[0]?.version ?? 1}, ${input.sourceRevision}, ${revisionSha256},
          ${tx.json(input.content)}, ${input.sourceUpdatedAt}, ${input.collectedAt},
          ${requestSha256}, ${input.requestId}, ${actorId}
        )
      `;
      const additionalEvidenceIds = captureObservation
        ? [await captureObservation(tx, id, revisionSha256)]
        : [];
      await insertEvidenceLinks(
        tx,
        "store_listing_snapshot_evidence",
        "snapshot_id",
        applicationId,
        id,
        [...input.evidenceIds, ...additionalEvidenceIds],
      );
      return requireSnapshot(tx, applicationId, id);
    };
    return transaction
      ? execute(transaction)
      : this.sql.begin((rawTransaction) =>
          execute(rawTransaction as unknown as Sql),
        );
  }

  async listProposals(
    applicationId: string,
  ): Promise<readonly StoreListingProposal[]> {
    return listProposals(this.sql, applicationId);
  }

  async requireProposal(
    applicationId: string,
    proposalId: string,
  ): Promise<StoreListingProposal> {
    return requireProposal(this.sql, applicationId, proposalId);
  }

  async createProposal(
    applicationId: string,
    rawInput: StoreListingProposalInput,
    actorId: string,
  ): Promise<StoreListingProposal> {
    const parsed = StoreListingProposalInputSchema.parse(rawInput);
    const input = {
      ...parsed,
      evidenceIds: [...parsed.evidenceIds].sort(),
      opportunityIds: [...parsed.opportunityIds].sort(),
    };
    const requestSha256 = canonicalSha256(input);
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      await lockApplication(tx, applicationId);
      const existing = await tx<Array<{ id: string; request_sha256: string }>>`
        SELECT id::text, request_sha256 FROM store_listing_proposals
         WHERE application_id = ${applicationId} AND request_id = ${input.requestId}
      `;
      if (existing[0]) {
        if (existing[0].request_sha256 !== requestSha256) {
          throw new StoreListingConflictError(
            "Store listing proposal request was reused with different input",
          );
        }
        return requireProposal(tx, applicationId, existing[0].id);
      }
      const latestRows = await tx<SnapshotRow[]>`
        SELECT ${tx.unsafe(snapshotColumns)}
          FROM store_listing_snapshots snapshot
          LEFT JOIN store_listing_snapshot_evidence evidence
            ON evidence.application_id = snapshot.application_id
           AND evidence.snapshot_id = snapshot.id
         WHERE snapshot.application_id = ${applicationId}
           AND snapshot.platform = ${input.platform}
           AND snapshot.external_app_id = ${input.externalAppId}
         GROUP BY snapshot.application_id, snapshot.id
         ORDER BY snapshot.version DESC
         LIMIT 1
      `;
      const latest = latestRows[0] ? mapSnapshot(latestRows[0]) : null;
      if (!latest) {
        throw new StoreListingNotFoundError(
          "A current store listing snapshot is required",
        );
      }
      if (latest.revisionSha256 !== input.expectedBaseRevisionSha256) {
        throw new StoreListingConflictError(
          "Store listing changed after analysis; refresh before proposing",
        );
      }
      await assertReferences(
        tx,
        applicationId,
        input.evidenceIds,
        input.opportunityIds,
        [latest.content, input.targetContent],
      );
      const diff = diffStoreListingContent(latest.content, input.targetContent);
      if (diff.length === 0) {
        throw new StoreListingConflictError(
          "Store listing proposal must change the current listing",
        );
      }
      await assertCurrentEvidence(tx, applicationId, [
        ...latest.evidenceIds,
        ...input.evidenceIds,
      ]);
      const id = randomUUID();
      const targetContentSha256 = storeListingContentSha256(
        input.targetContent,
      );
      await tx`
        INSERT INTO store_listing_proposals (
          application_id, id, platform, external_app_id, base_snapshot_id,
          base_revision_sha256, target_content, target_content_sha256, diff,
          request_sha256, request_id, created_by
        ) VALUES (
          ${applicationId}, ${id}, ${input.platform}, ${input.externalAppId},
          ${latest.id}, ${latest.revisionSha256}, ${tx.json(input.targetContent)},
          ${targetContentSha256}, ${tx.json(diff)}, ${requestSha256},
          ${input.requestId}, ${actorId}
        )
      `;
      await insertEvidenceLinks(
        tx,
        "store_listing_proposal_evidence",
        "proposal_id",
        applicationId,
        id,
        input.evidenceIds,
      );
      for (const opportunityId of input.opportunityIds) {
        await tx`
          INSERT INTO store_listing_proposal_opportunities (
            application_id, proposal_id, opportunity_id
          ) VALUES (${applicationId}, ${id}, ${opportunityId})
        `;
      }
      return requireProposal(tx, applicationId, id);
    });
  }

  async requireCurrentProposal(
    applicationId: string,
    proposalId: string,
  ): Promise<StoreListingProposal> {
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      await lockApplication(tx, applicationId);
      const proposal = await requireProposal(tx, applicationId, proposalId);
      if (proposal.status !== "current") {
        throw new StoreListingConflictError(
          "Store listing changed after analysis; the proposal is stale",
        );
      }
      const base = await requireSnapshot(
        tx,
        applicationId,
        proposal.baseSnapshotId,
      );
      // Both sides of the exact diff must still resolve, including assets the
      // target removes. Historical reads remain available when readiness fails.
      await assertReferences(
        tx,
        applicationId,
        proposal.evidenceIds,
        proposal.opportunityIds,
        [base.content, proposal.targetContent],
      );
      await assertCurrentEvidence(tx, applicationId, [
        ...base.evidenceIds,
        ...proposal.evidenceIds,
      ]);
      return proposal;
    });
  }
}

/** History is immutable; only fresh proposal use requires model-eligible facts. */
async function assertCurrentEvidence(
  sql: Sql,
  applicationId: string,
  evidenceIds: readonly string[],
): Promise<void> {
  const ids = [...new Set(evidenceIds.map((id) => id.toLowerCase()))];
  const store = new PostgresEvidenceStore(sql);
  for (
    let offset = 0;
    offset < ids.length;
    offset += MODEL_EVIDENCE_BATCH_LIMIT
  ) {
    const batch = ids.slice(offset, offset + MODEL_EVIDENCE_BATCH_LIMIT);
    const current = await store.getManyForModel(applicationId, batch);
    // Keep the refusal generic: do not enumerate private/ineligible references.
    if (current.length !== batch.length)
      throw new StoreListingConflictError(
        "Store listing evidence must remain current and eligible for model use",
      );
  }
}

async function lockApplication(sql: Sql, applicationId: string): Promise<void> {
  const rows = await sql<Array<{ id: string }>>`
    SELECT id::text FROM applications WHERE id = ${applicationId} FOR UPDATE
  `;
  if (!rows[0]) {
    throw new StoreListingNotFoundError("Application was not found");
  }
}

async function assertReferences(
  sql: Sql,
  applicationId: string,
  evidenceIds: readonly string[],
  opportunityIds: readonly string[],
  contents: readonly StoreListingSnapshot["content"][],
): Promise<void> {
  const uniqueEvidence = [...new Set(evidenceIds)];
  const evidence = await sql<Array<{ count: number }>>`
    SELECT count(*)::int AS count FROM evidence_records
     WHERE application_id = ${applicationId} AND id = ANY(${uniqueEvidence}::uuid[])
  `;
  if (evidence[0]?.count !== uniqueEvidence.length) {
    throw new StoreListingConflictError(
      "Store listing evidence must belong to the application",
    );
  }
  const uniqueOpportunities = [...new Set(opportunityIds)];
  if (uniqueOpportunities.length > 0) {
    const opportunities = await sql<Array<{ count: number }>>`
      SELECT count(*)::int AS count FROM opportunities
       WHERE application_id = ${applicationId}
         AND id = ANY(${uniqueOpportunities}::uuid[])
    `;
    if (opportunities[0]?.count !== uniqueOpportunities.length) {
      throw new StoreListingConflictError(
        "Store listing opportunities must belong to the application",
      );
    }
  }
  const screenshots = contents.flatMap((content) => content.screenshots);
  const artifactIds = [...new Set(screenshots.map((item) => item.artifactId))];
  if (artifactIds.length > 0) {
    const artifacts = await sql<Array<{ id: string; content_sha256: string }>>`
      SELECT id::text, content_sha256 FROM raw_artifacts
       WHERE application_id = ${applicationId} AND id = ANY(${artifactIds}::uuid[])
         AND media_type IN ('image/png', 'image/jpeg')
         AND byte_size > 0 AND sensitivity IN ('public', 'internal')
       FOR SHARE
    `;
    const digests = new Map(
      artifacts.map((artifact) => [artifact.id, artifact.content_sha256]),
    );
    if (
      artifacts.length !== artifactIds.length ||
      screenshots.some(
        (screenshot) =>
          digests.get(screenshot.artifactId) !== screenshot.contentSha256,
      )
    ) {
      throw new StoreListingConflictError(
        "Store listing screenshots must match application artifact digests and safe image metadata",
      );
    }
  }
}

async function insertEvidenceLinks(
  sql: Sql,
  table: "store_listing_snapshot_evidence" | "store_listing_proposal_evidence",
  idColumn: "snapshot_id" | "proposal_id",
  applicationId: string,
  aggregateId: string,
  evidenceIds: readonly string[],
): Promise<void> {
  for (const evidenceId of new Set(evidenceIds)) {
    await sql.unsafe(
      `INSERT INTO ${table} (application_id, ${idColumn}, evidence_id) VALUES ($1, $2, $3)`,
      [applicationId, aggregateId, evidenceId],
    );
  }
}

async function requireSnapshot(
  sql: Sql,
  applicationId: string,
  snapshotId: string,
): Promise<StoreListingSnapshot> {
  const rows = await sql<SnapshotRow[]>`
    SELECT ${sql.unsafe(snapshotColumns)}
      FROM store_listing_snapshots snapshot
      LEFT JOIN store_listing_snapshot_evidence evidence
        ON evidence.application_id = snapshot.application_id
       AND evidence.snapshot_id = snapshot.id
     WHERE snapshot.application_id = ${applicationId} AND snapshot.id = ${snapshotId}
     GROUP BY snapshot.application_id, snapshot.id
  `;
  if (!rows[0])
    throw new StoreListingNotFoundError("Store listing snapshot was not found");
  const snapshot = (await hydrateSnapshots(sql, rows))[0];
  if (!snapshot)
    throw new StoreListingNotFoundError("Store listing snapshot was not found");
  return snapshot;
}

async function hydrateSnapshots(
  sql: Sql,
  rows: readonly SnapshotRow[],
): Promise<readonly StoreListingSnapshot[]> {
  if (rows.length === 0) return [];
  const mapped = rows.map(mapSnapshot);
  const observations = await loadSnapshotRatingObservations(sql, mapped);
  return mapped.map((snapshot) =>
    StoreListingSnapshotSchema.parse({
      ...snapshot,
      ownedReviewRatingObservation: observations.get(snapshot.id) ?? null,
    }),
  );
}

function normalizeSnapshotInput(
  rawInput: StoreListingSnapshotInput,
): StoreListingSnapshotInput {
  const parsed = StoreListingSnapshotInputSchema.parse(rawInput);
  return { ...parsed, evidenceIds: [...parsed.evidenceIds].sort() };
}

async function findRequest(
  sql: Sql,
  applicationId: string,
  requestId: string,
): Promise<{ id: string; request_sha256: string } | null> {
  const rows = await sql<Array<{ id: string; request_sha256: string }>>`
    SELECT id::text, request_sha256 FROM store_listing_snapshots
     WHERE application_id = ${applicationId} AND request_id = ${requestId}
  `;
  return rows[0] ?? null;
}

function isKnownSnapshotAbort(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as {
    code?: unknown;
    constraint?: unknown;
    constraint_name?: unknown;
  };
  const constraint = candidate.constraint ?? candidate.constraint_name;
  return (
    candidate.code === "40001" ||
    (candidate.code === "23505" &&
      (constraint === "store_listing_snapshots_request_unique" ||
        constraint === "store_listing_snapshots_version_unique"))
  );
}

async function assertTrustedGooglePlayListingEvidence(
  sql: Sql,
  applicationId: string,
  evidence: Evidence,
  input: StoreListingSnapshotInput,
): Promise<string> {
  const [application] = await sql<Array<{ company_id: string }>>`
    SELECT company_id::text FROM applications WHERE id = ${applicationId}
  `;
  const [run] = evidence.causationId
    ? await sql<
        Array<{
          id: string;
          company_id: string;
          application_id: string;
          capability: string;
          input: unknown;
          trace_id: string;
          correlation_id: string | null;
        }>
      >`
        SELECT id::text, company_id::text, application_id::text, capability,
          input, trace_id::text, correlation_id::text
        FROM agent_runs WHERE id = ${evidence.causationId}
      `
    : [];
  if (!application || !run || evidence.companyId !== application.company_id)
    throw new StoreListingConflictError(
      "Collected listing evidence must have a scoped Google Play collection run",
    );
  const parsedRunInput = GooglePlayListingCollectionInputSchema.safeParse(
    run.input,
  );
  const [listingConnection] = parsedRunInput.success
    ? await sql<
        Array<{
          id: string;
          company_id: string;
          application_id: string;
          provider: string;
          scope: string;
          account_identity: string;
          manifest_revision: string;
          enabled: boolean;
          health_status: string;
          secret_ref: string | null;
          capabilities: unknown;
          granted_scopes: unknown;
        }>
      >`
          SELECT id::text, company_id::text, application_id::text, provider, scope,
            account_identity, manifest_revision, enabled, health_status, secret_ref,
            capabilities, granted_scopes
          FROM integration_connections
          WHERE id = ${parsedRunInput.data.connectionId}
            AND application_id = ${applicationId}
            AND company_id = ${application.company_id}
        `
    : [];
  if (
    typeof evidence.content !== "object" ||
    evidence.content === null ||
    Array.isArray(evidence.content)
  ) {
    throw new StoreListingConflictError(
      "Collected listing evidence content must be an object",
    );
  }
  const content = evidence.content as Record<string, unknown>;
  if (
    typeof content.sourceRevision !== "string" ||
    content.sourceRevision !== input.sourceRevision
  ) {
    throw new StoreListingConflictError(
      "Collected listing evidence source revision does not match the snapshot",
    );
  }
  const contentSha256 = canonicalSha256(input.content);
  const selectedManifestRevision = listingConnection?.manifest_revision ?? null;
  const providerDigest =
    selectedManifestRevision &&
    input.sourceRevision.startsWith(`${selectedManifestRevision}:`)
      ? input.sourceRevision.slice(selectedManifestRevision.length + 1)
      : null;
  const provenanceMatches = evidence.provenance.some(
    (item) =>
      item.kind === "tool" &&
      item.source === googlePlayMcpProvider &&
      item.contentSha256 === providerDigest &&
      item.revision === selectedManifestRevision,
  );
  const listingConnectionMatches = matchesTrustedListingConnection(
    listingConnection,
    input.externalAppId,
  );
  if (
    run.application_id !== applicationId ||
    run.company_id !== application.company_id ||
    run.capability !== googlePlayListingCollectionCapability ||
    run.trace_id !== evidence.traceId ||
    evidence.createdBy.kind !== "service" ||
    evidence.createdBy.id !== "google-play-mcp-collector" ||
    evidence.source !== `${googlePlayMcpProvider}:store-listing` ||
    evidence.causationId !== run.id ||
    evidence.correlationId !== (run.correlation_id ?? run.id) ||
    !parsedRunInput.success ||
    !listingConnectionMatches ||
    parsedRunInput.data.expectedAccountIdentity !==
      `applications/${input.externalAppId}` ||
    input.platform !== "google_play" ||
    input.externalAppId.length === 0 ||
    providerDigest === null ||
    !/^[a-f0-9]{64}$/.test(providerDigest) ||
    !provenanceMatches ||
    evidence.observedAt !== input.collectedAt ||
    content.kind !== "store_listing_snapshot" ||
    content.platform !== "google_play" ||
    content.externalAppId !== input.externalAppId ||
    content.sourceRevision !== input.sourceRevision ||
    content.contentSha256 !== contentSha256 ||
    evidence.contentSha256 !== canonicalSha256(evidence.content)
  ) {
    throw new StoreListingConflictError(
      "Collected listing evidence does not match its trusted Google Play run and snapshot",
    );
  }
  return application.company_id;
}

function matchesTrustedListingConnection(
  connection:
    | {
        provider: string;
        scope: string;
        account_identity: string;
        enabled: boolean;
        health_status: string;
        secret_ref: string | null;
        capabilities: unknown;
        granted_scopes: unknown;
      }
    | undefined,
  externalAppId: string,
): boolean {
  if (!connection) return false;
  if (connection.provider !== googlePlayMcpProvider) return false;
  if (connection.scope !== "application") return false;
  if (connection.account_identity !== `applications/${externalAppId}`)
    return false;
  if (!connection.enabled || connection.health_status !== "healthy")
    return false;
  if (!connection.secret_ref) return false;
  if (
    !Array.isArray(connection.capabilities) ||
    !connection.capabilities.includes(googlePlayListingCollectionCapability)
  )
    return false;
  if (
    !Array.isArray(connection.granted_scopes) ||
    !connection.granted_scopes.includes(googlePlayPublisherScope)
  )
    return false;
  return true;
}

async function listProposals(
  sql: Sql,
  applicationId: string,
  proposalId?: string,
): Promise<readonly StoreListingProposal[]> {
  const rows = await sql<ProposalRow[]>`
    SELECT ${sql.unsafe(proposalColumns)}
      FROM store_listing_proposals proposal
      LEFT JOIN store_listing_proposal_evidence evidence
        ON evidence.application_id = proposal.application_id
       AND evidence.proposal_id = proposal.id
      LEFT JOIN store_listing_proposal_opportunities opportunity
        ON opportunity.application_id = proposal.application_id
       AND opportunity.proposal_id = proposal.id
      JOIN LATERAL (
        SELECT revision_sha256 FROM store_listing_snapshots snapshot
         WHERE snapshot.application_id = proposal.application_id
           AND snapshot.platform = proposal.platform
           AND snapshot.external_app_id = proposal.external_app_id
         ORDER BY snapshot.version DESC LIMIT 1
      ) latest ON true
     WHERE proposal.application_id = ${applicationId}
       AND (${proposalId ?? null}::uuid IS NULL OR proposal.id = ${proposalId ?? null})
     GROUP BY proposal.application_id, proposal.id, latest.revision_sha256
     ORDER BY proposal.created_at DESC, proposal.id DESC
     LIMIT 500
  `;
  return rows.map(mapProposal);
}

async function requireProposal(
  sql: Sql,
  applicationId: string,
  proposalId: string,
): Promise<StoreListingProposal> {
  const proposal = (await listProposals(sql, applicationId, proposalId))[0];
  if (!proposal)
    throw new StoreListingNotFoundError("Store listing proposal was not found");
  return proposal;
}

function mapSnapshot(row: SnapshotRow): StoreListingSnapshot {
  return StoreListingSnapshotSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    platform: row.platform,
    externalAppId: row.external_app_id,
    version: row.version,
    sourceRevision: row.source_revision,
    revisionSha256: row.revision_sha256,
    content: row.content,
    sourceUpdatedAt: isoOrNull(row.source_updated_at),
    collectedAt: iso(row.collected_at),
    evidenceIds: row.evidence_ids,
    createdBy: row.created_by,
    createdAt: iso(row.created_at),
  });
}

function mapProposal(row: ProposalRow): StoreListingProposal {
  return StoreListingProposalSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    platform: row.platform,
    externalAppId: row.external_app_id,
    baseSnapshotId: row.base_snapshot_id,
    baseRevisionSha256: row.base_revision_sha256,
    targetContent: row.target_content,
    targetContentSha256: row.target_content_sha256,
    diff: row.diff,
    evidenceIds: row.evidence_ids,
    opportunityIds: row.opportunity_ids,
    status: row.status,
    createdBy: row.created_by,
    createdAt: iso(row.created_at),
  });
}

function iso(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function isoOrNull(value: Date | string | null): string | null {
  return value === null ? null : iso(value);
}
