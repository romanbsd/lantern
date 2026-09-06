import {
  CreativeVariantOutcomeInputSchema,
  CreativeVariantOutcomeSchema,
  CreativeVariantReviewInputSchema,
  CreativeVariantSchema,
  CreativeVariantUpsertInputSchema,
  type CreativeVariant,
  type CreativeVariantOutcome,
  type CreativeVariantOutcomeInput,
  type CreativeVariantReviewInput,
  type CreativeVariantUpsertInput,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/db";
import type { Sql } from "postgres";

type VariantRow = {
  id: string;
  application_id: string;
  source_asset_id: string;
  source_revision_id: string;
  source_content_sha256: string;
  locale: string;
  mode: CreativeVariant["mode"];
  content: unknown;
  content_sha256: string;
  payload_content_sha256: string;
  terminology: unknown;
  fallback_locale: string | null;
  status: CreativeVariant["status"];
  reviewer_id: string | null;
  reviewed_at: Date | null;
  created_at: Date;
  updated_at: Date;
  evidence_ids: string[] | null;
};

type SourceRow = {
  id: string;
  experiment_id: string;
  status: string;
  channel: string;
  format: string;
  title: string;
  content: string;
  call_to_action: string;
  risk: string;
  content_sha256: string;
  author_id: string;
  created_at: Date;
  updated_at: Date;
};

const variantColumns = `
  variant.id::text, variant.application_id::text,
  variant.source_asset_id::text, variant.source_revision_id::text,
  variant.source_content_sha256, variant.locale, variant.mode,
  variant.content, variant.content_sha256, variant.payload_content_sha256,
  variant.terminology, variant.fallback_locale, variant.status,
  variant.reviewer_id, variant.reviewed_at, variant.created_at, variant.updated_at,
  COALESCE((SELECT array_agg(link.evidence_id::text ORDER BY link.evidence_id)
    FROM localized_creative_variant_evidence link
    WHERE link.application_id = variant.application_id
      AND link.variant_id = variant.id), ARRAY[]::text[]) AS evidence_ids
`;

export class CreativeVariantNotFoundError extends Error {
  override readonly name = "CreativeVariantNotFoundError";
}

export class CreativeVariantConflictError extends Error {
  override readonly name = "CreativeVariantConflictError";
}

export interface CreativeVariantStore {
  list(applicationId: string): Promise<readonly CreativeVariant[]>;
  upsert(
    applicationId: string,
    input: CreativeVariantUpsertInput,
    actorId: string,
  ): Promise<CreativeVariant>;
  review(
    applicationId: string,
    variantId: string,
    input: CreativeVariantReviewInput,
    reviewerId: string,
  ): Promise<CreativeVariant>;
  recordOutcome(
    applicationId: string,
    variantId: string,
    input: CreativeVariantOutcomeInput,
  ): Promise<CreativeVariantOutcome>;
  listOutcomes(
    applicationId: string,
    variantId?: string,
  ): Promise<readonly CreativeVariantOutcome[]>;
}

export class PostgresCreativeVariantStore implements CreativeVariantStore {
  constructor(private readonly sql: Sql) {}

  async list(applicationId: string): Promise<readonly CreativeVariant[]> {
    const rows = await this.sql<VariantRow[]>`
      SELECT ${this.sql.unsafe(variantColumns)}
        FROM localized_creative_variants variant
       WHERE variant.application_id = ${applicationId}
       ORDER BY variant.source_asset_id, variant.locale, variant.id
    `;
    return rows.map(mapVariant);
  }

  async upsert(
    applicationId: string,
    rawInput: CreativeVariantUpsertInput,
    actorId: string,
  ): Promise<CreativeVariant> {
    const input = CreativeVariantUpsertInputSchema.parse(rawInput);
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      const sources = await tx<SourceRow[]>`
        SELECT id::text, experiment_id::text, status, channel, format, title,
               content, call_to_action, risk, content_sha256, author_id,
               created_at, updated_at
          FROM assets
         WHERE application_id = ${applicationId} AND id = ${input.sourceAssetId}
         FOR UPDATE
      `;
      const source = sources[0];
      if (!source)
        throw new CreativeVariantNotFoundError("Source asset was not found");
      if (source.content_sha256 !== input.expectedSourceContentSha256) {
        throw new CreativeVariantConflictError(
          "Source asset changed while creating the variant",
        );
      }
      await assertEvidence(tx, applicationId, input.marketClaimEvidenceIds);
      if (input.fallbackLocale) {
        const fallback = await tx<Array<{ valid: boolean }>>`
          SELECT EXISTS(
            SELECT 1 FROM localized_creative_variants
             WHERE application_id = ${applicationId}
               AND source_asset_id = ${input.sourceAssetId}
               AND locale = ${input.fallbackLocale}
               AND status = 'reviewed'
               AND source_content_sha256 = ${source.content_sha256}
          ) AS valid
        `;
        if (fallback[0]?.valid !== true) {
          throw new CreativeVariantConflictError(
            "Fallback locale must reference a reviewed current variant",
          );
        }
      }
      const existing = await tx<VariantRow[]>`
        SELECT ${tx.unsafe(variantColumns)}
          FROM localized_creative_variants variant
         WHERE variant.application_id = ${applicationId}
           AND (variant.id = ${input.variantId}
             OR (variant.source_asset_id = ${input.sourceAssetId}
               AND variant.locale = ${input.locale}))
         FOR UPDATE OF variant
      `;
      const previous = existing[0];
      if (previous) {
        if (
          previous.id !== input.variantId ||
          previous.source_asset_id !== input.sourceAssetId ||
          previous.locale !== input.locale
        ) {
          throw new CreativeVariantConflictError(
            "A different variant already owns this source asset and locale",
          );
        }
        if (
          !input.expectedVariantContentSha256 ||
          previous.content_sha256 !== input.expectedVariantContentSha256
        ) {
          throw new CreativeVariantConflictError("Variant revision is stale");
        }
      } else if (input.expectedVariantContentSha256) {
        throw new CreativeVariantConflictError(
          "Variant does not exist for an update",
        );
      }

      const sourceSnapshot = {
        id: source.id,
        applicationId,
        experimentId: source.experiment_id,
        status: source.status,
        channel: source.channel,
        format: source.format,
        title: source.title,
        content: source.content,
        callToAction: source.call_to_action,
        risk: source.risk,
        contentSha256: source.content_sha256,
        createdAt: source.created_at.toISOString(),
        updatedAt: source.updated_at.toISOString(),
      };
      const revisions = await tx<Array<{ id: string }>>`
        INSERT INTO asset_revisions (
          application_id, asset_id, revision, content_sha256, snapshot, author_id
        ) VALUES (
          ${applicationId}, ${source.id},
          COALESCE((SELECT max(revision) + 1 FROM asset_revisions
            WHERE application_id = ${applicationId} AND asset_id = ${source.id}), 1),
          ${source.content_sha256}, ${tx.json(sourceSnapshot)}, ${source.author_id}
        )
        ON CONFLICT (application_id, asset_id, content_sha256)
        DO UPDATE SET content_sha256 = EXCLUDED.content_sha256
        RETURNING id::text
      `;
      const sourceRevisionId = revisions[0]?.id;
      if (!sourceRevisionId) throw new Error("Source revision returned no id");
      const contentSha256 = canonicalSha256({
        mode: input.mode,
        content: input.content,
        terminology: input.terminology,
        fallbackLocale: input.fallbackLocale,
        marketClaimEvidenceIds: [...input.marketClaimEvidenceIds].sort(),
      });
      const payloadContentSha256 = canonicalSha256(input.content.payload);
      const rows = await tx<VariantRow[]>`
        INSERT INTO localized_creative_variants AS variant (
          application_id, id, source_asset_id, source_revision_id,
          source_content_sha256, locale, mode, content, content_sha256,
          payload_content_sha256, terminology, fallback_locale, status,
          reviewer_id, reviewed_at
        ) VALUES (
          ${applicationId}, ${input.variantId}, ${input.sourceAssetId},
          ${sourceRevisionId}, ${source.content_sha256}, ${input.locale},
          ${input.mode}, ${tx.json(input.content)}, ${contentSha256},
          ${payloadContentSha256}, ${tx.json(input.terminology)},
          ${input.fallbackLocale}, 'draft', NULL, NULL
        )
        ON CONFLICT (application_id, id) DO UPDATE SET
          source_revision_id = EXCLUDED.source_revision_id,
          source_content_sha256 = EXCLUDED.source_content_sha256,
          mode = EXCLUDED.mode, content = EXCLUDED.content,
          content_sha256 = EXCLUDED.content_sha256,
          payload_content_sha256 = EXCLUDED.payload_content_sha256,
          terminology = EXCLUDED.terminology,
          fallback_locale = EXCLUDED.fallback_locale,
          status = 'draft', reviewer_id = NULL, reviewed_at = NULL,
          updated_at = clock_timestamp()
        RETURNING ${tx.unsafe(variantColumns)}
      `;
      await tx`
        INSERT INTO localized_creative_variant_revisions (
          application_id, variant_id, source_revision_id, source_content_sha256,
          content_sha256, snapshot, created_by
        ) VALUES (
          ${applicationId}, ${input.variantId}, ${sourceRevisionId},
          ${source.content_sha256}, ${contentSha256},
          ${tx.json({ ...input, contentSha256, payloadContentSha256 })}, ${actorId}
        ) ON CONFLICT (application_id, variant_id, content_sha256) DO NOTHING
      `;
      await tx`
        DELETE FROM localized_creative_variant_evidence
         WHERE application_id = ${applicationId} AND variant_id = ${input.variantId}
      `;
      for (const evidenceId of input.marketClaimEvidenceIds) {
        await tx`
          INSERT INTO localized_creative_variant_evidence (
            application_id, variant_id, evidence_id, purpose
          ) VALUES (${applicationId}, ${input.variantId}, ${evidenceId}, 'market_claim')
        `;
      }
      const row = rows[0];
      if (!row) throw new Error("Creative variant returned no record");
      return mapVariant({ ...row, evidence_ids: input.marketClaimEvidenceIds });
    });
  }

  async review(
    applicationId: string,
    variantId: string,
    rawInput: CreativeVariantReviewInput,
    reviewerId: string,
  ): Promise<CreativeVariant> {
    const input = CreativeVariantReviewInputSchema.parse(rawInput);
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      const rows = await tx<
        Array<
          VariantRow & {
            author_id: string;
            variant_author_id: string;
            current_source_sha256: string;
          }
        >
      >`
        SELECT ${tx.unsafe(variantColumns)}, source.author_id,
               source.content_sha256 AS current_source_sha256,
               revision.created_by AS variant_author_id
          FROM localized_creative_variants variant
          JOIN assets source ON source.application_id = variant.application_id
                            AND source.id = variant.source_asset_id
          JOIN localized_creative_variant_revisions revision
            ON revision.application_id = variant.application_id
           AND revision.variant_id = variant.id
           AND revision.content_sha256 = variant.content_sha256
         WHERE variant.application_id = ${applicationId} AND variant.id = ${variantId}
         FOR UPDATE OF variant, source
      `;
      const row = rows[0];
      if (!row)
        throw new CreativeVariantNotFoundError(
          "Creative variant was not found",
        );
      if (
        row.status === "stale" ||
        row.current_source_sha256 !== row.source_content_sha256 ||
        row.source_content_sha256 !== input.expectedSourceContentSha256 ||
        row.content_sha256 !== input.expectedVariantContentSha256
      ) {
        throw new CreativeVariantConflictError(
          "Only the current source and variant revisions can be reviewed",
        );
      }
      if (
        row.author_id === reviewerId ||
        row.variant_author_id === reviewerId
      ) {
        throw new CreativeVariantConflictError(
          "Source and variant authors cannot independently review the localized variant",
        );
      }
      await tx`
        INSERT INTO localized_creative_variant_reviews (
          application_id, variant_id, source_content_sha256, content_sha256,
          reviewer_id, notes
        ) VALUES (
          ${applicationId}, ${variantId}, ${row.source_content_sha256},
          ${row.content_sha256}, ${reviewerId}, ${input.notes}
        )
      `;
      const updated = await tx<VariantRow[]>`
        UPDATE localized_creative_variants variant
           SET status = 'reviewed', reviewer_id = ${reviewerId},
               reviewed_at = clock_timestamp(), updated_at = clock_timestamp()
         WHERE application_id = ${applicationId} AND id = ${variantId}
        RETURNING ${tx.unsafe(variantColumns)}
      `;
      if (!updated[0])
        throw new Error("Creative variant review returned no record");
      return mapVariant(updated[0]);
    });
  }

  async recordOutcome(
    applicationId: string,
    variantId: string,
    rawInput: CreativeVariantOutcomeInput,
  ): Promise<CreativeVariantOutcome> {
    const input = CreativeVariantOutcomeInputSchema.parse(rawInput);
    const rows = await this.sql<Array<Record<string, unknown>>>`
      INSERT INTO localized_creative_variant_outcomes (
        application_id, id, variant_id, publication_id, experiment_id,
        metric, value, confidence, evidence_id, measured_at
      )
      SELECT ${applicationId}, ${input.outcomeId}, ${variantId},
             publication.id, experiment.id, ${input.metric}, ${input.value},
             ${input.confidence}, evidence.id, ${input.measuredAt}
        FROM payload_publication_events publication
        JOIN experiments experiment
          ON experiment.application_id = publication.application_id
         AND experiment.id = ${input.experimentId}
        JOIN evidence_records evidence
          ON evidence.application_id = publication.application_id
         AND evidence.id = ${input.evidenceId}
       WHERE publication.application_id = ${applicationId}
         AND publication.id = ${input.publicationId}
         AND publication.variant_id = ${variantId}
      ON CONFLICT (application_id, id) DO NOTHING
      RETURNING application_id::text, id::text AS outcome_id,
                variant_id::text, publication_id::text, experiment_id::text,
                metric, value, confidence, evidence_id::text, measured_at
    `;
    if (!rows[0]) {
      throw new CreativeVariantConflictError(
        "Outcome references must resolve to this variant and application",
      );
    }
    return mapOutcome(rows[0]);
  }

  async listOutcomes(
    applicationId: string,
    variantId?: string,
  ): Promise<readonly CreativeVariantOutcome[]> {
    const rows = await this.sql<Array<Record<string, unknown>>>`
      SELECT application_id::text, id::text AS outcome_id, variant_id::text,
             publication_id::text, experiment_id::text, metric, value,
             confidence, evidence_id::text, measured_at
        FROM localized_creative_variant_outcomes
       WHERE application_id = ${applicationId}
         AND (${variantId ?? null}::uuid IS NULL OR variant_id = ${variantId ?? null})
       ORDER BY measured_at DESC, id DESC
    `;
    return rows.map(mapOutcome);
  }
}

