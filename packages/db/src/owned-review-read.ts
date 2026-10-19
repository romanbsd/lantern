import {
  ApplicationConfigurationSchema,
  ApplicationIdSchema,
  customerVoiceCollectionCapability,
  customerVoiceCollectorId,
  customerVoiceItemStream,
  customerVoiceEvidenceSource,
  googlePlayConsoleProvider,
  googlePlayPublisherScope,
  ownedReviewSampleLimit,
  ownedReviewWindowMilliseconds,
} from "@lantern/contracts";
import {
  summarizeOwnedReviewCoverage,
  type OwnedReviewSample,
} from "@lantern/core";
import type { Sql } from "postgres";
import { customerVoiceCheckpointStream } from "./customer-voice-checkpoint.js";

type SourceRow = {
  connection_id: string;
  name: string;
  usable: boolean;
  cursor_status: string | null;
  checkpoint: unknown;
  last_attempt_at: Date | null;
  last_success_at: Date | null;
  fresh_until: Date | null;
};

/**
 * Projects current coverage without returning or logging review text; bounded
 * text is inspected in-process only to derive lexical mention counts.
 */
export async function readOwnedReviewCoverage(
  sql: Sql,
  rawApplicationId: string,
  now: Date,
) {
  const applicationId = ApplicationIdSchema.parse(
    rawApplicationId.trim(),
  ).toLowerCase();
  return sql.begin(
    "isolation level repeatable read read only",
    async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      const [app] = await tx<{ company_id: string; configuration: unknown }[]>`
      SELECT app.company_id::text, configuration.configuration
      FROM applications app LEFT JOIN application_configurations configuration ON configuration.application_id = app.id
      WHERE app.id = ${applicationId}`;
      const configuration = ApplicationConfigurationSchema.safeParse(
        app?.configuration,
      );
      const externalAppId = configuration.success
        ? configuration.data.stores.googlePlayPackage
        : null;
      if (!app || !externalAppId)
        return summarizeOwnedReviewCoverage({
          applicationId,
          externalAppId: null,
          now,
          source: null,
          reviews: [],
        });
      const identity = `applications/${externalAppId}`;
      const [source] = await tx<SourceRow[]>`
      SELECT connection.id::text AS connection_id, connection.display_name AS name,
        (connection.enabled AND connection.health_status = 'healthy'
          AND NULLIF(connection.secret_ref, '') IS NOT NULL
          AND connection.capabilities @> ${tx.json([customerVoiceCollectionCapability])}
          AND connection.granted_scopes @> ${tx.json([googlePlayPublisherScope])}) AS usable,
        NULL::text AS cursor_status, NULL::jsonb AS checkpoint,
        NULL::timestamptz AS last_attempt_at, NULL::timestamptz AS last_success_at, NULL::timestamptz AS fresh_until
      FROM integration_connections connection
      WHERE connection.application_id = ${applicationId} AND connection.company_id = ${app.company_id}
        AND connection.scope = 'application' AND connection.provider = ${googlePlayConsoleProvider}
        AND connection.account_identity = ${identity}
      LIMIT 1`;
      if (source) {
        const stream = customerVoiceCheckpointStream(
          customerVoiceItemStream("app_review", source.connection_id),
          identity,
        );
        const [checkpoint] = await tx<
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
        WHERE checkpoint.application_id = ${applicationId} AND checkpoint.company_id = ${app.company_id}
          AND checkpoint.provider = ${googlePlayConsoleProvider} AND checkpoint.stream = ${stream}
          AND run.capability = ${customerVoiceCollectionCapability}
          AND run.input ->> 'provider' = ${googlePlayConsoleProvider}
          AND run.input ->> 'connectionId' = ${source.connection_id}
          AND run.input ->> 'expectedAccountIdentity' = ${identity}
        LIMIT 1`;
        if (checkpoint) Object.assign(source, checkpoint);
      }
      const from = new Date(
        now.getTime() - ownedReviewWindowMilliseconds,
      ).toISOString();
      const reviews = !source?.usable
        ? []
        : await tx<
            {
              evidence_id: string;
              rating: unknown;
              locale: unknown;
              text: unknown;
            }[]
          >`
        SELECT evidence.id::text AS evidence_id, evidence.content -> 'rating' AS rating,
          evidence.content -> 'locale' AS locale, evidence.content -> 'text' AS text
        FROM customer_voice_items item
        JOIN evidence_records evidence ON evidence.id = item.current_evidence_id
          AND evidence.application_id = item.application_id AND evidence.company_id = item.company_id
        JOIN agent_runs run ON run.id = evidence.causation_id
          AND run.application_id = item.application_id AND run.company_id = item.company_id
        WHERE item.application_id = ${applicationId} AND item.company_id = ${app.company_id}
          AND item.provider = ${googlePlayConsoleProvider}
          AND item.lifecycle = 'active' AND evidence.content ->> 'lifecycle' = 'active'
          AND evidence.sensitivity IN ('public', 'internal')
          AND (evidence.expires_at IS NULL OR evidence.expires_at > ${now.toISOString()}::timestamptz)
          AND item.source_updated_at >= ${from}::timestamptz AND item.source_updated_at <= ${now.toISOString()}::timestamptz
          AND item.connection_id = ${source.connection_id}
          AND item.stream = ${customerVoiceItemStream("app_review", source.connection_id)}
          AND run.capability = ${customerVoiceCollectionCapability}
          AND run.input ->> 'provider' = ${googlePlayConsoleProvider}
          AND run.input ->> 'connectionId' = item.connection_id::text
          AND run.input ->> 'expectedAccountIdentity' = ${identity}
          AND evidence.source = ${customerVoiceEvidenceSource(googlePlayConsoleProvider, "app_review")}
          AND evidence.created_by_kind = 'service' AND evidence.created_by_id = ${customerVoiceCollectorId}
          AND evidence.content ->> 'kind' = 'customer_voice' AND evidence.content ->> 'schemaVersion' = '1.0.0'
          AND evidence.content ->> 'sourceKind' = 'app_review' AND evidence.content ->> 'provider' = ${googlePlayConsoleProvider}
          AND evidence.content -> 'untrusted' = 'true'::jsonb
          AND evidence.content ->> 'externalKeySha256' = item.external_key_sha256
          AND NOT EXISTS (SELECT 1 FROM customer_voice_privacy_requests privacy
            WHERE privacy.application_id = item.application_id AND privacy.provider = item.provider
              AND privacy.external_key_sha256 = item.external_key_sha256)
        ORDER BY item.source_updated_at DESC, evidence.id DESC LIMIT ${ownedReviewSampleLimit + 1}`;
      return summarizeOwnedReviewCoverage({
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
              lastAttemptAt: source.last_attempt_at?.toISOString() ?? null,
              lastSuccessAt: source.last_success_at?.toISOString() ?? null,
              freshUntil: source.fresh_until?.toISOString() ?? null,
            }
          : null,
        reviews: reviews.map((review): OwnedReviewSample => ({
          evidenceId: review.evidence_id,
          rating: review.rating,
          locale: review.locale,
          text: review.text,
        })),
      });
    },
  );
}
