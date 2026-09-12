import { randomUUID } from "node:crypto";
import {
  parseCompanyDefinition,
  type Evidence,
  type Provenance,
} from "@lantern/company-model";
import {
  SupportInvestigationConversationEvidenceContentSchema,
  SupportInvestigationEvidenceContentSchema,
  chatwootConversationReadCapability,
  chatwootConversationsReadScope,
  chatwootProvider,
  supportInvestigationEvidenceSource,
  supportInvestigationReceiptRetentionDays,
  type SupportContentState,
  type SupportInvestigationConversationEvidenceContent,
  type SupportInvestigationConversationView,
  type SupportInvestigationEvidenceContent,
  type SupportInvestigationMessageView,
} from "@lantern/contracts";
import type { Sql } from "postgres";
import { IdempotencyConflictError } from "./budget-store.js";
import { canonicalSha256 } from "./canonical-json.js";
import { insertCompanyEvent } from "./company-event-store.js";
import { recordEvidenceInTransaction } from "./evidence-store.js";

export const SUPPORT_INVESTIGATION_RECEIPT_RETENTION_DAYS =
  supportInvestigationReceiptRetentionDays;

type EndpointRow = {
  id: string;
  company_id: string;
  application_id: string;
  connection_id: string;
  provider: string;
  external_account_id: string;
  external_endpoint_id: string;
  authentication_scheme: string;
  authentication_secret_ref: string;
  revision: number;
  enabled: boolean;
  account_identity: string;
  secret_ref: string | null;
};

export type ResolvedInvestigationEndpoint = {
  id: string;
  companyId: string;
  applicationId: string;
  connectionId: string;
  provider: string;
  externalAccountId: string;
  externalEndpointId: string;
  authenticationScheme: string;
  authenticationSecretRef: string;
  revision: number;
  // Connection-level API credentials for outbound Chatwoot reads. Distinct
  // from authenticationScheme/authenticationSecretRef, which verify inbound
  // webhook signatures and cannot authenticate outbound API calls.
  accountIdentity: string;
  secretRef: string | null;
};

export type ConversationInvestigationInput = {
  endpoint: ResolvedInvestigationEndpoint;
  actorId: string;
  traceId: string;
  requestedAt: string;
  idempotencyKey: string;
  // The raw path parameter, not snapshot.providerConversationId (the hashed
  // provider reference): the idempotency digest must match what
  // findConversationReceipt computes before any upstream call is made, so it
  // is keyed on the same value available pre-fetch.
  externalConversationId: string;
  snapshot: {
    providerConversationId: string;
    status: "open" | "resolved" | "pending" | "snoozed" | null;
    priority: "urgent" | "high" | "medium" | "low" | "none" | null;
    labels: string[];
    createdAt: string | null;
    updatedAt: string | null;
    embeddedMessageCount: number;
    // Digest of the raw upstream HTTP response body, computed by the adapter,
    // so provenance can point at the exact observation rather than a
    // derived/re-serialized value.
    responseSha256: string;
  };
};

export type MessageInvestigationInput = {
  endpoint: ResolvedInvestigationEndpoint;
  actorId: string;
  traceId: string;
  requestedAt: string;
  idempotencyKey: string;
  // Raw path parameters; see the equivalent comment on
  // ConversationInvestigationInput.
  externalConversationId: string;
  externalMessageId: string;
  snapshot: {
    providerConversationId: string;
    providerMessageId: string;
    direction: "incoming" | "outgoing" | "unknown";
    isPrivate: boolean;
    occurredAt: string | null;
    providerUpdatedAt: string | null;
    contentState: SupportContentState;
    text: string | null;
    redactions: Record<string, number>;
    attachmentCount: number;
    attachmentBytes: number;
    // Digest of the raw upstream HTTP response body, computed by the adapter,
    // so provenance can point at the exact observation rather than a
    // derived/re-serialized value.
    responseSha256: string;
  };
};

export class SupportInvestigationEndpointNotFoundError extends Error {
  override readonly name = "SupportInvestigationEndpointNotFoundError";
}
export class SupportInvestigationEndpointStateError extends Error {
  override readonly name = "SupportInvestigationEndpointStateError";
}
export class SupportInvestigationMalformedSnapshotError extends Error {
  override readonly name = "SupportInvestigationMalformedSnapshotError";
}

