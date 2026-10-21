import { createHash, randomUUID } from "node:crypto";
import { parseCompanyDefinition, type Evidence } from "@lantern/company-model";
import {
  CustomerVoiceEvidenceContentSchema,
  ChatwootAccountIdentitySchema,
  SupportProductClusterSchema,
  SupportProductClusterEventSchema,
  SupportProductMaterializationSchema,
  SupportProductSignalEventSchema,
  SupportProductSignalSchema,
  SupportProductSignalProposeInputSchema,
  SupportProductSignalExtractLabelInputSchema,
  SupportProductSignalExtractLabelsInputSchema,
  supportProductSignalExtractLabelsCapability,
  productFeedbackProvider,
  productFeedbackStream,
  type ProductFeedbackCategory,
  type SupportProductCluster,
  type SupportProductClusterDispositionInput,
  type SupportProductClusterEvent,
  type SupportProductClusterProposeInput,
  type SupportProductMaterialization,
  type SupportProductMaterializeInput,
  type SupportProductSignal,
  type SupportProductSignalDispositionInput,
  type SupportProductSignalEvent,
  type SupportProductSignalProposeInput,
  type SupportProductSignalSupersedeInput,
  type SupportProductSignalExtractLabelInput,
} from "@lantern/contracts";
import {
  SupportProductSignalPolicyError,
  acceptSupportSources,
  clusterWindow,
  feedbackCategoryForSignal,
  supportSignalCanonicalSha256,
  supportLabelProposal,
  type HydratedSupportSource,
} from "@lantern/core";
import type { Sql, TransactionSql } from "postgres";
import { canonicalSha256 } from "./canonical-json.js";
import { lockKill } from "./capability-autonomy-store.js";
import { recordCustomerVoiceItemInTransaction } from "./customer-voice-store.js";

export class SupportProductSignalNotFoundError extends Error {
  override readonly name = "SupportProductSignalNotFoundError";
}
export class SupportProductSignalConflictError extends Error {
  override readonly name = "SupportProductSignalConflictError";
}

type SignalRow = {
  id: string;
  application_id: string;
  signal_kind: SupportProductSignal["signalKind"];
  statement: string;
  confidence: number;
  extractor_kind: SupportProductSignal["extractor"]["kind"];
  extractor_id: string;
  extractor_revision: string;
  locale: string | null;
  app_version: string | null;
  occurred_start: Date;
  occurred_end: Date;
  release_id: string | null;
  status: SupportProductSignal["status"];
  version: number;
  canonical_sha256: string;
  supersedes_signal_id: string | null;
  created_at: Date;
  updated_at: Date;
};

export type SupportProductSignalLabelCandidate = {
  sourceEvidenceId: string;
  signalKind: "bug" | "feature_request" | "pain";
};

export type SupportProductSignalAutomationContext = {
  runId: string;
  companyId: string;
};

const supportLabelSourceEligibilitySql = String.raw`
  receipt.provider = 'chatwoot'
  AND receipt.lifecycle = 'recorded'
  AND receipt.normalized_kind = 'conversation_updated'
  AND receipt.content_state = 'not_applicable'
  AND receipt.provider_conversation_id IS NOT NULL
  AND receipt.retention_deadline > clock_timestamp()
  AND receipt.received_at <= clock_timestamp()
  AND (receipt.occurred_at IS NULL OR receipt.occurred_at <= clock_timestamp())
  AND receipt.provider_updated_at IS NOT NULL
  AND receipt.provider_updated_at <= clock_timestamp()
  AND app.status = 'active' AND company.status = 'active'
  AND app.company_id = receipt.company_id
  AND company.id = receipt.company_id
  AND connection.company_id = receipt.company_id
  AND endpoint.enabled AND endpoint.revision = receipt.endpoint_revision
  AND endpoint.connection_id = receipt.connection_id
  AND endpoint.company_id = receipt.company_id
  AND endpoint.external_account_id = receipt.external_account_id
  AND endpoint.external_endpoint_id = receipt.external_endpoint_id
  AND split_part(regexp_replace(connection.account_identity, '/+$', ''), '/', -1) = receipt.external_account_id
  AND connection.enabled AND connection.health_status = 'healthy'
  AND connection.provider = 'chatwoot' AND connection.scope = 'application'
  AND connection.capabilities @> '["support.webhooks.receive"]'::jsonb
  AND connection.granted_scopes @> '["chatwoot.webhooks.read"]'::jsonb
  AND evidence.source = 'customer_voice:chatwoot_webhook'
  AND evidence.sensitivity <> 'restricted'
  AND evidence.expires_at > clock_timestamp()
  AND evidence.observed_at <= clock_timestamp()
  AND evidence.observed_at >= clock_timestamp() - interval '30 days'
  AND evidence.content->>'provider' = 'chatwoot'
  AND evidence.content->>'endpointId' = endpoint.id::text
  AND evidence.content->>'endpointRevision' = receipt.endpoint_revision::text
  AND evidence.content->>'providerConversationId' = receipt.provider_conversation_id
  AND evidence.content->>'providerMessageId' IS NULL
  AND evidence.content->>'eventKind' = 'conversation_updated'
  AND evidence.content->>'direction' = 'unknown'
  AND jsonb_typeof(evidence.content->'isPrivate') = 'boolean'
  AND evidence.content->>'isPrivate' = 'false'
  AND evidence.content->>'contentState' = 'not_applicable'
  AND evidence.content->'text' = 'null'::jsonb
  AND evidence.content->'attachmentCount' = '0'::jsonb
  AND evidence.content->'attachmentTypes' = '[]'::jsonb
  AND evidence.content->'attachmentBytes' = '0'::jsonb
  AND receipt.provider_updated_at >= clock_timestamp() - interval '30 days'
  AND evidence.content->>'providerUpdatedAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$'
  AND evidence.content->>'providerUpdatedAt' >= to_char(clock_timestamp() - interval '30 days', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  AND evidence.content->>'providerUpdatedAt' <= to_char(clock_timestamp(), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  AND NOT EXISTS (
    SELECT 1 FROM support_event_receipts newer
     WHERE newer.application_id = receipt.application_id
       AND newer.connection_id = receipt.connection_id
       AND newer.endpoint_id = receipt.endpoint_id
       AND newer.provider_conversation_id = receipt.provider_conversation_id
       AND newer.id <> receipt.id
       AND newer.lifecycle = 'recorded'
       AND newer.normalized_kind = 'conversation_updated'
       AND newer.retention_deadline > clock_timestamp()
       AND (newer.received_at >= receipt.received_at
         OR (newer.provider_updated_at IS NOT NULL
           AND (receipt.provider_updated_at IS NULL
             OR newer.provider_updated_at >= receipt.provider_updated_at)))
  )`;

const supportLabelPrivacyEligibilitySql = String.raw`
  COALESCE(evidence.content->>'lifecycle', '') NOT IN ('deleted', 'redacted')
  AND NOT EXISTS (
    SELECT 1 FROM customer_voice_privacy_requests privacy
     WHERE privacy.application_id = evidence.application_id
       AND privacy.target_evidence_id = evidence.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM customer_voice_items item
     WHERE item.application_id = evidence.application_id
       AND item.provider = evidence.content->>'provider'
       AND item.external_key_sha256 = evidence.content->>'externalKeySha256'
       AND (item.lifecycle <> 'active' OR item.current_evidence_id <> evidence.id)
  )`;

export class PostgresSupportProductSignalStore {
  constructor(private readonly sql: Sql) {}

  async proposeSignal(
    applicationId: string,
    input: SupportProductSignalProposeInput,
    actorId: string,
  ): Promise<SupportProductSignal> {
    const requestSha256 = canonicalSha256(input);
    return this.sql.begin(async (tx) => {
      const sql = tx as unknown as Sql;
      await lockApplication(sql, applicationId);
      const replay = await replaySignal(
        sql,
        applicationId,
        input.requestId,
        requestSha256,
      );
      if (replay) return replay;
      return insertCanonicalSignalProposal(sql, applicationId, input, actorId);
    });
  }

