import { randomUUID } from "node:crypto";
import {
  parseCompanyDefinition,
  type Evidence,
  type Provenance,
} from "@lantern/company-model";
import {
  SupportInvestigationEvidenceContentSchema,
  chatwootConversationReadCapability,
  chatwootConversationsReadScope,
  chatwootProvider,
  supportInvestigationEvidenceSource,
  supportInvestigationReceiptRetentionDays,
  type SupportContentState,
  type SupportInvestigationConversationView,
  type SupportInvestigationMessageView,
} from "@lantern/contracts";
import type { Sql } from "postgres";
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
  snapshot: {
    providerConversationId: string;
    status: "open" | "resolved" | "pending" | "snoozed" | null;
    priority: "urgent" | "high" | "medium" | "low" | "none" | null;
    labels: string[];
    createdAt: string | null;
    updatedAt: string | null;
    messageCount: number;
  };
};

export type MessageInvestigationInput = {
  endpoint: ResolvedInvestigationEndpoint;
  actorId: string;
  traceId: string;
  requestedAt: string;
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
  };
};

export class SupportInvestigationEndpointNotFoundError extends Error {
  override readonly name = "SupportInvestigationEndpointNotFoundError";
}
export class SupportInvestigationEndpointStateError extends Error {
  override readonly name = "SupportInvestigationEndpointStateError";
}

export interface SupportInvestigationStore {
  resolveEndpoint(
    applicationId: string,
    endpointId: string,
  ): Promise<ResolvedInvestigationEndpoint | null>;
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
         AND connection.provider = endpoint.provider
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

  async recordConversationRead(
    input: ConversationInvestigationInput,
  ): Promise<SupportInvestigationConversationView> {
    return this.sql.begin((rawTransaction) =>
      recordConversationReadInTransaction(
        rawTransaction as unknown as Sql,
        input,
      ),
    );
  }

  async recordMessageRead(
    input: MessageInvestigationInput,
  ): Promise<SupportInvestigationMessageView> {
    return this.sql.begin((rawTransaction) =>
      recordMessageReadInTransaction(rawTransaction as unknown as Sql, input),
    );
  }

  async purgeExpiredReceipts(): Promise<number> {
    const rows = await this.sql<Array<{ count: bigint }>>`
      WITH expired AS (
        UPDATE support_investigation_receipts
           SET expired_at = clock_timestamp()
         WHERE expired_at IS NULL
           AND retention_deadline < clock_timestamp()
        RETURNING 1
      )
      SELECT count(*)::bigint AS count FROM expired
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
       AND connection.provider = endpoint.provider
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

async function recordConversationReadInTransaction(
  transaction: Sql,
  input: ConversationInvestigationInput,
): Promise<SupportInvestigationConversationView> {
  const endpoint = input.endpoint;
  await requireAuthorizedEndpoint(transaction, endpoint);
  const receiptId = randomUUID();
  await transaction`
    INSERT INTO support_investigation_receipts (
      application_id, id, company_id, endpoint_id, endpoint_revision,
      connection_id, provider, investigation_kind, provider_conversation_id,
      provider_message_id, requested_by, trace_id, occurred_at,
      provider_updated_at, content_state, is_correction, evidence_id,
      reason_code, requested_at, retention_deadline
    ) VALUES (
      ${endpoint.applicationId}, ${receiptId}, ${endpoint.companyId},
      ${endpoint.id}, ${endpoint.revision}, ${endpoint.connectionId},
      ${endpoint.provider}, 'conversation',
      ${input.snapshot.providerConversationId}, NULL, ${input.actorId},
      ${input.traceId}, ${input.snapshot.createdAt},
      ${input.snapshot.updatedAt}, 'not_applicable', false, NULL, NULL,
      ${input.requestedAt}, ${retentionDeadline(input.requestedAt)}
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
    payload: {
      endpointId: endpoint.id,
      provider: endpoint.provider,
      providerConversationId: input.snapshot.providerConversationId,
    },
    occurredAt: input.requestedAt,
  });
  return {
    provider: chatwootProvider,
    endpointId:
      endpoint.id as SupportInvestigationConversationView["endpointId"],
    providerConversationId: input.snapshot.providerConversationId,
    status: input.snapshot.status,
    priority: input.snapshot.priority,
    labels: input.snapshot.labels,
    createdAt: input.snapshot.createdAt,
    updatedAt: input.snapshot.updatedAt,
    messageCount: input.snapshot.messageCount,
  };
}