export interface SupportInvestigationStore {
  resolveEndpoint(
    applicationId: string,
    endpointId: string,
  ): Promise<ResolvedInvestigationEndpoint | null>;
  // Called before contacting the upstream provider, so a retry of a
  // previously-completed request never re-hits Chatwoot or appends a
  // duplicate evidence/receipt row. Returns null when the key has not been
  // used against this endpoint before (the caller should proceed with the
  // read); throws IdempotencyConflictError when the key was already used for
  // a different conversation/message.
  findConversationReceipt(
    endpoint: ResolvedInvestigationEndpoint,
    externalConversationId: string,
    idempotencyKey: string,
  ): Promise<SupportInvestigationConversationView | null>;
  findMessageReceipt(
    endpoint: ResolvedInvestigationEndpoint,
    externalConversationId: string,
    externalMessageId: string,
    idempotencyKey: string,
  ): Promise<SupportInvestigationMessageView | null>;
  recordConversationRead(
    input: ConversationInvestigationInput,
  ): Promise<SupportInvestigationConversationView>;
  recordMessageRead(
    input: MessageInvestigationInput,
  ): Promise<SupportInvestigationMessageView>;
  purgeExpiredReceipts(): Promise<number>;
}

export class PostgresSupportInvestigationStore implements SupportInvestigationStore {
  constructor(private readonly sql: Sql) {}

  async resolveEndpoint(
    applicationId: string,
    endpointId: string,
  ): Promise<ResolvedInvestigationEndpoint | null> {
    const rows = await this.sql<EndpointRow[]>`
      SELECT endpoint.id, endpoint.company_id, endpoint.application_id,
             endpoint.connection_id, endpoint.provider,
             endpoint.external_account_id, endpoint.external_endpoint_id,
             endpoint.authentication_scheme, endpoint.authentication_secret_ref,
             endpoint.revision, connection.account_identity, connection.secret_ref
        FROM integration_connection_endpoints endpoint
        JOIN integration_connections connection
          ON connection.id = endpoint.connection_id
         AND connection.application_id = endpoint.application_id
         AND connection.company_id = endpoint.company_id
       WHERE endpoint.id = ${endpointId}
         AND endpoint.application_id = ${applicationId}
         AND endpoint.enabled
         AND connection.enabled
         -- connection.provider = endpoint.provider alone only proves the two
         -- rows agree with each other, not that either is actually Chatwoot;
         -- this route hard-codes Chatwoot-specific evidence construction, so
         -- require the literal provider rather than trusting incidental
         -- agreement between two arbitrary strings.
         AND endpoint.provider = ${chatwootProvider}
         AND connection.provider = endpoint.provider
         -- The connection's account_identity URL (e.g.
         -- https://host/api/v1/accounts/42) is mutable independently of the
         -- endpoint's external_account_id; require it to still end with
         -- /accounts/<external_account_id> so a rotated connection can never
         -- be read and recorded under a stale, mismatched account label.
         AND right(
           connection.account_identity,
           length(endpoint.external_account_id) + 10
         ) = ('/accounts/' || endpoint.external_account_id)
         AND connection.capabilities @> ${this.sql.json([
           chatwootConversationReadCapability,
         ])}
         AND connection.granted_scopes @> ${this.sql.json([
           chatwootConversationsReadScope,
         ])}
    `;
    const row = rows[0];
    return row ? mapResolvedEndpoint(row) : null;
  }

  async findConversationReceipt(
    endpoint: ResolvedInvestigationEndpoint,
    externalConversationId: string,
    idempotencyKey: string,
  ): Promise<SupportInvestigationConversationView | null> {
    const requestSha256 = conversationRequestSha256(
      endpoint,
      externalConversationId,
    );
    return this.sql.begin(async (rawTransaction) => {
      const transaction = rawTransaction as unknown as Sql;
      await requireAuthorizedEndpoint(transaction, endpoint);
      const rows = await transaction<
        Array<{ evidence_id: string; request_sha256: string; content: unknown }>
      >`
        SELECT receipt.evidence_id, receipt.request_sha256, evidence.content
          FROM support_investigation_receipts receipt
          JOIN evidence_records evidence
            ON evidence.application_id = receipt.application_id
           AND evidence.id = receipt.evidence_id
         WHERE receipt.application_id = ${endpoint.applicationId}
           AND receipt.endpoint_id = ${endpoint.id}
           AND receipt.investigation_kind = 'conversation'
           AND receipt.idempotency_key = ${idempotencyKey}
           AND receipt.expired_at IS NULL
      `;
      const row = rows[0];
      if (!row) return null;
      if (row.request_sha256 !== requestSha256)
        throw new IdempotencyConflictError(
          "The idempotency key was already used for a different support investigation read",
        );
      const content =
        SupportInvestigationConversationEvidenceContentSchema.parse(
          row.content,
        );
      return conversationViewFromContent(content, endpoint.id, row.evidence_id);
    });
  }

