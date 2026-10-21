import { randomUUID } from "node:crypto";
import {
  parseCompanyDefinition,
  type Evidence,
  type Provenance,
} from "@lantern/company-model";
import {
  ChatwootAccountIdentitySchema,
  IntegrationConnectionEndpointInputSchema,
  IntegrationConnectionEndpointViewSchema,
  SupportEventEvidenceContentSchema,
  chatwootProvider,
  chatwootWebhookPinnedVersion,
  chatwootWebhookReadScope,
  chatwootWebhookSigningCapability,
  supportEventEvidenceSource,
  type IntegrationConnectionEndpointInput,
  type IntegrationConnectionEndpointView,
  type NormalizedSupportEvent,
  type SupportContentState,
  type SupportEventKind,
} from "@lantern/contracts";
import type { Sql } from "postgres";
import { canonicalSha256 } from "./canonical-json.js";
import { insertCompanyEvent } from "./company-event-store.js";
import { recordEvidenceInTransaction } from "./evidence-store.js";

export const SUPPORT_EVENT_RETENTION_DAYS = 90;

type EndpointRow = {
  id: string;
  company_id: string;
  application_id: string;
  connection_id: string;
  provider: string;
  endpoint_kind: "support_inbox";
  external_account_id: string;
  external_endpoint_id: string;
  authentication_scheme: string;
  authentication_secret_ref: string;
  revision: number;
  enabled: boolean;
  created_at: Date;
  updated_at: Date;
  created_by: string;
};

type ConnectionCheckRow = {
  id: string;
  company_id: string;
  application_id: string | null;
  provider: string;
  enabled: boolean;
  capabilities: unknown;
  granted_scopes: unknown;
  account_identity: string;
};

type ReceiptRow = {
  id: string;
  application_id: string;
  replay_fingerprint_sha256: string;
  raw_body_sha256: string;
  normalized_content_sha256: string | null;
  lifecycle: "recorded" | "ignored" | "quarantined" | "failed";
  evidence_id: string | null;
};

export type ResolvedSupportEndpoint = {
  id: string;
  companyId: string;
  applicationId: string;
  connectionId: string;
  provider: string;
  endpointKind: "support_inbox";
  externalAccountId: string;
  externalEndpointId: string;
  authenticationScheme: string;
  authenticationSecretRef: string;
  revision: number;
  enabled: boolean;
};

export type SupportEventReceiptInput = {
  endpoint: ResolvedSupportEndpoint;
  traceId: string;
  providerDeliveryId: string | null;
  replayFingerprintSha256: string;
  rawBodySha256: string;
  providerEventType: string;
  normalizedKind: SupportEventKind | "unsupported";
  providerConversationId: string | null;
  providerMessageId: string | null;
  occurredAt: string | null;
  providerUpdatedAt: string | null;
  receivedAt: string;
  lifecycle: "recorded" | "ignored" | "quarantined";
  contentState: SupportContentState;
  reasonCode: string | null;
  normalized: NormalizedSupportEvent | null;
  normalizedContentSha256: string | null;
};

export type SupportEventReceiptResult = {
  disposition: "recorded" | "ignored" | "quarantined" | "duplicate";
  receiptId: string;
  evidenceId: string | null;
  replayFingerprintSha256: string;
};

export class SupportEventEndpointNotFoundError extends Error {
  override readonly name = "SupportEventEndpointNotFoundError";
}
export class SupportEventEndpointConflictError extends Error {
  override readonly name = "SupportEventEndpointConflictError";
}
export class SupportEventEndpointStateError extends Error {
  override readonly name = "SupportEventEndpointStateError";
}
export class SupportEventReceiptStateError extends Error {
  override readonly name = "SupportEventReceiptStateError";
}

export interface SupportEventStore {
  listEndpoints(
    applicationId: string,
    connectionId: string,
  ): Promise<readonly IntegrationConnectionEndpointView[]>;
  createEndpoint(
    applicationId: string,
    connectionId: string,
    input: IntegrationConnectionEndpointInput,
    actorId: string,
  ): Promise<IntegrationConnectionEndpointView>;
  setEndpointEnabled(
    applicationId: string,
    connectionId: string,
    endpointId: string,
    enabled: boolean,
  ): Promise<IntegrationConnectionEndpointView>;
  resolveEndpoint(endpointId: string): Promise<ResolvedSupportEndpoint | null>;
  recordReceipt(
    input: SupportEventReceiptInput,
  ): Promise<SupportEventReceiptResult>;
}