  async listLabelCandidates(
    applicationId: string,
    endpointId: string,
    limit: number,
    automation?: SupportProductSignalAutomationContext,
  ): Promise<SupportProductSignalLabelCandidate[]> {
    const input = SupportProductSignalExtractLabelsInputSchema.parse({
      endpointId,
      limit,
    });
    return this.sql.begin(async (tx) => {
      const sql = tx as unknown as Sql;
      if (automation) {
        await assertSupportLabelAutomation(sql, applicationId, automation);
      }
      const rows = await sql<SupportProductSignalLabelCandidate[]>`
        WITH eligible AS (
          SELECT receipt.evidence_id::text AS "sourceEvidenceId",
                 mapping.signal_kind AS "signalKind",
                 receipt.provider_conversation_id AS conversation_id,
                 evidence.observed_at,
                 receipt.evidence_id
            FROM support_event_receipts receipt
            JOIN applications app ON app.id = receipt.application_id
            JOIN companies company ON company.id = app.company_id
            JOIN evidence_records evidence
              ON evidence.application_id = receipt.application_id
             AND evidence.id = receipt.evidence_id
            JOIN integration_connection_endpoints endpoint
              ON endpoint.application_id = receipt.application_id
             AND endpoint.id = receipt.endpoint_id
            JOIN integration_connections connection
              ON connection.application_id = endpoint.application_id
             AND connection.id = receipt.connection_id
            CROSS JOIN (VALUES
              ('bug', 'chatwoot:product-bug'),
              ('feature_request', 'chatwoot:product-feature-request'),
              ('pain', 'chatwoot:product-pain')
            ) AS mapping(signal_kind, label)
           WHERE receipt.application_id = ${applicationId}
             AND endpoint.id = ${input.endpointId}
          AND ${sql.unsafe(supportLabelSourceEligibilitySql)}
          AND ${sql.unsafe(supportLabelPrivacyEligibilitySql)}
          AND evidence.content->'labels' @> jsonb_build_array(mapping.label)
             AND NOT EXISTS (
               SELECT 1
                 FROM support_product_signal_evidence represented_link
                 JOIN support_product_signals represented
                   ON represented.application_id = represented_link.application_id
                  AND represented.id = represented_link.signal_id
                 JOIN evidence_records represented_source
                   ON represented_source.application_id = represented_link.application_id
                  AND represented_source.id = represented_link.evidence_id
                WHERE represented.application_id = receipt.application_id
                  AND represented.signal_kind = mapping.signal_kind
                  AND represented_source.content->>'endpointId' = endpoint.id::text
                  AND represented_source.content->>'providerConversationId' = receipt.provider_conversation_id
             )
        ), first_per_case AS (
          SELECT DISTINCT ON (conversation_id, "signalKind") *
            FROM eligible
           ORDER BY conversation_id, "signalKind", observed_at, evidence_id
        )
        SELECT "sourceEvidenceId", "signalKind" FROM first_per_case
         ORDER BY observed_at, evidence_id, "signalKind"
         LIMIT ${input.limit}
      `;
      return rows;
    });
  }

  async extractLabel(
    applicationId: string,
    rawInput: SupportProductSignalExtractLabelInput,
    actorId: string,
    automation?: SupportProductSignalAutomationContext,
  ): Promise<SupportProductSignal> {
    const input = SupportProductSignalExtractLabelInputSchema.parse(rawInput);
    return this.sql.begin(async (tx) => {
      const sql = tx as unknown as Sql;
      if (automation) {
        await assertSupportLabelAutomation(sql, applicationId, automation);
      }
      const company = await sql<Array<{ id: string }>>`
        SELECT company.id::text
          FROM applications app
          JOIN companies company ON company.id = app.company_id
         WHERE app.id = ${applicationId}
         FOR SHARE OF company
      `;
      if (!company[0])
        throw new SupportProductSignalNotFoundError("Application not found");
      await lockApplication(sql, applicationId);
      const receipts = await sql<
        Array<{
          id: string;
          connection_id: string;
          endpoint_id: string;
          conversation_id: string;
          external_account_id: string;
          account_identity: string;
        }>
      >`
        SELECT receipt.id::text, receipt.connection_id::text,
               receipt.endpoint_id::text,
               receipt.provider_conversation_id AS conversation_id,
               receipt.external_account_id, connection.account_identity
          FROM support_event_receipts receipt
          JOIN applications app ON app.id = receipt.application_id
          JOIN companies company ON company.id = app.company_id
          JOIN evidence_records evidence
            ON evidence.application_id = receipt.application_id
           AND evidence.id = receipt.evidence_id
          JOIN integration_connection_endpoints endpoint
            ON endpoint.application_id = receipt.application_id
           AND endpoint.id = receipt.endpoint_id
          JOIN integration_connections connection
            ON connection.application_id = endpoint.application_id
           AND connection.id = receipt.connection_id
         WHERE receipt.application_id = ${applicationId}
           AND receipt.evidence_id = ${input.sourceEvidenceId}::uuid
           AND ${sql.unsafe(supportLabelSourceEligibilitySql)}
           AND company.id = ${company[0].id}::uuid
         FOR UPDATE OF receipt, endpoint, connection, evidence
      `;
      const receipt = receipts[0];
      if (!receipt) {
        throw new SupportProductSignalPolicyError(
          "support_label_source_ineligible",
          "Support source is unavailable or no longer eligible",
        );
      }
      const [source] = await hydrateSupportSources(sql, [
        input.sourceEvidenceId,
      ]);
      if (!source?.expiresAt || Date.parse(source.expiresAt) <= Date.now()) {
        throw new SupportProductSignalPolicyError(
          "support_label_source_ineligible",
          "Support source is unavailable or no longer eligible",
        );
      }
      const mapped = supportLabelProposal(input.signalKind, source.content);
      const accountIdentity = ChatwootAccountIdentitySchema.safeParse(
        receipt.account_identity,
      );
      const parsedAccount = accountIdentity.success
        ? new URL(accountIdentity.data).pathname.split("/").at(-1)
        : null;
      if (parsedAccount !== receipt.external_account_id) {
        throw new SupportProductSignalPolicyError(
          "support_label_source_ineligible",
          "Support connection account no longer matches its endpoint",
        );
      }
      const observedAt = Date.parse(source.observedAt);
      const now = Date.now();
      if (
        !Number.isFinite(observedAt) ||
        observedAt > now ||
        observedAt < now - 30 * 86400_000
      ) {
        throw new SupportProductSignalPolicyError(
          "support_label_source_stale",
          "Support source observation is outside the extraction window",
        );
      }
      const requestId = deterministicSupportLabelRequestId(
        applicationId,
        receipt.connection_id,
        receipt.endpoint_id,
        receipt.conversation_id,
        input.signalKind,
      );
      const proposal = SupportProductSignalProposeInputSchema.parse({
        requestId,
        signalKind: input.signalKind,
        statement: mapped.statement,
        sourceEvidenceIds: [input.sourceEvidenceId.toLowerCase()],
        confidence: 0,
        extractor: {
          kind: "deterministic",
          id: "support-label",
          revision: mapped.revision,
        },
        locale: null,
        appVersion: null,
        occurredAt: { start: source.observedAt, end: source.observedAt },
        releaseId: null,
      });
      const requestSha256 = canonicalSha256(proposal);
      acceptSupportSources({
        applicationId: applicationId.toLowerCase(),
        sourceEvidenceIds: proposal.sourceEvidenceIds,
        occurredAt: proposal.occurredAt,
        sources: [source],
        now: new Date().toISOString(),
      });
      const replay = await replaySignal(
        sql,
        applicationId,
        requestId,
        requestSha256,
      );
      if (replay) return replay;
      return insertCanonicalSignalProposal(
        sql,
        applicationId.toLowerCase(),
        proposal,
        actorId,
      );
    });
  }