  async findMessageReceipt(
    endpoint: ResolvedInvestigationEndpoint,
    externalConversationId: string,
    externalMessageId: string,
    idempotencyKey: string,
  ): Promise<SupportInvestigationMessageView | null> {
    const requestSha256 = messageRequestSha256(
      endpoint,
      externalConversationId,
      externalMessageId,
    );
    return this.sql.begin(async (rawTransaction) => {
      const transaction = rawTransaction as unknown as Sql;
      await requireAuthorizedEndpoint(transaction, endpoint);
      const rows = await transaction<
        Array<{ evidence_id: string; request_sha256: string; content: unknown }>
      >`
        SELECT receipt.evidence_id, receipt.request_sha256, evidence.content
          FROM support_investigation_receipts receipt
          JOIN evidence_records evidence
            ON evidence.application_id = receipt.application_id
           AND evidence.id = receipt.evidence_id
         WHERE receipt.application_id = ${endpoint.applicationId}
           AND receipt.endpoint_id = ${endpoint.id}
           AND receipt.investigation_kind = 'message'
           AND receipt.idempotency_key = ${idempotencyKey}
           AND receipt.expired_at IS NULL
      `;
      const row = rows[0];
      if (!row) return null;
      if (row.request_sha256 !== requestSha256)
        throw new IdempotencyConflictError(
          "The idempotency key was already used for a different support investigation read",
        );
      const content = SupportInvestigationEvidenceContentSchema.parse(
        row.content,
      );
      // Recomputed fresh rather than replayed from the original insert: the
      // cited evidence may since have been superseded by a newer read between
      // the original request and this retry, and a replay should report
      // whether its citation is still authoritative right now, not a stale
      // snapshot of "current" from the first attempt.
      const state = await transaction<Array<{ evidence_id: string }>>`
        SELECT evidence_id
          FROM support_investigation_message_state
         WHERE application_id = ${endpoint.applicationId}
           AND provider = ${endpoint.provider}
           AND external_account_id = ${endpoint.externalAccountId}
           AND provider_message_id = ${content.providerMessageId}
      `;
      const current = state[0]?.evidence_id === row.evidence_id;
      return messageViewFromContent(
        content,
        endpoint.id,
        row.evidence_id,
        current,
      );
    });
  }

  async recordConversationRead(
    input: ConversationInvestigationInput,
  ): Promise<SupportInvestigationConversationView> {
    try {
      return await this.sql.begin((rawTransaction) =>
        recordConversationReadInTransaction(
          rawTransaction as unknown as Sql,
          input,
        ),
      );
    } catch (error) {
      if (!isSupportInvestigationIdempotencyConflict(error)) throw error;
      const replay = await this.findConversationReceipt(
        input.endpoint,
        input.externalConversationId,
        input.idempotencyKey,
      );
      if (!replay) throw error;
      return replay;
    }
  }

  async recordMessageRead(
    input: MessageInvestigationInput,
  ): Promise<SupportInvestigationMessageView> {
    try {
      return await this.sql.begin((rawTransaction) =>
        recordMessageReadInTransaction(rawTransaction as unknown as Sql, input),
      );
    } catch (error) {
      if (!isSupportInvestigationIdempotencyConflict(error)) throw error;
      const replay = await this.findMessageReceipt(
        input.endpoint,
        input.externalConversationId,
        input.externalMessageId,
        input.idempotencyKey,
      );
      if (!replay) throw error;
      return replay;
    }
  }

  async purgeExpiredReceipts(): Promise<number> {
    // Retention requires more than a tombstone flag: the hashed provider
    // references are sha256 of a short numeric id and are brute-forceable,
    // and requested_by/trace_id/evidence_id identify the operator and the
    // evidence read. Redact all of them so only non-sensitive audit fields
    // (kind, timestamps, revision, content_state) survive past expiry.
    const rows = await this.sql<Array<{ count: bigint }>>`
      WITH expired AS (
        UPDATE support_investigation_receipts
           SET expired_at = clock_timestamp(),
               requested_by = NULL,
               trace_id = NULL,
               provider_conversation_id = NULL,
               provider_message_id = NULL,
               evidence_id = NULL,
               reason_code = NULL,
               idempotency_key = NULL,
               request_sha256 = NULL
         WHERE expired_at IS NULL
           AND retention_deadline < clock_timestamp()
        RETURNING 1
      )
      SELECT count(*)::bigint AS count FROM expired
    `;
    // The current-state projection is keyed on the hashed provider ids
    // themselves (they are part of its primary key), so it cannot be
    // redacted to a tombstone the way receipts are; once the evidence it
    // points at has expired, that evidence is already excluded from the
    // current-state lookup (see the expiry filter in
    // recordMessageReadInTransaction), so the row is inert and can be
    // deleted outright rather than left holding a brute-forceable hash
    // indefinitely.
    await this.sql`
      DELETE FROM support_investigation_message_state state
       USING evidence_records evidence
       WHERE evidence.application_id = state.application_id
         AND evidence.id = state.evidence_id
         AND evidence.expires_at IS NOT NULL
         AND evidence.expires_at <= clock_timestamp()
    `;
    return Number(rows[0]?.count ?? 0n);
  }
}

