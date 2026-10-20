import {
  ApplicationConfigurationSchema,
  ApplicationIdSchema,
  customerVoiceCollectionCapability,
  customerVoiceItemStream,
  OwnedReviewRatingObservationSourceEvidenceRefSchema,
  googlePlayConsoleProvider,
  googlePlayPublisherScope,
  ownedReviewSampleLimit,
  ownedReviewWindowMilliseconds,
  type OwnedReviewRatingObservationSourceEvidenceRef,
  type OwnedReviewCoverage,
} from "@lantern/contracts";
import {
  summarizeOwnedReviewCoverage,
  type OwnedReviewSample,
} from "@lantern/core";
import type { Sql, TransactionSql } from "postgres";
import { customerVoiceCheckpointStream } from "./customer-voice-checkpoint.js";
import { timestampToIso } from "./owned-review-snapshot-read.js";

type Query = Sql | TransactionSql;

type SourceRow = {
  connection_id: string;
  name: string;
  manifest_revision: string;
  usable: boolean;
  cursor_status: string | null;
  checkpoint: unknown;
  last_attempt_at: Date | string | null;
  last_success_at: Date | string | null;
  fresh_until: Date | string | null;
};

type ReviewRow = {
  evidence_id: string;
  content_sha256: string;
  observed_at: string;
  source_updated_at: string;
  collection_run_id: string;
  rating: unknown;
  locale: unknown;
  text: unknown;
};

export type OwnedReviewCapture = {
  applicationId: string;
  companyId: string;
  externalAppId: string;
  sampledAt: string;
  coverage: OwnedReviewCoverage;
  connectionId: string;
  accountIdentity: string;
  manifestRevision: string;
  sourceEvidenceRefs: readonly OwnedReviewRatingObservationSourceEvidenceRef[];
  overflowEvidenceRef: OwnedReviewRatingObservationSourceEvidenceRef | null;
};

/**
 * Reads the listing's current owned-review coverage and, when the official
 * source is usable, its exact bounded 500+1 evidence sample. The optional lock
 * mode is used only inside collected-snapshot writes and shares the rows with
 * concurrent privacy/configuration changes.
 */