  async dispositionSignal(
    applicationId: string,
    signalId: string,
    input: SupportProductSignalDispositionInput,
    actorId: string,
  ): Promise<SupportProductSignal> {
    const requestSha256 = canonicalSha256({ signalId, ...input });
    return this.sql.begin(async (tx) => {
      const sql = tx as unknown as Sql;
      const current = await lockSignal(sql, applicationId, signalId);
      const replay = await replaySignalEvent(
        sql,
        applicationId,
        signalId,
        input.requestId,
        requestSha256,
      );
      if (replay) return replay;
      if (current.version !== input.expectedVersion) {
        throw new SupportProductSignalConflictError(
          "Support signal version is stale",
        );
      }
      if (current.status !== "proposed") {
        throw new SupportProductSignalPolicyError(
          "signal_not_proposed",
          "Only a proposed signal can be validated or rejected",
        );
      }
      if (input.status === "validated") {
        if (
          current.signal_kind === "release_regression" &&
          !current.release_id
        ) {
          throw new SupportProductSignalPolicyError(
            "release_unlinked",
            "A release regression stays proposed until it cites the same application's release",
          );
        }
        const evidenceIds = await signalEvidenceIds(
          sql,
          applicationId,
          signalId,
        );
        acceptSupportSources({
          applicationId,
          sourceEvidenceIds: evidenceIds,
          occurredAt: {
            start: current.occurred_start.toISOString(),
            end: current.occurred_end.toISOString(),
          },
          sources: await hydrateSupportSources(sql, evidenceIds),
          now: new Date().toISOString(),
        });
      }
      await sql`
        UPDATE support_product_signals
           SET status = ${input.status}, version = version + 1, updated_at = now()
         WHERE application_id = ${applicationId} AND id = ${signalId}
      `;
      await insertSignalEvent(sql, {
        applicationId,
        signalId,
        sequence: input.expectedVersion + 1,
        requestId: input.requestId,
        requestSha256,
        kind: input.status,
        status: input.status,
        actorId,
      });
      return requireSignal(sql, applicationId, signalId);
    });
  }

  async supersedeSignal(
    applicationId: string,
    signalId: string,
    input: SupportProductSignalSupersedeInput,
    actorId: string,
  ): Promise<SupportProductSignal> {
    const requestSha256 = canonicalSha256({ signalId, ...input });
    const replacement = { requestId: input.requestId, ...input.replacement };
    return this.sql.begin(async (tx) => {
      const sql = tx as unknown as Sql;
      await lockApplication(sql, applicationId);
      const replay = await replaySignal(
        sql,
        applicationId,
        input.requestId,
        requestSha256,
      );
      if (replay) return replay;
      const current = await lockSignal(sql, applicationId, signalId);
      if (current.version !== input.expectedVersion) {
        throw new SupportProductSignalConflictError(
          "Support signal version is stale",
        );
      }
      if (current.status === "superseded") {
        throw new SupportProductSignalPolicyError(
          "already_superseded",
          "A superseded signal cannot be superseded again",
        );
      }
      const membership = await sql<Array<{ cluster_id: string }>>`
        SELECT cluster_id::text FROM support_product_signal_cluster_members
         WHERE application_id = ${applicationId}
           AND signal_id = ${signalId}
           AND membership_state IN ('proposed', 'validated')
      `;
      if (membership.length > 0) {
        throw new SupportProductSignalPolicyError(
          "active_membership",
          "A signal in an active cluster cannot be superseded",
        );
      }
      await assertRelease(
        sql,
        applicationId,
        replacement.signalKind,
        replacement.releaseId,
      );
      acceptSupportSources({
        applicationId,
        sourceEvidenceIds: replacement.sourceEvidenceIds,
        occurredAt: replacement.occurredAt,
        sources: await hydrateSupportSources(
          sql,
          replacement.sourceEvidenceIds,
        ),
        now: new Date().toISOString(),
      });
      await sql`
        UPDATE support_product_signals
           SET status = 'superseded', version = version + 1, updated_at = now()
         WHERE application_id = ${applicationId} AND id = ${signalId}
      `;
      await insertSignalEvent(sql, {
        applicationId,
        signalId,
        sequence: input.expectedVersion + 1,
        requestId: input.requestId,
        requestSha256,
        kind: "superseded",
        status: "superseded",
        actorId,
      });
      const successorId = randomUUID();
      await insertSignal(sql, {
        applicationId,
        id: successorId,
        input: replacement,
        requestSha256,
        digest: supportSignalCanonicalSha256(replacement),
        supersedesSignalId: signalId,
        actorId,
      });
      return requireSignal(sql, applicationId, successorId);
    });
  }

  async proposeCluster(
    applicationId: string,
    input: SupportProductClusterProposeInput,
    actorId: string,
  ): Promise<SupportProductCluster> {
    const requestSha256 = canonicalSha256(input);
    return this.sql.begin(async (tx) => {
      const sql = tx as unknown as Sql;
      await lockApplication(sql, applicationId);
      const replay = await replayCluster(
        sql,
        applicationId,
        input.requestId,
        requestSha256,
      );
      if (replay) return replay;
      const members = await lockMembers(
        sql,
        applicationId,
        input.memberSignalIds,
      );
      assertClusterMembers(input, members);
      const evidenceIds = [
        ...new Set(members.flatMap((member) => member.evidenceIds)),
      ];
      const sources = await hydrateSupportSources(sql, evidenceIds);
      const start = members
        .map((member) => member.occurred_start.toISOString())
        .sort()[0];
      const end = members
        .map((member) => member.occurred_end.toISOString())
        .sort()
        .at(-1);
      if (!start || !end) {
        throw new SupportProductSignalPolicyError(
          "empty_sources",
          "A cluster needs member occurrence bounds",
        );
      }
      const accepted = acceptSupportSources({
        applicationId,
        sourceEvidenceIds: evidenceIds,
        occurredAt: { start, end },
        sources,
        now: new Date().toISOString(),
      });
      const window = clusterWindow(accepted.map((source) => source.observedAt));
      const releaseId = sharedRelease(input.signalKind, members);
      const locale = sharedDimension(
        input.locale,
        members.map((member) => member.locale),
      );
      const appVersion = sharedDimension(
        input.appVersion,
        members.map((member) => member.app_version),
      );
      const id = randomUUID();
      const digest = canonicalSha256({
        signalKind: input.signalKind,
        title: input.title,
        summary: input.summary,
        memberSignalIds: [...input.memberSignalIds].sort(),
        sourceEvidenceIds: [...evidenceIds].sort(),
        extractor: input.extractor,
        locale,
        appVersion,
        releaseId,
        firstSeenAt: window.firstSeenAt,
        lastSeenAt: window.lastSeenAt,
      });
      await sql`
        INSERT INTO support_product_signal_clusters (
          application_id, id, request_id, request_sha256, signal_kind, title, summary,
          status, first_seen_at, last_seen_at, distinct_source_count, locale, app_version,
          canonical_sha256, extractor_kind, extractor_id, extractor_revision,
          release_id, created_by
        ) VALUES (
          ${applicationId}, ${id}, ${input.requestId}, ${requestSha256}, ${input.signalKind},
          ${input.title}, ${input.summary}, 'proposed', ${window.firstSeenAt}, ${window.lastSeenAt},
          ${evidenceIds.length}, ${locale}, ${appVersion}, ${digest},
          ${input.extractor.kind}, ${input.extractor.id}, ${input.extractor.revision},
          ${releaseId}, ${actorId}
        )
      `;
      for (const member of members) {
        try {
          await sql`
            INSERT INTO support_product_signal_cluster_members (
              application_id, cluster_id, signal_id, membership_state
            ) VALUES (${applicationId}, ${id}, ${member.id}, 'proposed')
          `;
        } catch (error) {
          if (!isUniqueViolation(error)) throw error;
          throw new SupportProductSignalConflictError(
            "Signal already belongs to an active cluster",
          );
        }
      }
      for (const evidenceId of evidenceIds) {
        await sql`
          INSERT INTO support_product_signal_cluster_evidence (
            application_id, cluster_id, evidence_id
          ) VALUES (${applicationId}, ${id}, ${evidenceId})
        `;
      }
      await insertClusterEvent(sql, {
        applicationId,
        clusterId: id,
        sequence: 1,
        requestId: input.requestId,
        requestSha256,
        kind: "proposed",
        status: "proposed",
        actorId,
      });
      return requireCluster(sql, applicationId, id);
    });
  }