export class PostgresSupportEventStore implements SupportEventStore {
  constructor(private readonly sql: Sql) {}

  async listEndpoints(
    applicationId: string,
    connectionId: string,
  ): Promise<readonly IntegrationConnectionEndpointView[]> {
    const rows = await this.sql<EndpointRow[]>`
      SELECT endpoint.* FROM integration_connection_endpoints endpoint
      JOIN applications context ON context.id = ${applicationId}
      WHERE endpoint.company_id = context.company_id
        AND endpoint.application_id = context.id
        AND endpoint.connection_id = ${connectionId}
      ORDER BY endpoint.provider, endpoint.external_account_id,
               endpoint.external_endpoint_id, endpoint.id
    `;
    return rows.map(mapEndpointView);
  }

  async listEligibleExtractionEndpoints(
    applicationId: string,
  ): Promise<readonly IntegrationConnectionEndpointView[]> {
    const rows = await this.sql<EndpointRow[]>`
      SELECT endpoint.*
        FROM integration_connection_endpoints endpoint
        JOIN applications app
          ON app.id = endpoint.application_id
         AND app.company_id = endpoint.company_id
        JOIN companies company ON company.id = app.company_id
        JOIN integration_connections connection
          ON connection.id = endpoint.connection_id
         AND connection.application_id = endpoint.application_id
         AND connection.company_id = endpoint.company_id
       WHERE endpoint.application_id = ${applicationId}
         AND app.status = 'active'
         AND company.status = 'active'
         AND endpoint.provider = ${chatwootProvider}
         AND endpoint.endpoint_kind = 'support_inbox'
         AND endpoint.enabled
         AND connection.provider = ${chatwootProvider}
         AND connection.scope = 'application'
         AND connection.enabled
         AND connection.health_status = 'healthy'
         AND connection.capabilities @> ${this.sql.json([
           chatwootWebhookSigningCapability,
         ])}
         AND connection.granted_scopes @> ${this.sql.json([
           chatwootWebhookReadScope,
         ])}
         AND right(
           connection.account_identity,
           length(endpoint.external_account_id) + 10
         ) = ('/accounts/' || endpoint.external_account_id)
         AND connection.account_identity ~ '^https://[^/?#@]+/api/v1/accounts/[1-9][0-9]*$'
       ORDER BY endpoint.external_account_id, endpoint.external_endpoint_id,
                endpoint.id
       LIMIT 50
    `;
    return rows.map(mapEndpointView);
  }

  async createEndpoint(
    applicationId: string,
    connectionId: string,
    rawInput: IntegrationConnectionEndpointInput,
    actorId: string,
  ): Promise<IntegrationConnectionEndpointView> {
    const input = IntegrationConnectionEndpointInputSchema.parse(rawInput);
    const connection = await this.requireConnection(
      applicationId,
      connectionId,
      input.provider,
    );
    if (
      chatwootAccountId(connection.account_identity) !== input.externalAccountId
    )
      throw new SupportEventEndpointStateError(
        "Endpoint account does not match the connection account",
      );
    try {
      const rows = await this.sql<EndpointRow[]>`
        INSERT INTO integration_connection_endpoints (
          company_id, application_id, connection_id, provider, endpoint_kind,
          external_account_id, external_endpoint_id, authentication_scheme,
          authentication_secret_ref, created_by
        ) VALUES (
          ${connection.company_id}, ${applicationId}, ${connectionId},
          ${input.provider}, ${input.endpointKind},
          ${input.externalAccountId}, ${input.externalEndpointId},
          ${input.authenticationScheme}, ${input.authenticationSecretRef},
          ${actorId}
        )
        RETURNING *
      `;
      const row = rows[0];
      if (!row)
        throw new SupportEventEndpointNotFoundError("Endpoint vanished");
      return mapEndpointView(row);
    } catch (error) {
      if (isUniqueViolation(error))
        throw new SupportEventEndpointConflictError(
          "An active endpoint already maps this provider account and inbox",
        );
      throw error;
    }
  }