export async function readOwnedReviewCapture(
  sql: Query,
  rawApplicationId: string,
  now: Date,
  options: { lockForCapture?: boolean } = {},
): Promise<{
  coverage: OwnedReviewCoverage;
  capture: OwnedReviewCapture | null;
}> {
  const applicationId = ApplicationIdSchema.parse(
    rawApplicationId.trim(),
  ).toLowerCase();
  const asOf = now.toISOString();
  const from = new Date(
    now.getTime() - ownedReviewWindowMilliseconds,
  ).toISOString();
  const lock = options.lockForCapture ? " FOR SHARE" : "";
  const appRows = await sql<Array<{ company_id: string }>>`
    SELECT company_id::text FROM applications WHERE id = ${applicationId}${sql.unsafe(lock)}
  `;
  const companyId = appRows[0]?.company_id;
  const configRows = companyId
    ? await sql<Array<{ configuration: unknown }>>`
        SELECT configuration FROM application_configurations
         WHERE application_id = ${applicationId}${sql.unsafe(lock)}
      `
    : [];
  const parsedConfiguration = ApplicationConfigurationSchema.safeParse(
    configRows[0]?.configuration,
  );
  const externalAppId = parsedConfiguration.success
    ? parsedConfiguration.data.stores.googlePlayPackage
    : null;
  const identity = externalAppId ? `applications/${externalAppId}` : null;
  if (!companyId || !externalAppId || !identity) {
    return {
      coverage: summarizeOwnedReviewCoverage({
        applicationId,
        externalAppId: null,
        now,
        source: null,
        reviews: [],
      }),
      capture: null,
    };
  }

  const sourceRows = await sql<SourceRow[]>`
    SELECT connection.id::text AS connection_id, connection.display_name AS name,
      connection.manifest_revision,
      (connection.enabled AND connection.health_status = 'healthy'
        AND NULLIF(connection.secret_ref, '') IS NOT NULL
        AND connection.capabilities @> ${sql.json([customerVoiceCollectionCapability])}
        AND connection.granted_scopes @> ${sql.json([googlePlayPublisherScope])}) AS usable,
      NULL::text AS cursor_status, NULL::jsonb AS checkpoint,
      NULL::timestamptz AS last_attempt_at, NULL::timestamptz AS last_success_at,
      NULL::timestamptz AS fresh_until
    FROM integration_connections connection
    WHERE connection.application_id = ${applicationId}
      AND connection.company_id = ${companyId}
      AND connection.scope = 'application'
      AND connection.provider = ${googlePlayConsoleProvider}
      AND connection.account_identity = ${identity}
    LIMIT 1${sql.unsafe(lock ? " FOR SHARE OF connection" : "")}
  `;
  const source = sourceRows[0];
  if (source) {
    const stream = customerVoiceCheckpointStream(
      customerVoiceItemStream("app_review", source.connection_id),
      identity,
    );
    const [checkpoint] = await sql<
      Pick<
        SourceRow,
        | "cursor_status"
        | "checkpoint"
        | "last_attempt_at"
        | "last_success_at"
        | "fresh_until"
      >[]
    >`
      SELECT checkpoint.status AS cursor_status, checkpoint.cursor AS checkpoint,
        checkpoint.last_attempt_at, checkpoint.last_success_at, checkpoint.fresh_until
      FROM collection_cursors checkpoint
      JOIN agent_runs run ON run.id = checkpoint.causation_id
        AND run.application_id = checkpoint.application_id AND run.company_id = checkpoint.company_id
      WHERE checkpoint.application_id = ${applicationId}
        AND checkpoint.company_id = ${companyId}
        AND checkpoint.provider = ${googlePlayConsoleProvider}
        AND checkpoint.stream = ${stream}
        AND run.capability = ${customerVoiceCollectionCapability}
        AND run.input ->> 'provider' = ${googlePlayConsoleProvider}
        AND run.input ->> 'connectionId' = ${source.connection_id}
        AND run.input ->> 'expectedAccountIdentity' = ${identity}
      LIMIT 1
    `;
    if (checkpoint) Object.assign(source, checkpoint);
  }

  const usable = source?.usable === true;
  const reviewRows = usable
    ? await sql<ReviewRow[]>`
        SELECT evidence.id::text AS evidence_id, evidence.content_sha256,
          to_char(evidence.observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS observed_at,
          to_char(item.source_updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS source_updated_at,
          evidence.causation_id::text AS collection_run_id,
          evidence.content -> 'rating' AS rating,
          evidence.content -> 'locale' AS locale,
          evidence.content -> 'text' AS text
        FROM customer_voice_items item
        JOIN evidence_records evidence ON evidence.id = item.current_evidence_id
          AND evidence.application_id = item.application_id AND evidence.company_id = item.company_id
        WHERE item.application_id = ${applicationId}
          AND item.connection_id = ${source.connection_id}
          AND item.provider = ${googlePlayConsoleProvider}
          AND item.lifecycle = 'active'
          AND item.stream = ${customerVoiceItemStream("app_review", source.connection_id)}
          AND owned_review_rating_source_is_eligible(
            ${applicationId}::uuid, evidence.id, ${source.connection_id}::uuid,
            ${identity}, ${from}::timestamptz, ${asOf}::timestamptz, ${asOf}::timestamptz
          )
        ORDER BY item.source_updated_at DESC, evidence.id DESC
        LIMIT ${ownedReviewSampleLimit + 1}
        ${sql.unsafe(lock ? "FOR SHARE OF item, evidence" : "")}
      `
    : [];
  const reviews: OwnedReviewSample[] = reviewRows.map((review) => ({
    evidenceId: review.evidence_id,
    rating: review.rating,
    locale: review.locale,
    text: review.text,
  }));
  const coverage = summarizeOwnedReviewCoverage({
    applicationId,
    externalAppId,
    now,
    source: source
      ? {
          connectionId: source.connection_id,
          name: source.name,
          usable: source.usable,
          cursorStatus: source.cursor_status,
          checkpoint: source.checkpoint,
          lastAttemptAt: isoOrNull(source.last_attempt_at),
          lastSuccessAt: isoOrNull(source.last_success_at),
          freshUntil: isoOrNull(source.fresh_until),
        }
      : null,
    reviews,
  });
  if (!source || !source.usable || coverage.source?.state === "unavailable")
    return { coverage, capture: null };

  const toRef = (review: ReviewRow) =>
    OwnedReviewRatingObservationSourceEvidenceRefSchema.parse({
      evidenceId: review.evidence_id,
      contentSha256: review.content_sha256,
      observedAt: review.observed_at,
      sourceUpdatedAt: review.source_updated_at,
      collectionRunId: review.collection_run_id,
    });
  const overflowReview = reviewRows[ownedReviewSampleLimit];
  const capture: OwnedReviewCapture = {
    applicationId,
    companyId,
    externalAppId,
    sampledAt: asOf,
    coverage,
    connectionId: source.connection_id,
    accountIdentity: identity,
    manifestRevision: source.manifest_revision,
    sourceEvidenceRefs: reviewRows.slice(0, ownedReviewSampleLimit).map(toRef),
    overflowEvidenceRef: overflowReview ? toRef(overflowReview) : null,
  };
  return { coverage, capture };
}

/** The live listing coverage read and snapshot writer share the same SQL gate. */
export async function readOwnedReviewCoverage(
  sql: Sql,
  rawApplicationId: string,
  now: Date,
) {
  return sql.begin(
    "isolation level repeatable read read only",
    async (rawTransaction) => {
      const { coverage } = await readOwnedReviewCapture(
        rawTransaction,
        rawApplicationId,
        now,
      );
      return coverage;
    },
  );
}

function isoOrNull(value: Date | string | null): string | null {
  if (value === null) return null;
  return timestampToIso(value);
}