  async dispositionCluster(
    applicationId: string,
    clusterId: string,
    input: SupportProductClusterDispositionInput,
    actorId: string,
  ): Promise<SupportProductCluster> {
    const requestSha256 = canonicalSha256({ clusterId, ...input });
    return this.sql.begin(async (tx) => {
      const sql = tx as unknown as Sql;
      const current = await lockCluster(sql, applicationId, clusterId);
      const replay = await replayClusterEvent(
        sql,
        applicationId,
        clusterId,
        input.requestId,
        requestSha256,
      );
      if (replay) return replay;
      if (current.version !== input.expectedVersion) {
        throw new SupportProductSignalConflictError(
          "Support cluster version is stale",
        );
      }
      if (current.status !== "proposed" && input.status === "validated") {
        throw new SupportProductSignalPolicyError(
          "cluster_not_proposed",
          "Only a proposed cluster can be validated",
        );
      }
      if (input.status === "validated") {
        const evidenceIds = await clusterEvidenceIds(
          sql,
          applicationId,
          clusterId,
        );
        const members = await sql<
          Array<{
            occurred_start: Date;
            occurred_end: Date;
            status: string;
            signal_kind: string;
          }>
        >`
          SELECT signal.occurred_start, signal.occurred_end, signal.status, signal.signal_kind
            FROM support_product_signal_cluster_members member
            JOIN support_product_signals signal
              ON signal.application_id = member.application_id
             AND signal.id = member.signal_id
           WHERE member.application_id = ${applicationId}
             AND member.cluster_id = ${clusterId}
             FOR UPDATE OF signal
        `;
        if (
          members.some(
            (member) =>
              member.status !== "validated" ||
              member.signal_kind !== current.signal_kind,
          )
        ) {
          throw new SupportProductSignalPolicyError(
            "member_not_validated",
            "A validated cluster contains only validated signals of the same kind",
          );
        }
        const start = members
          .map((member) => member.occurred_start.toISOString())
          .sort()[0];
        const end = members
          .map((member) => member.occurred_end.toISOString())
          .sort()
          .at(-1);
        if (!start || !end) {
          throw new SupportProductSignalPolicyError(
            "empty_sources",
            "Cluster has no members",
          );
        }
        acceptSupportSources({
          applicationId,
          sourceEvidenceIds: evidenceIds,
          occurredAt: { start, end },
          sources: await hydrateSupportSources(sql, evidenceIds),
          now: new Date().toISOString(),
        });
        if (
          current.signal_kind === "release_regression" &&
          !current.release_id
        ) {
          throw new SupportProductSignalPolicyError(
            "release_unlinked",
            "A release-regression cluster cannot be validated without a release",
          );
        }
      }
      const validatedAt =
        input.status === "validated" ? new Date().toISOString() : null;
      await sql`
        UPDATE support_product_signal_clusters
           SET status = ${input.status}, version = version + 1, updated_at = now(),
               validated_at = COALESCE(${validatedAt}, validated_at)
         WHERE application_id = ${applicationId} AND id = ${clusterId}
      `;
      await sql`
        UPDATE support_product_signal_cluster_members
           SET membership_state = ${input.status}
         WHERE application_id = ${applicationId} AND cluster_id = ${clusterId}
      `;
      await insertClusterEvent(sql, {
        applicationId,
        clusterId,
        sequence: input.expectedVersion + 1,
        requestId: input.requestId,
        requestSha256,
        kind: input.status,
        status: input.status,
        actorId,
      });
      return requireCluster(sql, applicationId, clusterId);
    });
  }