async function requireAuthorizedEndpoint(
  transaction: Sql,
  endpoint: ResolvedInvestigationEndpoint,
): Promise<void> {
  // Authorization is revalidated and locked in the same transaction that
  // commits the receipt/evidence. A route-level resolve may be stale after
  // disable, scope revocation, or endpoint rebinding mid-request.
  const authorized = await transaction<Array<{ id: string }>>`
    SELECT endpoint.id
      FROM integration_connection_endpoints endpoint
      JOIN integration_connections connection
        ON connection.id = endpoint.connection_id
       AND connection.application_id = endpoint.application_id
       AND connection.company_id = endpoint.company_id
     WHERE endpoint.id = ${endpoint.id}
       AND endpoint.company_id = ${endpoint.companyId}
       AND endpoint.application_id = ${endpoint.applicationId}
       AND endpoint.connection_id = ${endpoint.connectionId}
       AND endpoint.provider = ${endpoint.provider}
       AND endpoint.external_account_id = ${endpoint.externalAccountId}
       AND endpoint.external_endpoint_id = ${endpoint.externalEndpointId}
       AND endpoint.authentication_scheme = ${endpoint.authenticationScheme}
       AND endpoint.authentication_secret_ref = ${endpoint.authenticationSecretRef}
       AND endpoint.revision = ${endpoint.revision}
       AND endpoint.enabled
       AND connection.enabled
       AND endpoint.provider = ${chatwootProvider}
       AND connection.provider = endpoint.provider
       AND connection.account_identity = ${endpoint.accountIdentity}
       AND right(
         connection.account_identity,
         length(endpoint.external_account_id) + 10
       ) = ('/accounts/' || endpoint.external_account_id)
       AND connection.secret_ref IS NOT DISTINCT FROM ${endpoint.secretRef}
       AND connection.capabilities @> ${transaction.json([
         chatwootConversationReadCapability,
       ])}
       AND connection.granted_scopes @> ${transaction.json([
         chatwootConversationsReadScope,
       ])}
     FOR UPDATE OF endpoint, connection
  `;
  if (!authorized[0])
    throw new SupportInvestigationEndpointStateError(
      "Support investigation endpoint authorization changed before commit",
    );
}

function retentionDeadline(requestedAt: string): string {
  return new Date(
    new Date(requestedAt).getTime() +
      SUPPORT_INVESTIGATION_RECEIPT_RETENTION_DAYS * 24 * 60 * 60 * 1_000,
  ).toISOString();
}

// Identifies "the same logical read" for idempotency purposes: only the
// path-derived identity, never the upstream response or a per-attempt
// traceId, so a retry of the exact same request always digests identically.
function conversationRequestSha256(
  endpoint: ResolvedInvestigationEndpoint,
  externalConversationId: string,
): string {
  return canonicalSha256({
    applicationId: endpoint.applicationId,
    connectionId: endpoint.connectionId,
    endpointId: endpoint.id,
    externalConversationId,
  });
}

function messageRequestSha256(
  endpoint: ResolvedInvestigationEndpoint,
  externalConversationId: string,
  externalMessageId: string,
): string {
  return canonicalSha256({
    applicationId: endpoint.applicationId,
    connectionId: endpoint.connectionId,
    endpointId: endpoint.id,
    externalConversationId,
    externalMessageId,
  });
}

function isSupportInvestigationIdempotencyConflict(
  error: unknown,
): error is { code: string; constraint_name: string } {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505" &&
    "constraint_name" in error &&
    error.constraint_name ===
      "support_investigation_receipts_idempotency_unique"
  );
}