async function recordMessageReadInTransaction(
  transaction: Sql,
  input: MessageInvestigationInput,
): Promise<SupportInvestigationMessageView> {
  const endpoint = input.endpoint;
  await requireAuthorizedEndpoint(transaction, endpoint);
  const snapshot = input.snapshot;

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
  const contentSha256 = canonicalSha256(content);

  const provenance: readonly Provenance[] = [
    {
      kind: "upstream",
      source: "chatwoot_investigation_read",
      observedAt: input.requestedAt,
      contentSha256,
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
    content,
    contentSha256,
    confidence: 1,
    sensitivity: "confidential",
    artifactId: null,
    expiresAt: retentionDeadline(input.requestedAt),
  });
  const stored = await recordEvidenceInTransaction(transaction, evidence);

  // Serialize concurrent reads of the same provider message so the
  // current-state upsert below observes a consistent prior row.
  await transaction`
    SELECT pg_advisory_xact_lock(
      hashtextextended(
        ${`${endpoint.applicationId}:${endpoint.provider}:${snapshot.providerMessageId}`},
        0
      )
    )
  `;
  const upserted = await transaction<
    Array<{ evidence_id: string; provider_updated_at: Date }>
  >`
    INSERT INTO support_investigation_message_state (
      application_id, provider, provider_conversation_id, provider_message_id,
      endpoint_id, provider_updated_at, content_sha256, evidence_id
    ) VALUES (
      ${endpoint.applicationId}, ${endpoint.provider},
      ${snapshot.providerConversationId}, ${snapshot.providerMessageId},
      ${endpoint.id}, ${snapshot.providerUpdatedAt}, ${contentSha256},
      ${stored.id}
    )
    ON CONFLICT (application_id, provider, provider_message_id) DO UPDATE SET
      endpoint_id = EXCLUDED.endpoint_id,
      provider_updated_at = EXCLUDED.provider_updated_at,
      content_sha256 = EXCLUDED.content_sha256,
      evidence_id = EXCLUDED.evidence_id,
      updated_at = clock_timestamp()
    WHERE EXCLUDED.provider_updated_at > support_investigation_message_state.provider_updated_at
       OR (EXCLUDED.provider_updated_at = support_investigation_message_state.provider_updated_at
           AND EXCLUDED.content_sha256 > support_investigation_message_state.content_sha256)
    RETURNING evidence_id, provider_updated_at
  `;
  const current =
    upserted[0] ??
    (
      await transaction<Array<{ evidence_id: string }>>`
        SELECT evidence_id FROM support_investigation_message_state
         WHERE application_id = ${endpoint.applicationId}
           AND provider = ${endpoint.provider}
           AND provider_message_id = ${snapshot.providerMessageId}
      `
    )[0];
  const isCurrent = current?.evidence_id === stored.id;

  const receiptId = randomUUID();
  await transaction`
    INSERT INTO support_investigation_receipts (
      application_id, id, company_id, endpoint_id, endpoint_revision,
      connection_id, provider, investigation_kind, provider_conversation_id,
      provider_message_id, requested_by, trace_id, occurred_at,
      provider_updated_at, content_state, is_correction, evidence_id,
      reason_code, requested_at, retention_deadline
    ) VALUES (
      ${endpoint.applicationId}, ${receiptId}, ${endpoint.companyId},
      ${endpoint.id}, ${endpoint.revision}, ${endpoint.connectionId},
      ${endpoint.provider}, 'message', ${snapshot.providerConversationId},
      ${snapshot.providerMessageId}, ${input.actorId}, ${input.traceId},
      ${snapshot.occurredAt}, ${snapshot.providerUpdatedAt},
      ${snapshot.contentState}, ${!isCurrent}, ${stored.id}, NULL,
      ${input.requestedAt}, ${retentionDeadline(input.requestedAt)}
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
    payload: {
      endpointId: endpoint.id,
      provider: endpoint.provider,
      providerConversationId: snapshot.providerConversationId,
      providerMessageId: snapshot.providerMessageId,
      evidenceId: stored.id,
      current: isCurrent,
    },
    occurredAt: input.requestedAt,
  });

  return {
    provider: chatwootProvider,
    endpointId: endpoint.id as SupportInvestigationMessageView["endpointId"],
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
    citedEvidenceId: stored.id,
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