  async materializeCluster(
    applicationId: string,
    clusterId: string,
    input: SupportProductMaterializeInput,
    actorId: string,
  ): Promise<SupportProductMaterialization> {
    const requestSha256 = canonicalSha256({ clusterId, ...input });
    return this.sql.begin(async (tx) => {
      const sql = tx as unknown as Sql;
      const cluster = await lockCluster(sql, applicationId, clusterId);
      const existing = await sql<
        Array<{
          id: string;
          cluster_id: string;
          request_id_matches: boolean;
          request_sha256: string;
          cluster_version: number;
        }>
      >`
        SELECT id::text, cluster_id::text,
               request_id = ${input.requestId} AS request_id_matches,
               request_sha256, cluster_version
          FROM support_product_materializations
         WHERE application_id = ${applicationId}
           AND (request_id = ${input.requestId} OR (cluster_id = ${clusterId} AND cluster_version = ${input.expectedVersion}))
         FOR UPDATE
      `;
      const sameRequestId = existing.find((row) => row.request_id_matches);
      if (
        sameRequestId &&
        (sameRequestId.cluster_id !== clusterId ||
          sameRequestId.request_sha256 !== requestSha256)
      )
        throw new SupportProductSignalConflictError(
          "Support materialization request was reused with different input",
        );
      const sameDigest = existing.find(
        (row) =>
          row.cluster_id === clusterId && row.request_sha256 === requestSha256,
      );
      const sameVersion = existing.find(
        (row) =>
          row.cluster_id === clusterId &&
          row.cluster_version === input.expectedVersion,
      );
      if (sameVersion) {
        return requireMaterialization(sql, applicationId, sameVersion.id);
      }
      if (sameDigest) {
        return requireMaterialization(sql, applicationId, sameDigest.id);
      }
      if (existing.length > 0) {
        throw new SupportProductSignalConflictError(
          "Support materialization request was reused with different input",
        );
      }
      if (cluster.version !== input.expectedVersion) {
        throw new SupportProductSignalConflictError(
          "Support cluster version is stale",
        );
      }
      if (cluster.status !== "validated") {
        throw new SupportProductSignalPolicyError(
          "cluster_not_validated",
          "Only a validated cluster can become product feedback",
        );
      }
      const members = await sql<Array<{ status: string }>>`
        SELECT signal.status
          FROM support_product_signal_cluster_members member
          JOIN support_product_signals signal
            ON signal.application_id = member.application_id
           AND signal.id = member.signal_id
         WHERE member.application_id = ${applicationId}
           AND member.cluster_id = ${clusterId}
      `;
      if (members.some((member) => member.status !== "validated")) {
        throw new SupportProductSignalPolicyError(
          "member_not_validated",
          "A validated cluster contains only validated signals",
        );
      }
      const prior = await sql<Array<{ id: string }>>`
        SELECT id::text FROM support_product_materializations
         WHERE application_id = ${applicationId}
           AND cluster_id = ${clusterId} AND cluster_version = ${cluster.version}
      `;
      if (prior[0])
        return requireMaterialization(sql, applicationId, prior[0].id);
      const evidenceIds = await clusterEvidenceIds(
        sql,
        applicationId,
        clusterId,
      );
      const sources = await hydrateSupportSources(sql, evidenceIds);
      const accepted = acceptSupportSources({
        applicationId,
        sourceEvidenceIds: evidenceIds,
        occurredAt: {
          start: cluster.first_seen_at.toISOString(),
          end: cluster.last_seen_at.toISOString(),
        },
        sources,
        now: new Date().toISOString(),
      });
      const category = feedbackCategoryForSignal({
        signalKind: cluster.signal_kind,
        mapping: input,
      });
      const company = await sql<Array<{ company_id: string }>>`
        SELECT company_id::text FROM applications WHERE id = ${applicationId}
      `;
      const companyId = company[0]?.company_id;
      if (!companyId)
        throw new SupportProductSignalNotFoundError("Application not found");
      const feedbackId = randomUUID();
      const evidenceId = randomUUID();
      const now = new Date().toISOString();
      const externalKeySha256 = createHash("sha256")
        .update(
          `${productFeedbackProvider}:${applicationId}:${clusterId}:${String(cluster.version)}`,
        )
        .digest("hex");
      const content = CustomerVoiceEvidenceContentSchema.parse({
        kind: "customer_voice",
        schemaVersion: "1.0.0",
        sourceKind: "support_summary",
        provider: productFeedbackProvider,
        externalKeySha256,
        lifecycle: "active",
        rating: null,
        locale: cluster.locale,
        text: cluster.summary,
        redactions: {},
        untrusted: true,
      });
      const evidence = parseCompanyDefinition<Evidence>("Evidence", {
        id: evidenceId,
        type: "evidence",
        schemaVersion: "1.0.0",
        companyId,
        applicationId,
        createdAt: now,
        createdBy: { kind: "human", id: actorId },
        traceId: input.requestId,
        causationId: null,
        correlationId: clusterId,
        provenance: accepted.map((source) => ({
          kind: "evidence" as const,
          source: source.id,
          observedAt: source.observedAt,
          contentSha256: source.contentSha256,
          revision: null,
        })),
        source: `customer_voice:${productFeedbackProvider}:support_summary`,
        observedAt: cluster.last_seen_at.toISOString(),
        content,
        contentSha256: canonicalSha256(content),
        confidence: 1,
        sensitivity: "internal",
        artifactId: null,
        expiresAt: null,
      });
      const recorded = await recordCustomerVoiceItemInTransaction(sql, {
        companyId,
        applicationId,
        provider: productFeedbackProvider,
        stream: productFeedbackStream,
        connectionId: null,
        externalKeySha256,
        evidence,
        lifecycle: "active",
        sourceUpdatedAt: cluster.last_seen_at.toISOString(),
        seenAt: now,
      });
      if (recorded !== "created") {
        throw new SupportProductSignalConflictError(
          "Derived product feedback evidence was not newly created",
        );
      }
      await sql`
        INSERT INTO product_feedback_submissions (
          application_id, id, request_id, request_sha256, external_key_sha256,
          category, platform, locale, app_version, status, priority, submitted_by, occurred_at
        ) VALUES (
          ${applicationId}, ${feedbackId}, ${input.requestId}, ${requestSha256},
          ${externalKeySha256}, ${category}, ${input.platform}, ${cluster.locale},
          ${cluster.app_version}, 'new', 'normal', ${actorId}, ${cluster.last_seen_at.toISOString()}
        )
      `;
      await sql`
        INSERT INTO product_feedback_events (
          application_id, feedback_id, sequence, request_id, request_sha256,
          kind, status, priority, actor_id
        ) VALUES (
          ${applicationId}, ${feedbackId}, 1, ${input.requestId}, ${requestSha256},
          'submitted', 'new', 'normal', ${actorId}
        )
      `;
      const materializationId = randomUUID();
      const storedEvidence = await sql<Array<{ id: string }>>`
        SELECT current_evidence_id::text AS id FROM customer_voice_items
         WHERE application_id = ${applicationId}
           AND provider = ${productFeedbackProvider}
           AND stream = ${productFeedbackStream}
           AND external_key_sha256 = ${externalKeySha256}
      `;
      await sql`
        INSERT INTO support_product_materializations (
          application_id, id, cluster_id, cluster_version, cluster_sha256,
          request_id, request_sha256, feedback_id, evidence_id, category
        ) VALUES (
          ${applicationId}, ${materializationId}, ${clusterId}, ${cluster.version},
          ${cluster.canonical_sha256}, ${input.requestId}, ${requestSha256},
          ${feedbackId}, ${storedEvidence[0]?.id ?? evidenceId}, ${category}
        )
      `;
      await sql`
        UPDATE support_product_signal_clusters
           SET version = version + 1, updated_at = now()
         WHERE application_id = ${applicationId} AND id = ${clusterId}
      `;
      await insertClusterEvent(sql, {
        applicationId,
        clusterId,
        sequence: cluster.version + 1,
        requestId: input.requestId,
        requestSha256,
        kind: "materialized",
        status: "validated",
        actorId,
      });
      return requireMaterialization(sql, applicationId, materializationId);
    });
  }

  listSignals(applicationId: string): Promise<readonly SupportProductSignal[]> {
    return this.sql.begin(async (tx) => {
      const sql = tx as unknown as Sql;
      const rows = await sql<SignalRow[]>`
        SELECT ${sql.unsafe(signalColumns)} FROM support_product_signals
         WHERE application_id = ${applicationId}
         ORDER BY created_at DESC, id LIMIT 200
      `;
      return Promise.all(rows.map((row) => mapSignal(sql, row)));
    });
  }

  getSignal(
    applicationId: string,
    signalId: string,
  ): Promise<SupportProductSignal> {
    return this.sql.begin((tx) =>
      requireSignal(tx as unknown as Sql, applicationId, signalId),
    );
  }

  async signalHistory(
    applicationId: string,
    signalId: string,
  ): Promise<readonly SupportProductSignalEvent[]> {
    const rows = await this.sql<Array<Record<string, unknown>>>`
      SELECT signal_id::text, sequence, request_id::text, request_sha256, kind, status, actor_id, created_at
        FROM support_product_signal_events
       WHERE application_id = ${applicationId} AND signal_id = ${signalId}
       ORDER BY sequence
    `;
    if (rows.length === 0)
      throw new SupportProductSignalNotFoundError("Support signal not found");
    return rows.map((row) =>
      SupportProductSignalEventSchema.parse({
        signalId: row.signal_id,
        sequence: row.sequence,
        requestId: row.request_id,
        requestSha256: row.request_sha256,
        kind: row.kind,
        status: row.status,
        actorId: row.actor_id,
        createdAt: new Date(row.created_at as string).toISOString(),
      }),
    );
  }

  listClusters(
    applicationId: string,
  ): Promise<readonly SupportProductCluster[]> {
    return this.sql.begin(async (tx) => {
      const sql = tx as unknown as Sql;
      const rows = await sql<ClusterRow[]>`
        SELECT ${sql.unsafe(clusterColumns)} FROM support_product_signal_clusters
         WHERE application_id = ${applicationId}
         ORDER BY created_at DESC, id LIMIT 200
      `;
      return Promise.all(rows.map((row) => mapCluster(sql, row)));
    });
  }

  getCluster(
    applicationId: string,
    clusterId: string,
  ): Promise<SupportProductCluster> {
    return this.sql.begin((tx) =>
      requireCluster(tx as unknown as Sql, applicationId, clusterId),
    );
  }

  async clusterHistory(
    applicationId: string,
    clusterId: string,
  ): Promise<readonly SupportProductClusterEvent[]> {
    const rows = await this.sql<Array<Record<string, unknown>>>`
      SELECT cluster_id::text, sequence, request_id::text, request_sha256, kind, status, actor_id, created_at
        FROM support_product_signal_cluster_events
       WHERE application_id = ${applicationId} AND cluster_id = ${clusterId}
       ORDER BY sequence
    `;
    if (rows.length === 0)
      throw new SupportProductSignalNotFoundError("Support cluster not found");
    return rows.map((row) =>
      SupportProductClusterEventSchema.parse({
        clusterId: row.cluster_id,
        sequence: row.sequence,
        requestId: row.request_id,
        requestSha256: row.request_sha256,
        kind: row.kind,
        status: row.status,
        actorId: row.actor_id,
        createdAt: new Date(row.created_at as string).toISOString(),
      }),
    );
  }