function conversationViewFromContent(
  content: SupportInvestigationConversationEvidenceContent,
  endpointId: string,
  citedEvidenceId: string,
): SupportInvestigationConversationView {
  return {
    provider: chatwootProvider,
    endpointId:
      endpointId as SupportInvestigationConversationView["endpointId"],
    providerConversationId: content.providerConversationId,
    status: content.status,
    priority: content.priority,
    labels: content.labels,
    createdAt: content.createdAt,
    updatedAt: content.updatedAt,
    embeddedMessageCount: content.embeddedMessageCount,
    citedEvidenceId,
  };
}

function messageViewFromContent(
  content: SupportInvestigationEvidenceContent,
  endpointId: string,
  citedEvidenceId: string,
  current: boolean,
): SupportInvestigationMessageView {
  return {
    provider: chatwootProvider,
    endpointId: endpointId as SupportInvestigationMessageView["endpointId"],
    providerConversationId: content.providerConversationId,
    providerMessageId: content.providerMessageId,
    direction: content.direction,
    isPrivate: content.isPrivate,
    occurredAt: content.occurredAt,
    providerUpdatedAt: content.providerUpdatedAt,
    contentState: content.contentState,
    excerpt: content.text,
    redactions: content.redactions,
    attachmentCount: content.attachmentCount,
    attachmentBytes: content.attachmentBytes,
    citedEvidenceId,
    current,
  };
}

async function recordConversationReadInTransaction(
  transaction: Sql,
  input: ConversationInvestigationInput,
): Promise<SupportInvestigationConversationView> {
  const endpoint = input.endpoint;
  await requireAuthorizedEndpoint(transaction, endpoint);
  const snapshot = input.snapshot;

  // Every authorized conversation read is persisted as its own immutable
  // evidence record (never NULL'd out), so the returned metadata carries a
  // citation resolving to the exact bounded observation, per the
  // provenance/traceability invariants applied to message reads below.
  const content = SupportInvestigationConversationEvidenceContentSchema.parse({
    kind: "support_investigation_conversation",
    schemaVersion: "1.0.0",
    provider: chatwootProvider,
    endpointId: endpoint.id,
    endpointRevision: endpoint.revision,
    providerConversationId: snapshot.providerConversationId,
    status: snapshot.status,
    priority: snapshot.priority,
    labels: snapshot.labels,
    createdAt: snapshot.createdAt,
    updatedAt: snapshot.updatedAt,
    embeddedMessageCount: snapshot.embeddedMessageCount,
    untrusted: true,
  });
  const contentSha256 = canonicalSha256(content);
  const provenance: readonly Provenance[] = [
    {
      kind: "upstream",
      source: "chatwoot_investigation_read",
      observedAt: input.requestedAt,
      // The raw upstream HTTP response digest, not a re-derived hash of the
      // parsed snapshot, so provenance traces back to the exact observation.
      contentSha256: snapshot.responseSha256,
      revision: `chatwoot-investigation-${String(endpoint.revision)}`,
    },
  ];
  const evidence = parseCompanyDefinition<Evidence>("Evidence", {
    id: randomUUID(),
    type: "evidence",
    schemaVersion: "1.0.0",
    companyId: endpoint.companyId,
    applicationId: endpoint.applicationId,
    createdAt: input.requestedAt,
    createdBy: { kind: "human", id: input.actorId },
    traceId: input.traceId,
    causationId: null,
    correlationId: input.traceId,
    provenance,
    source: supportInvestigationEvidenceSource,
    observedAt: input.requestedAt,
    content,
    contentSha256,
    confidence: 1,
    sensitivity: "confidential",
    artifactId: null,
    expiresAt: retentionDeadline(input.requestedAt),
  });
  const stored = await recordEvidenceInTransaction(transaction, evidence);

  const receiptId = randomUUID();
  await transaction`
    INSERT INTO support_investigation_receipts (
      application_id, id, company_id, endpoint_id, endpoint_revision,
      connection_id, provider, investigation_kind, provider_conversation_id,
      provider_message_id, requested_by, trace_id, occurred_at,
      provider_updated_at, content_state, is_correction, evidence_id,
      reason_code, requested_at, retention_deadline, idempotency_key,
      request_sha256
    ) VALUES (
      ${endpoint.applicationId}, ${receiptId}, ${endpoint.companyId},
      ${endpoint.id}, ${endpoint.revision}, ${endpoint.connectionId},
      ${endpoint.provider}, 'conversation',
      ${snapshot.providerConversationId}, NULL, ${input.actorId},
      ${input.traceId}, ${snapshot.createdAt},
      ${snapshot.updatedAt}, 'not_applicable', false, ${stored.id}, NULL,
      ${input.requestedAt}, ${retentionDeadline(input.requestedAt)},
      ${input.idempotencyKey},
      ${conversationRequestSha256(endpoint, input.externalConversationId)}
    )
  `;
  await insertCompanyEvent(transaction, {
    companyId: endpoint.companyId,
    applicationId: endpoint.applicationId,
    runId: null,
    eventType: "support.investigation.conversation_read",
    aggregateType: "support_investigation_receipt",
    aggregateId: receiptId,
    idempotencyKey: receiptId,
    // Company events are never purged, unlike support_investigation_receipts
    // and support_investigation_message_state. Omit hashed provider
    // references here; the receipt row (joinable via aggregateId) already
    // carries them until it expires and is redacted.
    payload: {
      endpointId: endpoint.id,
      provider: endpoint.provider,
    },
    occurredAt: input.requestedAt,
  });
  return {
    provider: chatwootProvider,
    endpointId:
      endpoint.id as SupportInvestigationConversationView["endpointId"],
    providerConversationId: snapshot.providerConversationId,
    status: snapshot.status,
    priority: snapshot.priority,
    labels: snapshot.labels,
    createdAt: snapshot.createdAt,
    updatedAt: snapshot.updatedAt,
    embeddedMessageCount: snapshot.embeddedMessageCount,
    citedEvidenceId: stored.id,
  };
}