  async setEndpointEnabled(
    applicationId: string,
    connectionId: string,
    endpointId: string,
    enabled: boolean,
  ): Promise<IntegrationConnectionEndpointView> {
    try {
      const rows = await this.sql<EndpointRow[]>`
        UPDATE integration_connection_endpoints endpoint
           SET enabled = ${enabled}, revision = revision + 1,
               updated_at = clock_timestamp()
         WHERE endpoint.id = ${endpointId}
           AND endpoint.application_id = ${applicationId}
           AND endpoint.connection_id = ${connectionId}
        RETURNING endpoint.*
      `;
      const row = rows[0];
      if (!row)
        throw new SupportEventEndpointNotFoundError("Endpoint not found");
      return mapEndpointView(row);
    } catch (error) {
      if (isUniqueViolation(error))
        throw new SupportEventEndpointConflictError(
          "An active endpoint already maps this provider account and inbox",
        );
      throw error;
    }
  }

  async resolveEndpoint(
    endpointId: string,
  ): Promise<ResolvedSupportEndpoint | null> {
    // Resolve through the parent connection so disabling it, or revoking the
    // required capability/scope, immediately stops ingestion.
    const rows = await this.sql<EndpointRow[]>`
      SELECT endpoint.*
        FROM integration_connection_endpoints endpoint
        JOIN integration_connections connection
          ON connection.id = endpoint.connection_id
         AND connection.application_id = endpoint.application_id
         AND connection.company_id = endpoint.company_id
       WHERE endpoint.id = ${endpointId}
         AND connection.enabled
         AND connection.provider = endpoint.provider
         AND connection.capabilities @> ${this.sql.json([
           chatwootWebhookSigningCapability,
         ])}
         AND connection.granted_scopes @> ${this.sql.json([
           chatwootWebhookReadScope,
         ])}
    `;
    const row = rows[0];
    return row ? mapResolvedEndpoint(row) : null;
  }

  async recordReceipt(
    input: SupportEventReceiptInput,
  ): Promise<SupportEventReceiptResult> {
    return this.sql.begin((rawTransaction) =>
      recordSupportEventReceiptInTransaction(
        rawTransaction as unknown as Sql,
        input,
      ),
    );
  }

  private async requireConnection(
    applicationId: string,
    connectionId: string,
    provider: string,
  ): Promise<ConnectionCheckRow> {
    const rows = await this.sql<ConnectionCheckRow[]>`
      SELECT connection.id, connection.company_id, connection.application_id,
             connection.provider, connection.enabled, connection.capabilities,
             connection.granted_scopes, connection.account_identity
        FROM integration_connections connection
        JOIN applications context ON context.id = ${applicationId}
       WHERE connection.id = ${connectionId}
         AND connection.company_id = context.company_id
         AND connection.application_id = context.id
    `;
    const connection = rows[0];
    if (!connection)
      throw new SupportEventEndpointNotFoundError(
        "Integration connection not found",
      );
    if (
      connection.provider !== provider ||
      !connection.enabled ||
      !arrayContains(
        connection.capabilities,
        chatwootWebhookSigningCapability,
      ) ||
      !arrayContains(connection.granted_scopes, chatwootWebhookReadScope)
    )
      throw new SupportEventEndpointStateError(
        "Connection cannot own a passive support endpoint",
      );
    return connection;
  }
}