  async materialization(
    applicationId: string,
    clusterId: string,
  ): Promise<SupportProductMaterialization | null> {
    const rows = await this.sql<Array<{ id: string }>>`
      SELECT id::text FROM support_product_materializations
       WHERE application_id = ${applicationId} AND cluster_id = ${clusterId}
       ORDER BY cluster_version DESC LIMIT 1
    `;
    const row = rows[0];
    if (!row) return null;
    return requireMaterialization(this.sql, applicationId, row.id);
  }
}

const signalColumns = `
  id::text, application_id::text, signal_kind, statement, confidence,
  extractor_kind, extractor_id, extractor_revision, locale, app_version,
  occurred_start, occurred_end, release_id::text, status, version,
  canonical_sha256, supersedes_signal_id::text, created_at, updated_at
`;

const clusterColumns = `
  id::text, application_id::text, signal_kind, title, summary, version, status,
  first_seen_at, last_seen_at, distinct_source_count, locale, app_version,
  canonical_sha256, extractor_kind, extractor_id, extractor_revision,
  release_id::text, created_at, validated_at
`;

type ClusterRow = {
  id: string;
  application_id: string;
  signal_kind: SupportProductCluster["signalKind"];
  title: string;
  summary: string;
  version: number;
  status: SupportProductCluster["status"];
  first_seen_at: Date;
  last_seen_at: Date;
  distinct_source_count: number;
  locale: string | null;
  app_version: string | null;
  canonical_sha256: string;
  extractor_kind: SupportProductCluster["extractor"]["kind"];
  extractor_id: string;
  extractor_revision: string;
  release_id: string | null;
  created_at: Date;
  validated_at: Date | null;
};

type MemberRow = SignalRow & { evidenceIds: string[] };

async function assertSupportLabelAutomation(
  sql: Sql,
  applicationId: string,
  automation: SupportProductSignalAutomationContext,
): Promise<void> {
  const capability = supportProductSignalExtractLabelsCapability;
  await lockKill(sql as unknown as TransactionSql, applicationId, capability);
  const [stop] = await sql<Array<{ stopped: boolean }>>`
    SELECT stopped FROM platform_emergency_stop WHERE singleton FOR SHARE
  `;
  if (!stop || stop.stopped) {
    throw new SupportProductSignalPolicyError(
      "support_label_platform_stopped",
      "Automated support extraction is stopped",
    );
  }
  const [company] = await sql<Array<{ status: string }>>`
    SELECT status FROM companies WHERE id = ${automation.companyId} FOR SHARE
  `;
  const [application] = await sql<
    Array<{ company_id: string; status: string }>
  >`
    SELECT company_id::text, status FROM applications
     WHERE id = ${applicationId} FOR UPDATE
  `;
  if (
    company?.status !== "active" ||
    application?.company_id !== automation.companyId ||
    application.status !== "active"
  ) {
    throw new SupportProductSignalPolicyError(
      "support_label_run_scope_invalid",
      "Automated support extraction scope is no longer active",
    );
  }
  const [run] = await sql<Array<{ id: string }>>`
    SELECT id::text FROM agent_runs
     WHERE id = ${automation.runId}
       AND application_id = ${applicationId}
       AND company_id = ${automation.companyId}
       AND capability = ${capability}
       AND status = 'running'
       AND cancel_requested_at IS NULL
     FOR SHARE
  `;
  if (!run) {
    throw new SupportProductSignalPolicyError(
      "support_label_run_inactive",
      "Automated support extraction run is no longer active",
    );
  }
  const [kill] = await sql<Array<{ killed: boolean }>>`
    SELECT killed FROM capability_autonomy_kill_controls
     WHERE application_id = ${applicationId} AND capability = ${capability}
     FOR SHARE
  `;
  if (kill?.killed) {
    throw new SupportProductSignalPolicyError(
      "support_label_capability_killed",
      "Automated support extraction is disabled",
    );
  }
}

async function lockApplication(sql: Sql, applicationId: string): Promise<void> {
  const rows = await sql<Array<{ id: string }>>`
    SELECT id::text FROM applications WHERE id = ${applicationId} FOR UPDATE
  `;
  if (!rows[0])
    throw new SupportProductSignalNotFoundError("Application not found");
}

async function replaySignalEvent(
  sql: Sql,
  applicationId: string,
  signalId: string,
  requestId: string,
  requestSha256: string,
): Promise<SupportProductSignal | null> {
  const rows = await sql<Array<{ request_sha256: string }>>`
    SELECT request_sha256 FROM support_product_signal_events
     WHERE application_id = ${applicationId}
       AND signal_id = ${signalId}
       AND request_id = ${requestId}
  `;
  const row = rows[0];
  if (!row) return null;
  if (row.request_sha256 !== requestSha256) {
    throw new SupportProductSignalConflictError(
      "Support signal request was reused with different input",
    );
  }
  return requireSignal(sql, applicationId, signalId);
}

async function replayClusterEvent(
  sql: Sql,
  applicationId: string,
  clusterId: string,
  requestId: string,
  requestSha256: string,
): Promise<SupportProductCluster | null> {
  const rows = await sql<Array<{ request_sha256: string }>>`
    SELECT request_sha256 FROM support_product_signal_cluster_events
     WHERE application_id = ${applicationId}
       AND cluster_id = ${clusterId}
       AND request_id = ${requestId}
  `;
  const row = rows[0];
  if (!row) return null;
  if (row.request_sha256 !== requestSha256) {
    throw new SupportProductSignalConflictError(
      "Support cluster request was reused with different input",
    );
  }
  return requireCluster(sql, applicationId, clusterId);
}

async function replaySignal(
  sql: Sql,
  applicationId: string,
  requestId: string,
  requestSha256: string,
): Promise<SupportProductSignal | null> {
  const rows = await sql<Array<{ id: string; request_sha256: string }>>`
    SELECT id::text, request_sha256 FROM support_product_signals
     WHERE application_id = ${applicationId} AND request_id = ${requestId}
  `;
  const row = rows[0];
  if (!row) return null;
  if (row.request_sha256 !== requestSha256) {
    throw new SupportProductSignalConflictError(
      "Support signal request was reused with different input",
    );
  }
  return requireSignal(sql, applicationId, row.id);
}

async function replayCluster(
  sql: Sql,
  applicationId: string,
  requestId: string,
  requestSha256: string,
): Promise<SupportProductCluster | null> {
  const rows = await sql<Array<{ id: string; request_sha256: string }>>`
    SELECT id::text, request_sha256 FROM support_product_signal_clusters
     WHERE application_id = ${applicationId} AND request_id = ${requestId}
  `;
  const row = rows[0];
  if (!row) return null;
  if (row.request_sha256 !== requestSha256) {
    throw new SupportProductSignalConflictError(
      "Support cluster request was reused with different input",
    );
  }
  return requireCluster(sql, applicationId, row.id);
}

async function insertSignal(
  sql: Sql,
  args: {
    applicationId: string;
    id: string;
    input: SupportProductSignalProposeInput;
    requestSha256: string;
    digest: string;
    supersedesSignalId: string | null;
    actorId: string;
  },
): Promise<void> {
  const { applicationId, id, input } = args;
  await sql`
    INSERT INTO support_product_signals (
      application_id, id, request_id, request_sha256, signal_kind, statement, confidence,
      extractor_kind, extractor_id, extractor_revision, locale, app_version,
      occurred_start, occurred_end, release_id, status, canonical_sha256,
      supersedes_signal_id, created_by
    ) VALUES (
      ${applicationId}, ${id}, ${input.requestId}, ${args.requestSha256}, ${input.signalKind},
      ${input.statement}, ${input.confidence}, ${input.extractor.kind}, ${input.extractor.id},
      ${input.extractor.revision}, ${input.locale}, ${input.appVersion},
      ${input.occurredAt.start}, ${input.occurredAt.end}, ${input.releaseId}, 'proposed',
      ${args.digest}, ${args.supersedesSignalId}, ${args.actorId}
    )
  `;
  for (const evidenceId of input.sourceEvidenceIds) {
    await sql`
      INSERT INTO support_product_signal_evidence (application_id, signal_id, evidence_id)
      VALUES (${applicationId}, ${id}, ${evidenceId})
    `;
  }
  await insertSignalEvent(sql, {
    applicationId,
    signalId: id,
    sequence: 1,
    requestId: input.requestId,
    requestSha256: args.requestSha256,
    kind: "proposed",
    status: "proposed",
    actorId: args.actorId,
  });
}