async function assertEvidence(
  sql: Sql,
  applicationId: string,
  evidenceIds: readonly string[],
): Promise<void> {
  if (evidenceIds.length === 0) return;
  const rows = await sql<Array<{ id: string }>>`
    SELECT id::text FROM evidence_records
     WHERE application_id = ${applicationId}
       AND id = ANY(${sql.array([...new Set(evidenceIds)])}::uuid[])
  `;
  if (rows.length !== new Set(evidenceIds).size) {
    throw new CreativeVariantConflictError(
      "Market-claim evidence must exist in the requested application",
    );
  }
}

function mapVariant(row: VariantRow): CreativeVariant {
  return CreativeVariantSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    sourceAssetId: row.source_asset_id,
    sourceRevisionId: row.source_revision_id,
    sourceContentSha256: row.source_content_sha256,
    locale: row.locale,
    mode: row.mode,
    content: row.content,
    contentSha256: row.content_sha256,
    payloadContentSha256: row.payload_content_sha256,
    terminology: row.terminology,
    fallbackLocale: row.fallback_locale,
    marketClaimEvidenceIds: row.evidence_ids ?? [],
    status: row.status,
    reviewerId: row.reviewer_id,
    reviewedAt: row.reviewed_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  });
}

function mapOutcome(row: Record<string, unknown>): CreativeVariantOutcome {
  return CreativeVariantOutcomeSchema.parse({
    applicationId: row.application_id,
    outcomeId: row.outcome_id,
    variantId: row.variant_id,
    publicationId: row.publication_id,
    experimentId: row.experiment_id,
    metric: row.metric,
    value: row.value,
    confidence: row.confidence,
    evidenceId: row.evidence_id,
    measuredAt: new Date(String(row.measured_at)).toISOString(),
  });
}