async function recordMessageReadInTransaction(
  transaction: Sql,
  input: MessageInvestigationInput,
): Promise<SupportInvestigationMessageView> {
  const endpoint = input.endpoint;
  await requireAuthorizedEndpoint(transaction, endpoint);
  const snapshot = input.snapshot;
  if (snapshot.providerUpdatedAt === null)
    // Current-state ordering is monotonic on the provider's own updated
    // timestamp; a snapshot missing it cannot be projected safely.
    throw new SupportInvestigationMalformedSnapshotError(
      "Support investigation message snapshot has no providerUpdatedAt",
    );

  const content = SupportInvestigationEvidenceContentSchema.parse({
    kind: "support_investigation",
    schemaVersion: "1.0.0",
    provider: chatwootProvider,
    endpointId: endpoint.id,
    endpointRevision: endpoint.revision,
    providerConversationId: snapshot.providerConversationId,
    providerMessageId: snapshot.providerMessageId,
    direction: snapshot.direction,
    isPrivate: snapshot.isPrivate,
    occurredAt: snapshot.occurredAt,
    providerUpdatedAt: snapshot.providerUpdatedAt,
    status: null,
    priority: null,
    labels: [],
    text: snapshot.text,
    contentState: snapshot.contentState,
    redactions: snapshot.redactions,
    attachmentCount: snapshot.attachmentCount,
    attachmentBytes: snapshot.attachmentBytes,
    isCorrection: false,
    untrusted: true,
  });
  // This is a candidate/comparison digest (always hashed with isCorrection
  // false, and without endpointId/endpointRevision) used for the tie-break
  // formula and stored in message_state so future reads compare against a
  // correction-status-independent, endpoint-identity-independent basis: a
  // read that rebinds the same unchanged message to a rotated endpoint or
  // revision must not perturb the tie-break outcome. See evidenceContentSha256
  // below for the hash actually persisted as evidence, which does include
  // those fields.
  const comparableContent: Record<string, unknown> = { ...content };
  delete comparableContent.endpointId;
  delete comparableContent.endpointRevision;
  const contentSha256 = canonicalSha256(comparableContent);

  // Serialize concurrent reads of the same provider message, scoped by
  // account, so the current-state comparison below observes a consistent
  // prior row before deciding whether this read becomes current.
  await transaction`
    SELECT pg_advisory_xact_lock(
      hashtextextended(
        ${`${endpoint.applicationId}:${endpoint.provider}:${endpoint.externalAccountId}:${snapshot.providerMessageId}`},
        0
      )
    )
  `;
  // Joined against evidence_records and filtered to unexpired evidence: a
  // state row whose cited evidence has since expired must not be treated as
  // current, or a read of an unchanged message would keep citing evidence
  // that canonical hydration can no longer resolve.
  const existing = (
    await transaction<
      Array<{
        evidence_id: string;
        provider_updated_at: Date;
        content_sha256: string;
        content: unknown;
        expires_at: Date | null;
      }>
    >`
      SELECT state.evidence_id, state.provider_updated_at,
             state.content_sha256, evidence.content, evidence.expires_at
        FROM support_investigation_message_state state
        JOIN evidence_records evidence
          ON evidence.application_id = state.application_id
         AND evidence.id = state.evidence_id
       WHERE state.application_id = ${endpoint.applicationId}
         AND state.provider = ${endpoint.provider}
         AND state.external_account_id = ${endpoint.externalAccountId}
         AND state.provider_message_id = ${snapshot.providerMessageId}
         AND (evidence.expires_at IS NULL
              OR evidence.expires_at > clock_timestamp())
    `
  )[0];
  const newTimestamp = new Date(snapshot.providerUpdatedAt).getTime();
  const isCurrent = existing
    ? newTimestamp > existing.provider_updated_at.getTime() ||
      (newTimestamp === existing.provider_updated_at.getTime() &&
        contentSha256 > existing.content_sha256)
    : true;
  // A correction is evidence that supersedes a prior current revision, not
  // merely "not the first read"; a stale/duplicate read never creates
  // evidence at all, so it can never be a correction either.
  const isCorrection = existing !== undefined && isCurrent;

  // Only a read that becomes current is projected as evidence; a stale or
  // duplicate read is recorded solely as an audit receipt citing whichever
  // evidence is actually current, so immutable evidence is never polluted
  // with observations that never became authoritative.
  let citedEvidenceId: string;
  if (isCurrent) {
    // Recorded evidence must reflect whether this read actually corrects a
    // prior current revision; message_state.content_sha256 keeps hashing the
    // isCorrection-free candidate above so future tie-break comparisons stay
    // on a stable, correction-status-independent basis.
    const evidenceContent = { ...content, isCorrection };
    const evidenceContentSha256 = canonicalSha256(evidenceContent);
    const provenance: readonly Provenance[] = [
      {
        kind: "upstream",
        source: "chatwoot_investigation_read",
        observedAt: input.requestedAt,
        // The raw upstream HTTP response digest, not a re-derived hash of the
        // parsed snapshot, so provenance traces back to the exact observation.
        contentSha256: snapshot.responseSha256,
        revision: `chatwoot-investigation-${String(endpoint.revision)}`,
      },
    ];
    const evidence = parseCompanyDefinition<Evidence>("Evidence", {
      id: randomUUID(),
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId: endpoint.companyId,
      applicationId: endpoint.applicationId,
      createdAt: input.requestedAt,
      createdBy: { kind: "human", id: input.actorId },
      traceId: input.traceId,
      causationId: null,
      correlationId: input.traceId,
      provenance,
      source: supportInvestigationEvidenceSource,
      observedAt: snapshot.occurredAt ?? input.requestedAt,
      content: evidenceContent,
      contentSha256: evidenceContentSha256,
      confidence: 1,
      sensitivity: "confidential",
      artifactId: null,
      expiresAt: retentionDeadline(input.requestedAt),
    });
    const stored = await recordEvidenceInTransaction(transaction, evidence);
    citedEvidenceId = stored.id;
    await transaction`
      INSERT INTO support_investigation_message_state (
        application_id, provider, external_account_id,
        provider_conversation_id, provider_message_id, endpoint_id,
        provider_updated_at, content_sha256, evidence_id
      ) VALUES (
        ${endpoint.applicationId}, ${endpoint.provider},
        ${endpoint.externalAccountId}, ${snapshot.providerConversationId},
        ${snapshot.providerMessageId}, ${endpoint.id},
        ${snapshot.providerUpdatedAt}, ${contentSha256}, ${stored.id}
      )
      ON CONFLICT (application_id, provider, external_account_id, provider_message_id)
      DO UPDATE SET
        endpoint_id = EXCLUDED.endpoint_id,
        provider_updated_at = EXCLUDED.provider_updated_at,
        content_sha256 = EXCLUDED.content_sha256,
        evidence_id = EXCLUDED.evidence_id,
        updated_at = clock_timestamp()
    `;
  } else {
    // `existing` is guaranteed present here: isCurrent can only be false
    // when a prior current revision was found above.
    if (!existing)
      throw new Error(
        "Support investigation message read was stale with no prior state",
      );
    citedEvidenceId = existing.evidence_id;
  }

  // The returned view must describe exactly the evidence being cited. A
  // stale/duplicate read's own (possibly newer-looking but not-current)
  // snapshot must never be returned alongside a citation to older evidence:
  // that would let the response and its citation describe different
  // content, and the citation's expiry would be tied to a read that never
  // produced it. Hydrate the response from the cited evidence itself.
  const resolved = isCurrent
    ? {
        providerConversationId: snapshot.providerConversationId,
        providerMessageId: snapshot.providerMessageId,
        direction: snapshot.direction,
        isPrivate: snapshot.isPrivate,
        occurredAt: snapshot.occurredAt,
        providerUpdatedAt: snapshot.providerUpdatedAt,
        contentState: snapshot.contentState,
        excerpt: snapshot.text,
        redactions: snapshot.redactions,
        attachmentCount: snapshot.attachmentCount,
        attachmentBytes: snapshot.attachmentBytes,
      }
    : (() => {
        if (!existing)
          throw new Error(
            "Support investigation message read was stale with no prior state",
          );
        const hydrated = SupportInvestigationEvidenceContentSchema.parse(
          existing.content,
        );
        return {
          providerConversationId: hydrated.providerConversationId,
          providerMessageId: hydrated.providerMessageId,
          direction: hydrated.direction,
          isPrivate: hydrated.isPrivate,
          occurredAt: hydrated.occurredAt,
          providerUpdatedAt: hydrated.providerUpdatedAt,
          contentState: hydrated.contentState,
          excerpt: hydrated.text,
          redactions: hydrated.redactions,
          attachmentCount: hydrated.attachmentCount,
          attachmentBytes: hydrated.attachmentBytes,
        };
      })();

  // A stale/duplicate read cites the existing current evidence rather than
  // creating its own; the receipt must never outlive that cited evidence, or
  // canonical hydration would reject the citation while the (still-active,
  // unredacted) receipt kept pointing at it. Cap the deadline to whichever is
  // sooner. A read that becomes current cites evidence created with the same
  // deadline computed below, so the cap is a no-op in that case.
  const receiptRetentionDeadline =
    !isCurrent &&
    existing?.expires_at &&
    existing.expires_at.getTime() <
      new Date(retentionDeadline(input.requestedAt)).getTime()
      ? existing.expires_at.toISOString()
      : retentionDeadline(input.requestedAt);

  const receiptId = randomUUID();
  await transaction`
    INSERT INTO support_investigation_receipts (
      application_id, id, company_id, endpoint_id, endpoint_revision,
      connection_id, provider, investigation_kind, provider_conversation_id,
      provider_message_id, requested_by, trace_id, occurred_at,
      provider_updated_at, content_state, is_correction, evidence_id,
      reason_code, requested_at, retention_deadline, idempotency_key,
      request_sha256
    ) VALUES (
      ${endpoint.applicationId}, ${receiptId}, ${endpoint.companyId},
      ${endpoint.id}, ${endpoint.revision}, ${endpoint.connectionId},
      ${endpoint.provider}, 'message', ${snapshot.providerConversationId},
      ${snapshot.providerMessageId}, ${input.actorId}, ${input.traceId},
      ${snapshot.occurredAt}, ${snapshot.providerUpdatedAt},
      ${snapshot.contentState}, ${isCorrection}, ${citedEvidenceId}, NULL,
      ${input.requestedAt}, ${receiptRetentionDeadline}, ${input.idempotencyKey},
      ${messageRequestSha256(endpoint, input.externalConversationId, input.externalMessageId)}
    )
  `;
  await insertCompanyEvent(transaction, {
    companyId: endpoint.companyId,
    applicationId: endpoint.applicationId,
    runId: null,
    eventType: isCurrent
      ? "support.investigation.message_read"
      : "support.investigation.message_read_stale",
    aggregateType: "support_investigation_receipt",
    aggregateId: receiptId,
    idempotencyKey: receiptId,
    // Company events are never purged. Omit hashed provider references and
    // the evidence id here; the receipt row (joinable via aggregateId)
    // already carries them until it expires and is redacted.
    payload: {
      endpointId: endpoint.id,
      provider: endpoint.provider,
      current: isCurrent,
    },
    occurredAt: input.requestedAt,
  });

  return {
    provider: chatwootProvider,
    endpointId: endpoint.id as SupportInvestigationMessageView["endpointId"],
    ...resolved,
    citedEvidenceId,
    current: isCurrent,
  };
}

function mapResolvedEndpoint(row: EndpointRow): ResolvedInvestigationEndpoint {
  return {
    id: row.id,
    companyId: row.company_id,
    applicationId: row.application_id,
    connectionId: row.connection_id,
    provider: row.provider,
    externalAccountId: row.external_account_id,
    externalEndpointId: row.external_endpoint_id,
    authenticationScheme: row.authentication_scheme,
    authenticationSecretRef: row.authentication_secret_ref,
    revision: row.revision,
    accountIdentity: row.account_identity,
    secretRef: row.secret_ref,
  };
}