async function insertCanonicalSignalProposal(
  sql: Sql,
  applicationId: string,
  input: SupportProductSignalProposeInput,
  actorId: string,
): Promise<SupportProductSignal> {
  await assertRelease(sql, applicationId, input.signalKind, input.releaseId);
  const sources = await hydrateSupportSources(sql, input.sourceEvidenceIds);
  acceptSupportSources({
    applicationId,
    sourceEvidenceIds: input.sourceEvidenceIds,
    occurredAt: input.occurredAt,
    sources,
    now: new Date().toISOString(),
  });
  const id = randomUUID();
  await insertSignal(sql, {
    applicationId,
    id,
    input,
    requestSha256: canonicalSha256(input),
    digest: supportSignalCanonicalSha256(input),
    supersedesSignalId: null,
    actorId,
  });
  return requireSignal(sql, applicationId, id);
}

function deterministicSupportLabelRequestId(
  applicationId: string,
  connectionId: string,
  endpointId: string,
  conversationId: string,
  signalKind: string,
): string {
  const digest = createHash("sha256")
    .update(
      `support-label-case:${applicationId.toLowerCase()}:${connectionId.toLowerCase()}:${endpointId.toLowerCase()}:${conversationId}:${signalKind}`,
    )
    .digest("hex")
    .slice(0, 32);
  const hex = digest.split("");
  hex[12] = "5";
  hex[16] = ((parseInt(digest.charAt(16), 16) & 0x3) | 0x8).toString(16);
  const value = hex.join("");
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

async function insertSignalEvent(
  sql: Sql,
  event: {
    applicationId: string;
    signalId: string;
    sequence: number;
    requestId: string;
    requestSha256: string;
    kind: string;
    status: string;
    actorId: string;
  },
): Promise<void> {
  await sql`
    INSERT INTO support_product_signal_events (
      application_id, signal_id, sequence, request_id, request_sha256, kind, status, actor_id
    ) VALUES (
      ${event.applicationId}, ${event.signalId}, ${event.sequence}, ${event.requestId},
      ${event.requestSha256}, ${event.kind}, ${event.status}, ${event.actorId}
    )
  `;
}

async function insertClusterEvent(
  sql: Sql,
  event: {
    applicationId: string;
    clusterId: string;
    sequence: number;
    requestId: string;
    requestSha256: string;
    kind: string;
    status: string;
    actorId: string;
  },
): Promise<void> {
  await sql`
    INSERT INTO support_product_signal_cluster_events (
      application_id, cluster_id, sequence, request_id, request_sha256, kind, status, actor_id
    ) VALUES (
      ${event.applicationId}, ${event.clusterId}, ${event.sequence}, ${event.requestId},
      ${event.requestSha256}, ${event.kind}, ${event.status}, ${event.actorId}
    )
  `;
}

async function lockSignal(
  sql: Sql,
  applicationId: string,
  signalId: string,
): Promise<SignalRow> {
  const rows = await sql<SignalRow[]>`
    SELECT ${sql.unsafe(signalColumns)} FROM support_product_signals
     WHERE application_id = ${applicationId} AND id = ${signalId}
     FOR UPDATE
  `;
  const row = rows[0];
  if (!row)
    throw new SupportProductSignalNotFoundError("Support signal not found");
  return row;
}

async function lockCluster(
  sql: Sql,
  applicationId: string,
  clusterId: string,
): Promise<ClusterRow> {
  const rows = await sql<ClusterRow[]>`
    SELECT ${sql.unsafe(clusterColumns)} FROM support_product_signal_clusters
     WHERE application_id = ${applicationId} AND id = ${clusterId}
     FOR UPDATE
  `;
  const row = rows[0];
  if (!row)
    throw new SupportProductSignalNotFoundError("Support cluster not found");
  return row;
}

async function lockMembers(
  sql: Sql,
  applicationId: string,
  signalIds: readonly string[],
): Promise<MemberRow[]> {
  const rows = await sql<SignalRow[]>`
    SELECT ${sql.unsafe(signalColumns)} FROM support_product_signals
     WHERE application_id = ${applicationId} AND id = ANY(${[...signalIds]}::uuid[])
     FOR UPDATE
  `;
  if (rows.length !== signalIds.length) {
    throw new SupportProductSignalNotFoundError(
      "One or more cluster members were not found",
    );
  }
  const members: MemberRow[] = [];
  for (const row of rows) {
    members.push({
      ...row,
      evidenceIds: await signalEvidenceIds(sql, applicationId, row.id),
    });
  }
  return members;
}

function assertClusterMembers(
  input: SupportProductClusterProposeInput,
  members: readonly MemberRow[],
): void {
  for (const member of members) {
    if (member.status !== "validated") {
      throw new SupportProductSignalPolicyError(
        "member_not_validated",
        "Rejected or unvalidated signals cannot enter a cluster",
      );
    }
    if (member.signal_kind !== input.signalKind) {
      throw new SupportProductSignalPolicyError(
        "mixed_signal_kind",
        "Cluster members must share the cluster signal kind",
      );
    }
  }
}

function sharedRelease(
  signalKind: SupportProductClusterProposeInput["signalKind"],
  members: readonly MemberRow[],
): string | null {
  if (signalKind !== "release_regression") return null;
  const ids = [...new Set(members.map((member) => member.release_id))];
  if (ids.length !== 1 || !ids[0]) {
    throw new SupportProductSignalPolicyError(
      "release_unlinked",
      "Release-regression members must share one same-application release",
    );
  }
  return ids[0];
}

function sharedDimension(
  requested: string | null,
  values: readonly (string | null)[],
): string | null {
  const unique = [...new Set(values)];
  const common = unique.length === 1 ? (unique[0] ?? null) : null;
  if (requested && requested !== common) {
    throw new SupportProductSignalPolicyError(
      "dimension_mismatch",
      "Requested locale or version does not match the member signals",
    );
  }
  return common;
}

async function signalEvidenceIds(
  sql: Sql,
  applicationId: string,
  signalId: string,
): Promise<string[]> {
  const rows = await sql<Array<{ evidence_id: string }>>`
    SELECT evidence_id::text FROM support_product_signal_evidence
     WHERE application_id = ${applicationId} AND signal_id = ${signalId}
     ORDER BY evidence_id
  `;
  return rows.map((row) => row.evidence_id);
}

async function clusterEvidenceIds(
  sql: Sql,
  applicationId: string,
  clusterId: string,
): Promise<string[]> {
  const rows = await sql<Array<{ evidence_id: string }>>`
    SELECT evidence_id::text FROM support_product_signal_cluster_evidence
     WHERE application_id = ${applicationId} AND cluster_id = ${clusterId}
     ORDER BY evidence_id
  `;
  return rows.map((row) => row.evidence_id);
}

// Shared by the canonical feedback projection; keep source availability identical
// before and after a validated cluster is materialized.
// Metadata-only reads return content:null; admission keeps the full default.
export async function hydrateSupportSources(
  sql: Sql | TransactionSql,
  evidenceIds: readonly string[],
  options: { metadataOnly?: boolean } = {},
): Promise<HydratedSupportSource[]> {
  if (evidenceIds.length === 0) return [];
  const rows = await sql<
    Array<{
      id: string;
      application_id: string;
      observed_at: Date;
      expires_at: Date | null;
      content_sha256: string;
      content: unknown;
      invalidated: boolean;
    }>
  >`
    SELECT evidence.id::text, evidence.application_id::text, evidence.observed_at,
           evidence.expires_at, evidence.content_sha256,
           CASE WHEN ${options.metadataOnly === true} THEN NULL ELSE evidence.content END AS content,
           (
             COALESCE(evidence.content->>'lifecycle', '') IN ('deleted', 'redacted')
             OR EXISTS (
               SELECT 1 FROM customer_voice_privacy_requests privacy
                WHERE privacy.application_id = evidence.application_id
                  AND privacy.target_evidence_id = evidence.id
             )
             OR EXISTS (
               SELECT 1 FROM customer_voice_items item
                WHERE item.application_id = evidence.application_id
                  AND item.provider = evidence.content->>'provider'
                  AND item.external_key_sha256 = evidence.content->>'externalKeySha256'
                  AND (item.lifecycle <> 'active' OR item.current_evidence_id <> evidence.id)
                  -- A same-key item in another stream must not invalidate an
                  -- evidence record that is still current and active.
                  AND NOT EXISTS (
                    SELECT 1 FROM customer_voice_items current_item
                     WHERE current_item.application_id = evidence.application_id
                       AND current_item.current_evidence_id = evidence.id
                       AND current_item.lifecycle = 'active'
                  )
             )
             OR (
               evidence.content->>'kind' = 'support_investigation'
               AND EXISTS (
                 SELECT 1 FROM support_investigation_message_state state
                  WHERE state.application_id = evidence.application_id
                    AND state.provider_message_id = evidence.content->>'providerMessageId'
                    AND state.evidence_id <> evidence.id
               )
             )
           ) AS invalidated
      FROM evidence_records evidence
     WHERE evidence.id = ANY(${[...evidenceIds]}::uuid[])
  `;
  return rows.map((row) => ({
    id: row.id,
    applicationId: row.application_id,
    observedAt: row.observed_at.toISOString(),
    expiresAt: row.expires_at ? row.expires_at.toISOString() : null,
    contentSha256: row.content_sha256,
    content: row.content,
    invalidated: row.invalidated,
  }));
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "23505"
  );
}