export async function recordSupportEventReceiptInTransaction(
  transaction: Sql,
  input: SupportEventReceiptInput,
): Promise<SupportEventReceiptResult> {
  if (input.lifecycle === "recorded" && !input.normalized)
    throw new SupportEventReceiptStateError(
      "Recorded support receipts require a normalized event",
    );
  const endpoint = input.endpoint;
  // Authorization is revalidated and locked in the same transaction that
  // commits the receipt. A route-level resolve may be stale after disable,
  // scope revocation, endpoint rebinding, or secret rotation.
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
         chatwootWebhookSigningCapability,
       ])}
       AND connection.granted_scopes @> ${transaction.json([
         chatwootWebhookReadScope,
       ])}
     FOR UPDATE OF endpoint, connection
  `;
  if (!authorized[0]) {
    throw new SupportEventEndpointStateError(
      "Support endpoint authorization changed before receipt commit",
    );
  }
  // Serialize concurrent deliveries that share a replay key so the second
  // transaction observes the winner's committed receipt instead of racing the
  // unique constraint and surfacing a spurious 503.
  await transaction`
    SELECT pg_advisory_xact_lock(
      hashtextextended(
        ${`${endpoint.applicationId}:${endpoint.provider}:${input.replayFingerprintSha256}`},
        0
      )
    )
  `;
  const existing = await transaction<ReceiptRow[]>`
    SELECT id, application_id, replay_fingerprint_sha256,
           raw_body_sha256, normalized_content_sha256, lifecycle, evidence_id
      FROM support_event_receipts
     WHERE application_id = ${endpoint.applicationId}
       AND provider = ${endpoint.provider}
       AND replay_fingerprint_sha256 = ${input.replayFingerprintSha256}
     FOR UPDATE
  `;
  const current = existing[0];
  if (current) {
    if (isEquivalent(current, input))
      return {
        disposition: "duplicate",
        receiptId: current.id,
        evidenceId: current.evidence_id,
        replayFingerprintSha256: current.replay_fingerprint_sha256,
      };
    return quarantineCollision(transaction, input, current);
  }

  const retentionDeadline = new Date(
    new Date(input.receivedAt).getTime() +
      SUPPORT_EVENT_RETENTION_DAYS * 24 * 60 * 60 * 1_000,
  ).toISOString();

  let evidenceId: string | null = null;
  if (input.lifecycle === "recorded") {
    const normalized = input.normalized;
    if (!normalized)
      throw new SupportEventReceiptStateError(
        "Recorded support receipts require a normalized event",
      );
    const content = SupportEventEvidenceContentSchema.parse({
      kind: "support_event",
      eventKind: normalized.kind,
      schemaVersion: "1.0.0",
      provider: chatwootProvider,
      endpointId: endpoint.id,
      endpointRevision: endpoint.revision,
      providerEventType: normalized.providerEventType,
      direction: normalized.direction,
      isPrivate: normalized.isPrivate,
      providerConversationId: normalized.providerConversationId,
      providerMessageId: normalized.providerMessageId,
      occurredAt: normalized.occurredAt,
      providerUpdatedAt: normalized.providerUpdatedAt,
      status: normalized.status,
      priority: normalized.priority,
      labels: normalized.labels,
      text: normalized.text,
      contentState: normalized.contentState,
      redactions: normalized.redactions,
      attachmentCount: normalized.attachmentCount,
      attachmentTypes: normalized.attachmentTypes,
      attachmentBytes: normalized.attachmentBytes,
      untrusted: true,
    });
    const provenance: readonly Provenance[] = [
      {
        kind: "upstream",
        source: input.providerEventType,
        observedAt: input.receivedAt,
        contentSha256: input.rawBodySha256,
        revision: `chatwoot-${chatwootWebhookPinnedVersion}`,
      },
    ];
    const evidence = parseCompanyDefinition<Evidence>("Evidence", {
      id: randomUUID(),
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId: endpoint.companyId,
      applicationId: endpoint.applicationId,
      createdAt: input.receivedAt,
      createdBy: { kind: "service", id: "chatwoot-webhook" },
      traceId: input.traceId,
      causationId: null,
      correlationId: input.traceId,
      provenance,
      source: supportEventEvidenceSource,
      observedAt: normalized.occurredAt ?? input.receivedAt,
      content,
      contentSha256: canonicalSha256(content),
      confidence: 1,
      sensitivity: "confidential",
      artifactId: null,
      expiresAt: retentionDeadline,
    });
    const stored = await recordEvidenceInTransaction(transaction, evidence);
    evidenceId = stored.id;
  }

  const receiptId = randomUUID();
  const inserted = await transaction<ReceiptRow[]>`
    INSERT INTO support_event_receipts (
      application_id, id, company_id, endpoint_id, endpoint_revision,
      connection_id, provider, external_account_id, external_endpoint_id,
      provider_delivery_id, replay_fingerprint_sha256, provider_event_type,
      normalized_kind, provider_conversation_id, provider_message_id,
      occurred_at, provider_updated_at, received_at, raw_body_sha256,
      normalized_content_sha256, lifecycle, content_state, evidence_id,
      reason_code, retention_deadline
    ) VALUES (
      ${endpoint.applicationId}, ${receiptId}, ${endpoint.companyId},
      ${endpoint.id}, ${endpoint.revision}, ${endpoint.connectionId},
      ${endpoint.provider}, ${endpoint.externalAccountId},
      ${endpoint.externalEndpointId}, ${input.providerDeliveryId},
      ${input.replayFingerprintSha256}, ${input.providerEventType},
      ${input.normalizedKind}, ${input.providerConversationId},
      ${input.providerMessageId}, ${input.occurredAt},
      ${input.providerUpdatedAt}, ${input.receivedAt}, ${input.rawBodySha256},
      ${input.normalizedContentSha256}, ${input.lifecycle},
      ${input.contentState}, ${evidenceId}, ${input.reasonCode},
      ${retentionDeadline}
    )
    RETURNING id, application_id, replay_fingerprint_sha256,
              raw_body_sha256, normalized_content_sha256, lifecycle, evidence_id
  `;
  const stored = inserted[0];
  if (!stored)
    throw new SupportEventReceiptStateError("Support receipt insert failed");

  await insertCompanyEvent(transaction, {
    companyId: endpoint.companyId,
    applicationId: endpoint.applicationId,
    runId: null,
    eventType:
      input.lifecycle === "recorded"
        ? "support.event.observed"
        : input.lifecycle === "ignored"
          ? "support.event.ignored"
          : "support.event.quarantined",
    aggregateType: "support_event_receipt",
    aggregateId: receiptId,
    idempotencyKey: receiptId,
    payload: {
      endpointId: endpoint.id,
      endpointRevision: endpoint.revision,
      provider: endpoint.provider,
      providerEventType: input.providerEventType,
      normalizedKind: input.normalizedKind,
      contentState: input.contentState,
      reasonCode: input.reasonCode,
      evidenceId,
    },
    occurredAt: input.receivedAt,
  });

  return {
    disposition: input.lifecycle,
    receiptId,
    evidenceId,
    replayFingerprintSha256: input.replayFingerprintSha256,
  };
}

async function quarantineCollision(
  transaction: Sql,
  input: SupportEventReceiptInput,
  current: ReceiptRow,
): Promise<SupportEventReceiptResult> {
  const endpoint = input.endpoint;
  const collisionFingerprint = canonicalSha256({
    collision: input.replayFingerprintSha256,
    rawBodySha256: input.rawBodySha256,
    normalizedContentSha256: input.normalizedContentSha256,
  });
  const retentionDeadline = new Date(
    new Date(input.receivedAt).getTime() +
      SUPPORT_EVENT_RETENTION_DAYS * 24 * 60 * 60 * 1_000,
  ).toISOString();
  const receiptId = randomUUID();
  const rows = await transaction<ReceiptRow[]>`
    INSERT INTO support_event_receipts (
      application_id, id, company_id, endpoint_id, endpoint_revision,
      connection_id, provider, external_account_id, external_endpoint_id,
      provider_delivery_id, replay_fingerprint_sha256, provider_event_type,
      normalized_kind, provider_conversation_id, provider_message_id,
      occurred_at, provider_updated_at, received_at, raw_body_sha256,
      normalized_content_sha256, lifecycle, content_state, evidence_id,
      reason_code, retention_deadline
    ) VALUES (
      ${endpoint.applicationId}, ${receiptId}, ${endpoint.companyId},
      ${endpoint.id}, ${endpoint.revision}, ${endpoint.connectionId},
      ${endpoint.provider}, ${endpoint.externalAccountId},
      ${endpoint.externalEndpointId}, ${input.providerDeliveryId},
      ${collisionFingerprint}, ${input.providerEventType},
      ${input.normalizedKind}, ${input.providerConversationId},
      ${input.providerMessageId}, ${input.occurredAt},
      ${input.providerUpdatedAt}, ${input.receivedAt}, ${input.rawBodySha256},
      ${input.normalizedContentSha256}, 'quarantined', 'not_applicable',
      NULL, 'replay_collision', ${retentionDeadline}
    )
    ON CONFLICT (application_id, provider, replay_fingerprint_sha256)
    DO NOTHING
    RETURNING id, application_id, replay_fingerprint_sha256,
              raw_body_sha256, normalized_content_sha256, lifecycle, evidence_id
  `;
  const stored =
    rows[0] ??
    (
      await transaction<ReceiptRow[]>`
        SELECT id, application_id, replay_fingerprint_sha256,
               raw_body_sha256, normalized_content_sha256, lifecycle, evidence_id
          FROM support_event_receipts
         WHERE application_id = ${endpoint.applicationId}
           AND provider = ${endpoint.provider}
           AND replay_fingerprint_sha256 = ${collisionFingerprint}
      `
    )[0];
  const storedId = stored?.id ?? receiptId;
  await transaction`
    INSERT INTO operational_alerts (
      fingerprint, kind, severity, message, company_id, application_id, details
    ) VALUES (
      ${`support_event.replay_collision:${endpoint.applicationId}:${input.replayFingerprintSha256}`},
      'support_event.replay_collision', 'error',
      'A Chatwoot webhook replay key arrived with different canonical content',
      ${endpoint.companyId}, ${endpoint.applicationId},
      ${transaction.json({
        endpointId: endpoint.id,
        providerEventType: input.providerEventType,
        existingReceiptId: current.id,
        existingContentSha256: current.normalized_content_sha256,
        incomingContentSha256: input.normalizedContentSha256,
      })}
    )
    ON CONFLICT (fingerprint) DO UPDATE SET
      occurrence_count = operational_alerts.occurrence_count + 1,
      last_seen_at = clock_timestamp(),
      status = 'open', resolved_at = NULL
  `;
  await insertCompanyEvent(transaction, {
    companyId: endpoint.companyId,
    applicationId: endpoint.applicationId,
    runId: null,
    eventType: "support.event.quarantined",
    aggregateType: "support_event_receipt",
    aggregateId: storedId,
    idempotencyKey: storedId,
    payload: {
      endpointId: endpoint.id,
      provider: endpoint.provider,
      providerEventType: input.providerEventType,
      reasonCode: "replay_collision",
      existingReceiptId: current.id,
    },
    occurredAt: input.receivedAt,
  });
  return {
    disposition: "quarantined",
    receiptId: storedId,
    evidenceId: null,
    replayFingerprintSha256: collisionFingerprint,
  };
}

function isEquivalent(
  current: ReceiptRow,
  input: SupportEventReceiptInput,
): boolean {
  if (current.lifecycle !== input.lifecycle) return false;
  // Content-free receipts have no normalized digest; fall back to the exact
  // raw-body digest so a reused delivery id with different bytes is treated as
  // a collision instead of a harmless duplicate.
  if (
    current.normalized_content_sha256 !== null ||
    input.normalizedContentSha256 !== null
  )
    return (
      current.normalized_content_sha256 === input.normalizedContentSha256 &&
      current.raw_body_sha256 === input.rawBodySha256
    );
  return current.raw_body_sha256 === input.rawBodySha256;
}

function arrayContains(value: unknown, expected: string): boolean {
  return Array.isArray(value) && value.some((entry) => entry === expected);
}

function chatwootAccountId(accountIdentity: string): string | null {
  const parsed = ChatwootAccountIdentitySchema.safeParse(accountIdentity);
  if (!parsed.success) return null;
  return new URL(parsed.data).pathname.split("/").at(-1) ?? null;
}

function mapResolvedEndpoint(row: EndpointRow): ResolvedSupportEndpoint {
  return {
    id: row.id,
    companyId: row.company_id,
    applicationId: row.application_id,
    connectionId: row.connection_id,
    provider: row.provider,
    endpointKind: row.endpoint_kind,
    externalAccountId: row.external_account_id,
    externalEndpointId: row.external_endpoint_id,
    authenticationScheme: row.authentication_scheme,
    authenticationSecretRef: row.authentication_secret_ref,
    revision: row.revision,
    enabled: row.enabled,
  };
}

function mapEndpointView(row: EndpointRow): IntegrationConnectionEndpointView {
  return IntegrationConnectionEndpointViewSchema.parse({
    id: row.id,
    companyId: row.company_id,
    applicationId: row.application_id,
    connectionId: row.connection_id,
    provider: row.provider,
    endpointKind: row.endpoint_kind,
    externalAccountId: row.external_account_id,
    externalEndpointId: row.external_endpoint_id,
    authenticationScheme: row.authentication_scheme,
    revision: row.revision,
    enabled: row.enabled,
    callbackPath: `/webhooks/chatwoot/${row.id}`,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  });
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505"
  );
}