async function assertRelease(
  sql: Sql,
  applicationId: string,
  signalKind: string,
  releaseId: string | null,
): Promise<void> {
  if (!releaseId) return;
  const rows = await sql<Array<{ id: string }>>`
    SELECT id::text FROM release_trains
     WHERE application_id = ${applicationId} AND id = ${releaseId}
  `;
  if (!rows[0] || signalKind !== "release_regression") {
    throw new SupportProductSignalPolicyError(
      "release_unlinked",
      "Release reference must be an exact release in the same application",
    );
  }
}

async function requireSignal(
  sql: Sql,
  applicationId: string,
  signalId: string,
): Promise<SupportProductSignal> {
  const rows = await sql<SignalRow[]>`
    SELECT ${sql.unsafe(signalColumns)} FROM support_product_signals
     WHERE application_id = ${applicationId} AND id = ${signalId}
  `;
  const row = rows[0];
  if (!row)
    throw new SupportProductSignalNotFoundError("Support signal not found");
  return mapSignal(sql, row);
}

async function mapSignal(
  sql: Sql,
  row: SignalRow,
): Promise<SupportProductSignal> {
  const evidenceIds = await signalEvidenceIds(sql, row.application_id, row.id);
  const sources = await hydrateSupportSources(sql, evidenceIds);
  const blocked = supportSourceRecallBlocked(evidenceIds, sources);
  return SupportProductSignalSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    signalKind: row.signal_kind,
    statement: blocked ? null : row.statement,
    sourceEvidenceIds: blocked ? [] : evidenceIds,
    confidence: row.confidence,
    extractor: {
      kind: row.extractor_kind,
      id: row.extractor_id,
      revision: row.extractor_revision,
    },
    locale: row.locale,
    appVersion: row.app_version,
    occurredAt: {
      start: row.occurred_start.toISOString(),
      end: row.occurred_end.toISOString(),
    },
    releaseId: row.release_id,
    releaseLinked: row.release_id !== null,
    status: row.status,
    version: row.version,
    canonicalSha256: row.canonical_sha256,
    supersedesSignalId: row.supersedes_signal_id,
    recallBlocked: blocked,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  });
}

async function requireCluster(
  sql: Sql,
  applicationId: string,
  clusterId: string,
): Promise<SupportProductCluster> {
  const rows = await sql<ClusterRow[]>`
    SELECT ${sql.unsafe(clusterColumns)} FROM support_product_signal_clusters
     WHERE application_id = ${applicationId} AND id = ${clusterId}
  `;
  const row = rows[0];
  if (!row)
    throw new SupportProductSignalNotFoundError("Support cluster not found");
  return mapCluster(sql, row);
}

async function mapCluster(
  sql: Sql,
  row: ClusterRow,
): Promise<SupportProductCluster> {
  const members = await sql<Array<{ signal_id: string }>>`
    SELECT signal_id::text FROM support_product_signal_cluster_members
     WHERE application_id = ${row.application_id} AND cluster_id = ${row.id}
     ORDER BY signal_id
  `;
  const evidenceIds = await clusterEvidenceIds(sql, row.application_id, row.id);
  const sources = await hydrateSupportSources(sql, evidenceIds);
  const blocked = supportSourceRecallBlocked(evidenceIds, sources);
  return SupportProductClusterSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    signalKind: row.signal_kind,
    title: blocked ? null : row.title,
    summary: blocked ? null : row.summary,
    memberSignalIds: members.map((member) => member.signal_id),
    sourceEvidenceIds: blocked ? [] : evidenceIds,
    version: row.version,
    status: row.status,
    firstSeenAt: row.first_seen_at.toISOString(),
    lastSeenAt: row.last_seen_at.toISOString(),
    distinctSourceCount: row.distinct_source_count,
    locale: row.locale,
    appVersion: row.app_version,
    canonicalSha256: row.canonical_sha256,
    extractor: {
      kind: row.extractor_kind,
      id: row.extractor_id,
      revision: row.extractor_revision,
    },
    recallBlocked: blocked,
    createdAt: row.created_at.toISOString(),
    validatedAt: row.validated_at ? row.validated_at.toISOString() : null,
  });
}

export function supportSourceRecallBlocked(
  evidenceIds: readonly string[],
  sources: readonly HydratedSupportSource[],
): boolean {
  const now = new Date().toISOString();
  const byId = new Map(sources.map((source) => [source.id, source]));
  return evidenceIds.some((id) => {
    const source = byId.get(id);
    if (!source || source.invalidated) return true;
    return source.expiresAt !== null && source.expiresAt <= now;
  });
}

async function requireMaterialization(
  sql: Sql,
  applicationId: string,
  materializationId: string,
): Promise<SupportProductMaterialization> {
  const rows = await sql<
    Array<{
      id: string;
      application_id: string;
      cluster_id: string;
      cluster_version: number;
      cluster_sha256: string;
      feedback_id: string;
      evidence_id: string;
      category: ProductFeedbackCategory;
      created_at: Date;
    }>
  >`
    SELECT id::text, application_id::text, cluster_id::text, cluster_version, cluster_sha256,
           feedback_id::text, evidence_id::text, category, created_at
      FROM support_product_materializations
     WHERE application_id = ${applicationId} AND id = ${materializationId}
  `;
  const row = rows[0];
  if (!row)
    throw new SupportProductSignalNotFoundError(
      "Support materialization not found",
    );
  return SupportProductMaterializationSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    clusterId: row.cluster_id,
    clusterVersion: row.cluster_version,
    clusterSha256: row.cluster_sha256,
    feedbackId: row.feedback_id,
    evidenceId: row.evidence_id,
    category: row.category,
    createdAt: row.created_at.toISOString(),
  });
}
