import { randomUUID } from "node:crypto";
import {
  parseCompanyDefinition,
  type ExternalAction,
} from "@lantern/company-model";
import {
  ApplicationConfigurationSchema,
  SupportAcknowledgementActionRequestSchema,
  SupportEventEvidenceContentSchema,
  chatwootAcknowledgeCapability,
  chatwootAcknowledgePolicyRevision,
  chatwootAcknowledgeScope,
  chatwootProvider,
  supportEventEvidenceSource,
  chatwootWebhookSigningCapability,
  chatwootWebhookReadScope,
  type SupportAcknowledgementActionRequest,
  type WebsiteAcknowledgementContext,
} from "@lantern/contracts";
import {
  evaluateWebsiteAcknowledgement,
  websiteAcknowledgementIdempotencyKey,
  websiteAcknowledgementPolicySha256,
} from "@lantern/core";
import type { Sql, TransactionSql } from "postgres";
import { canonicalSha256 } from "./canonical-json.js";
import { insertCompanyEvent } from "./company-event-store.js";
import {
  ExternalActionApprovalStateError,
  findExternalActionByIdempotencyKeyInTransaction,
  lockExternalActionProposalKey,
  proposeExternalActionInTransaction,
  resolveExternalActionApprovalInTransaction,
} from "./external-action-store.js";
import { PostgresEvidenceStore } from "./evidence-store.js";
import { lockKill } from "./capability-autonomy-store.js";

const policy = {
  revision: chatwootAcknowledgePolicyRevision,
  capability: chatwootAcknowledgeCapability,
  scope: chatwootAcknowledgeScope,
  fixedText: "Thanks for your message. This is an automated acknowledgement.",
  maxAgeSeconds: 300,
  riskClass: 3,
} as const;
const policySha256 = websiteAcknowledgementPolicySha256;

type CandidateRow = {
  application_id: string;
  receipt_id: string;
  evidence_id: string;
  endpoint_id: string;
  endpoint_revision: number;
  connection_id: string;
  account_identity: string;
  external_account_id: string;
  external_endpoint_id: string;
  provider_conversation_id: string;
  provider_message_id: string;
  received_at: Date;
  occurred_at: Date | null;
  direction: string;
  is_private: boolean;
};

export type SupportAcknowledgementCandidate = {
  applicationId: string;
  receiptId: string;
  evidenceId: string;
  endpointId: string;
  endpointRevision: number;
  connectionId: string;
  accountIdentity: string;
  externalAccountId: string;
  inboxId: string;
  conversationId: string;
  messageId: string;
  receivedAt: string;
  occurredAt: string | null;
  sourceDirection: "incoming" | "outgoing" | "unknown";
  sourceIsPrivate: boolean;
};

export type SupportAcknowledgementGrant = {
  action: ExternalAction;
  replayed: boolean;
};

export class SupportAcknowledgementRefusedError extends Error {
  override readonly name = "SupportAcknowledgementRefusedError";
  constructor(readonly reason: string) {
    super("Automatic acknowledgement was refused by current policy");
  }
}

export class PostgresSupportAcknowledgementStore {
  constructor(private readonly sql: Sql) {}

  /** Gate even provider reads behind current local opt-in and source authorization. */
  async authorizeProviderRead(
    candidate: SupportAcknowledgementCandidate,
  ): Promise<{ secretRef: string; companyId: string } | null> {
    return this.sql.begin(async (tx) => {
      await lockKill(
        tx,
        candidate.applicationId,
        chatwootAcknowledgeCapability,
      );
      const [stop] = await tx<{ stopped: boolean }[]>`
        SELECT stopped FROM platform_emergency_stop WHERE singleton FOR SHARE
      `;
      const [company] = await tx<{ status: string }[]>`
SELECT status FROM companies
WHERE id = (SELECT company_id FROM applications WHERE id = ${candidate.applicationId})
FOR SHARE
`;
      const [app] = await tx<{ company_id: string; status: string }[]>`
        SELECT company_id::text, status FROM applications
         WHERE id = ${candidate.applicationId} FOR SHARE
      `;
      const [controls] = await tx<
        {
          external_actions_enabled: boolean;
          publishing_enabled: boolean;
        }[]
      >`
        SELECT external_actions_enabled, publishing_enabled FROM application_controls
         WHERE application_id = ${candidate.applicationId} FOR UPDATE
      `;
      const [kill] = await tx<{ killed: boolean }[]>`
        SELECT killed FROM capability_autonomy_kill_controls
         WHERE application_id = ${candidate.applicationId}
           AND capability = ${chatwootAcknowledgeCapability} FOR SHARE
      `;
      const [configRow] = await tx<{ configuration: unknown }[]>`
        SELECT configuration FROM application_configurations
         WHERE application_id = ${candidate.applicationId} FOR SHARE
      `;
      const configuration = ApplicationConfigurationSchema.safeParse(
        configRow?.configuration,
      );
      const automation = configuration.success
        ? configuration.data.supportAutomation
        : null;
      if (
        !stop ||
        stop.stopped ||
        company?.status !== "active" ||
        app?.status !== "active" ||
        !controls?.external_actions_enabled ||
        !controls.publishing_enabled ||
        kill?.killed ||
        !automation?.enabled ||
        !automation.endpointIds.includes(candidate.endpointId)
      )
        throw new SupportAcknowledgementRefusedError(
          "provider_read_not_authorized",
        );
      const [binding] = await tx<
        {
          secret_ref: string | null;
          connection_enabled: boolean;
          provider: string;
          scope: string;
          health_status: string;
          account_identity: string;
          capabilities: unknown;
          granted_scopes: unknown;
          endpoint_enabled: boolean;
          endpoint_revision: number;
          external_account_id: string;
          external_endpoint_id: string;
        }[]
      >`
        SELECT connection.secret_ref, connection.enabled AS connection_enabled,
               connection.provider, connection.scope, connection.health_status,
               connection.account_identity, connection.capabilities,
               connection.granted_scopes, endpoint.enabled AS endpoint_enabled,
               endpoint.revision AS endpoint_revision, endpoint.external_account_id,
               endpoint.external_endpoint_id
          FROM integration_connection_endpoints endpoint
          JOIN integration_connections connection
            ON connection.application_id = endpoint.application_id
           AND connection.id = endpoint.connection_id
           AND connection.company_id = endpoint.company_id
         WHERE endpoint.application_id = ${candidate.applicationId}
           AND endpoint.id = ${candidate.endpointId}
           AND endpoint.connection_id = ${candidate.connectionId}
         FOR SHARE OF endpoint, connection
      `;
      if (
        !binding?.secret_ref ||
        !binding.connection_enabled ||
        binding.provider !== chatwootProvider ||
        binding.scope !== "application" ||
        binding.health_status !== "healthy" ||
        binding.account_identity !== candidate.accountIdentity ||
        !binding.endpoint_enabled ||
        binding.endpoint_revision !== candidate.endpointRevision ||
        binding.external_account_id !== candidate.externalAccountId ||
        binding.external_endpoint_id !== candidate.inboxId ||
        !chatwootAccountMatches(
          candidate.accountIdentity,
          candidate.externalAccountId,
        ) ||
        !arrayContains(
          binding.capabilities,
          chatwootWebhookSigningCapability,
        ) ||
        !arrayContains(binding.capabilities, chatwootAcknowledgeCapability) ||
        !arrayContains(binding.granted_scopes, chatwootWebhookReadScope) ||
        !arrayContains(binding.granted_scopes, chatwootAcknowledgeScope)
      )
        throw new SupportAcknowledgementRefusedError("binding_changed");
      const [receipt] = await tx<{ valid: boolean }[]>`
        SELECT lifecycle = 'recorded' AND normalized_kind = 'message_created'
           AND evidence_id = ${candidate.evidenceId}::uuid
           AND endpoint_id = ${candidate.endpointId}::uuid
           AND endpoint_revision = ${candidate.endpointRevision}
           AND connection_id = ${candidate.connectionId}::uuid
           AND external_account_id = ${candidate.externalAccountId}
           AND external_endpoint_id = ${candidate.inboxId}
           AND provider_conversation_id = ${candidate.conversationId}
           AND provider_message_id = ${candidate.messageId}
           AND retention_deadline > clock_timestamp()
           AND received_at <= clock_timestamp()
           AND received_at >= clock_timestamp() - interval '5 minutes'
           AND occurred_at IS NOT NULL
           AND occurred_at <= clock_timestamp()
           AND occurred_at >= clock_timestamp() - interval '5 minutes' AS valid
          FROM support_event_receipts
         WHERE application_id = ${candidate.applicationId} AND id = ${candidate.receiptId}
           AND company_id = ${app.company_id}
      `;
      if (!receipt?.valid)
        throw new SupportAcknowledgementRefusedError("source_receipt_changed");
      const source = await new PostgresEvidenceStore(tx as unknown as Sql).get(
        candidate.applicationId,
        candidate.evidenceId,
      );
      const content = SupportEventEvidenceContentSchema.safeParse(
        source?.content,
      );
      if (
        source?.source !== supportEventEvidenceSource ||
        source.sensitivity === "restricted" ||
        !content.success ||
        content.data.direction !== "incoming" ||
        content.data.isPrivate ||
        content.data.contentState !== "redacted" ||
        content.data.priority === "high" ||
        content.data.priority === "urgent" ||
        content.data.labels.includes("lantern:needs-human") ||
        content.data.labels.includes("lantern:billing") ||
        content.data.endpointId !== candidate.endpointId ||
        content.data.endpointRevision !== candidate.endpointRevision ||
        content.data.providerConversationId !== candidate.conversationId ||
        content.data.providerMessageId !== candidate.messageId
      )
        throw new SupportAcknowledgementRefusedError("source_evidence_changed");
      return { secretRef: binding.secret_ref, companyId: app.company_id };
    });
  }

  async listCandidates(
    limit = 10,
  ): Promise<readonly SupportAcknowledgementCandidate[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 10)
      throw new RangeError(
        "Acknowledgement candidate limit must be from 1 to 10",
      );
    const rows = await this.sql<CandidateRow[]>`
      SELECT receipt.application_id::text, receipt.id::text AS receipt_id,
             receipt.evidence_id::text, endpoint.id::text AS endpoint_id,
             receipt.endpoint_revision, receipt.connection_id::text,
             connection.account_identity,
             receipt.external_account_id, receipt.external_endpoint_id,
             receipt.provider_conversation_id, receipt.provider_message_id,
             receipt.received_at, receipt.occurred_at,
             evidence.content #>> '{direction}' AS direction,
             (evidence.content #>> '{isPrivate}')::boolean AS is_private
        FROM support_event_receipts receipt
        JOIN integration_connection_endpoints endpoint
          ON endpoint.application_id = receipt.application_id
         AND endpoint.id = receipt.endpoint_id
        JOIN integration_connections connection
          ON connection.application_id = endpoint.application_id
         AND connection.id = endpoint.connection_id
        JOIN evidence_records evidence
          ON evidence.application_id = receipt.application_id
         AND evidence.id = receipt.evidence_id
       WHERE receipt.provider = ${chatwootProvider}
         AND receipt.lifecycle = 'recorded'
         AND receipt.normalized_kind = 'message_created'
         AND receipt.evidence_id IS NOT NULL
         AND receipt.provider_conversation_id IS NOT NULL
         AND receipt.provider_message_id IS NOT NULL
         AND receipt.retention_deadline > clock_timestamp()
         AND receipt.received_at > clock_timestamp() - interval '5 minutes'
         AND receipt.received_at <= clock_timestamp()
AND receipt.occurred_at > clock_timestamp() - interval '5 minutes'
         AND receipt.occurred_at <= clock_timestamp()
         AND endpoint.enabled
         AND endpoint.revision = receipt.endpoint_revision
         AND connection.enabled
         AND connection.provider = ${chatwootProvider}
         AND connection.scope = 'application'
AND connection.health_status = 'healthy'
AND connection.capabilities @> jsonb_build_array(${chatwootAcknowledgeCapability}::text)
AND connection.granted_scopes @> jsonb_build_array(${chatwootWebhookReadScope}::text)
AND connection.granted_scopes @> jsonb_build_array(${chatwootAcknowledgeScope}::text)
         AND evidence.source = ${supportEventEvidenceSource}
         AND evidence.sensitivity <> 'restricted'
         AND evidence.expires_at > clock_timestamp()
         AND evidence.content #>> '{provider}' = ${chatwootProvider}
         AND evidence.content #>> '{direction}' = 'incoming'
         AND evidence.content #>> '{isPrivate}' = 'false'
         AND evidence.content #>> '{contentState}' = 'redacted'
         AND evidence.content #>> '{endpointId}' = endpoint.id::text
         AND evidence.content #>> '{endpointRevision}' = receipt.endpoint_revision::text
         AND evidence.content #>> '{providerConversationId}' = receipt.provider_conversation_id
         AND evidence.content #>> '{providerMessageId}' = receipt.provider_message_id
         AND evidence.content #>> '{priority}' NOT IN ('high', 'urgent')
         AND NOT (evidence.content #> '{labels}' ?| ARRAY['lantern:needs-human', 'lantern:billing'])
         AND EXISTS (
           SELECT 1 FROM applications app
JOIN companies company ON company.id = app.company_id AND company.status = 'active'
           JOIN application_controls controls ON controls.application_id = app.id
           JOIN application_configurations config ON config.application_id = app.id
           WHERE app.id = receipt.application_id AND app.status = 'active'
             AND controls.external_actions_enabled AND controls.publishing_enabled
             AND config.configuration #>> '{supportAutomation,enabled}' = 'true'
             AND config.configuration #> '{supportAutomation,endpointIds}' @> jsonb_build_array(endpoint.id::text)
             AND (SELECT stopped FROM platform_emergency_stop WHERE singleton) IS FALSE
             AND NOT EXISTS (
               SELECT 1 FROM capability_autonomy_kill_controls killed
               WHERE killed.application_id = app.id
                 AND killed.capability = ${chatwootAcknowledgeCapability} AND killed.killed
             )
             AND (SELECT count(*) FROM external_actions daily
               WHERE daily.application_id = app.id
                 AND daily.action_type = ${chatwootAcknowledgeCapability}
                 AND daily.created_at >= clock_timestamp() - interval '24 hours'
             ) < COALESCE((config.configuration #>> '{supportAutomation,maxAcknowledgementsPerDay}')::integer, 20)
         )
         AND NOT EXISTS (
           SELECT 1 FROM external_actions action
            WHERE action.application_id = receipt.application_id
              AND action.action_type = ${chatwootAcknowledgeCapability}
              AND action.request ->> 'externalAccountId' = receipt.external_account_id
              AND action.request ->> 'inboxId' = receipt.external_endpoint_id
              AND action.request ->> 'conversationId' = receipt.provider_conversation_id
         )
       ORDER BY receipt.received_at DESC, receipt.id
       LIMIT ${limit}
    `;
    return rows.map((row) => ({
      applicationId: row.application_id,
      receiptId: row.receipt_id,
      evidenceId: row.evidence_id,
      endpointId: row.endpoint_id,
      endpointRevision: row.endpoint_revision,
      connectionId: row.connection_id,
      accountIdentity: row.account_identity,
      externalAccountId: row.external_account_id,
      inboxId: row.external_endpoint_id,
      conversationId: row.provider_conversation_id,
      messageId: row.provider_message_id,
      receivedAt: row.received_at.toISOString(),
      occurredAt: row.occurred_at?.toISOString() ?? null,
      sourceDirection: row.direction as "incoming" | "outgoing" | "unknown",
      sourceIsPrivate: row.is_private,
    }));
  }

  async grant(
    candidate: SupportAcknowledgementCandidate,
    context: WebsiteAcknowledgementContext,
  ): Promise<SupportAcknowledgementGrant | null> {
    return this.sql.begin(async (tx) => {
      const key = websiteAcknowledgementIdempotencyKey({
        applicationId: candidate.applicationId,
        accountIdentity: candidate.accountIdentity,
        inboxId: candidate.inboxId,
        conversationId: candidate.conversationId,
      });
      // Match kill-control/policy-writer ordering before any row locks.
      await lockKill(
        tx,
        candidate.applicationId,
        chatwootAcknowledgeCapability,
      );
      const [stop] = await tx<{ stopped: boolean }[]>`
        SELECT stopped FROM platform_emergency_stop WHERE singleton FOR SHARE
      `;
      if (!stop || stop.stopped)
        throw new SupportAcknowledgementRefusedError("platform_stopped");
      const [company] = await tx<{ status: string }[]>`
SELECT status FROM companies
WHERE id = (SELECT company_id FROM applications WHERE id = ${candidate.applicationId})
FOR SHARE
`;
      if (company?.status !== "active")
        throw new SupportAcknowledgementRefusedError("company_inactive");
      const [app] = await tx<{ company_id: string; status: string }[]>`
        SELECT company_id::text, status FROM applications
         WHERE id = ${candidate.applicationId} FOR SHARE
      `;
      if (app?.status !== "active")
        throw new SupportAcknowledgementRefusedError("application_inactive");
      const [controls] = await tx<
        {
          external_actions_enabled: boolean;
          publishing_enabled: boolean;
        }[]
      >`
        SELECT external_actions_enabled, publishing_enabled
          FROM application_controls WHERE application_id = ${candidate.applicationId} FOR UPDATE
      `;
      if (!controls?.external_actions_enabled || !controls.publishing_enabled)
        throw new SupportAcknowledgementRefusedError(
          "application_controls_disabled",
        );
      const [kill] = await tx<{ killed: boolean }[]>`
        SELECT killed FROM capability_autonomy_kill_controls
         WHERE application_id = ${candidate.applicationId}
           AND capability = ${chatwootAcknowledgeCapability} FOR SHARE
      `;
      if (kill?.killed)
        throw new SupportAcknowledgementRefusedError("capability_killed");
      const [configuration] = await tx<{ configuration: unknown }[]>`
        SELECT configuration FROM application_configurations
         WHERE application_id = ${candidate.applicationId} FOR SHARE
      `;
      const parsedConfiguration = ApplicationConfigurationSchema.safeParse(
        configuration?.configuration,
      );
      if (!parsedConfiguration.success)
        throw new SupportAcknowledgementRefusedError("configuration_invalid");
      const automation = parsedConfiguration.data.supportAutomation;
      if (
        !automation.enabled ||
        !automation.endpointIds.includes(candidate.endpointId)
      )
        throw new SupportAcknowledgementRefusedError(
          "automation_not_enabled_for_endpoint",
        );

      const [binding] = await tx<
        {
          company_id: string;
          endpoint_revision: number;
          endpoint_enabled: boolean;
          endpoint_account: string;
          inbox_id: string;
          connection_enabled: boolean;
          provider: string;
          scope: string;
          health_status: string;
          account_identity: string;
          secret_ref: string | null;
          capabilities: unknown;
          granted_scopes: unknown;
        }[]
      >`
        SELECT endpoint.company_id::text, endpoint.revision AS endpoint_revision,
               endpoint.enabled AS endpoint_enabled,
               endpoint.external_account_id AS endpoint_account,
               endpoint.external_endpoint_id AS inbox_id,
               connection.enabled AS connection_enabled, connection.provider,
               connection.scope, connection.health_status,
               connection.account_identity, connection.secret_ref,
               connection.capabilities, connection.granted_scopes
          FROM integration_connection_endpoints endpoint
          JOIN integration_connections connection
            ON connection.application_id = endpoint.application_id
           AND connection.id = endpoint.connection_id
           AND connection.company_id = endpoint.company_id
         WHERE endpoint.application_id = ${candidate.applicationId}
           AND endpoint.id = ${candidate.endpointId}
           AND endpoint.connection_id = ${candidate.connectionId}
         FOR SHARE OF endpoint, connection
      `;
      if (
        binding?.company_id !== app.company_id ||
        !binding.endpoint_enabled ||
        binding.endpoint_revision !== candidate.endpointRevision ||
        binding.endpoint_account !== candidate.externalAccountId ||
        binding.inbox_id !== candidate.inboxId ||
        !chatwootAccountMatches(
          candidate.accountIdentity,
          candidate.externalAccountId,
        ) ||
        !binding.connection_enabled ||
        binding.provider !== chatwootProvider ||
        binding.scope !== "application" ||
        binding.health_status !== "healthy" ||
        binding.account_identity !== candidate.accountIdentity ||
        !binding.secret_ref ||
        !arrayContains(
          binding.capabilities,
          chatwootWebhookSigningCapability,
        ) ||
        !arrayContains(binding.capabilities, chatwootAcknowledgeCapability) ||
        !arrayContains(binding.granted_scopes, chatwootWebhookReadScope) ||
        !arrayContains(binding.granted_scopes, chatwootAcknowledgeScope)
      )
        throw new SupportAcknowledgementRefusedError("binding_changed");

      const [receipt] = await tx<
        {
          company_id: string;
          endpoint_id: string;
          endpoint_revision: number;
          connection_id: string;
          external_account_id: string;
          external_endpoint_id: string;
          provider_conversation_id: string | null;
          provider_message_id: string | null;
          occurred_at: Date | null;
          received_at: Date;
          retention_deadline: Date;
          lifecycle: string;
          normalized_kind: string;
          evidence_id: string | null;
        }[]
      >`
        SELECT company_id::text, endpoint_id::text, endpoint_revision,
               connection_id::text, external_account_id, external_endpoint_id,
               provider_conversation_id, provider_message_id, occurred_at,
               received_at, retention_deadline, lifecycle, normalized_kind,
               evidence_id::text
          FROM support_event_receipts
         WHERE application_id = ${candidate.applicationId} AND id = ${candidate.receiptId}
         FOR SHARE
      `;
      if (
        receipt?.company_id !== app.company_id ||
        receipt.lifecycle !== "recorded" ||
        receipt.normalized_kind !== "message_created" ||
        receipt.endpoint_id !== candidate.endpointId ||
        receipt.endpoint_revision !== candidate.endpointRevision ||
        receipt.connection_id !== candidate.connectionId ||
        receipt.external_account_id !== candidate.externalAccountId ||
        receipt.external_endpoint_id !== candidate.inboxId ||
        receipt.provider_conversation_id !== candidate.conversationId ||
        receipt.provider_message_id !== candidate.messageId ||
        receipt.evidence_id !== candidate.evidenceId
      )
        throw new SupportAcknowledgementRefusedError("source_receipt_changed");
      const [clock] = await tx<
        { now: Date }[]
      >`SELECT clock_timestamp() AS now`;
      if (!clock) throw new Error("Acknowledgement policy clock unavailable");
      if (receipt.retention_deadline <= clock.now)
        throw new SupportAcknowledgementRefusedError("source_receipt_expired");
      const source = await new PostgresEvidenceStore(tx as unknown as Sql).get(
        candidate.applicationId,
        candidate.evidenceId,
      );
      const sourceContent = SupportEventEvidenceContentSchema.safeParse(
        source?.content,
      );
      if (
        source?.source !== supportEventEvidenceSource ||
        !sourceContent.success ||
        sourceContent.data.endpointId !== candidate.endpointId ||
        sourceContent.data.endpointRevision !== candidate.endpointRevision ||
        sourceContent.data.providerConversationId !==
          candidate.conversationId ||
        sourceContent.data.providerMessageId !== candidate.messageId
      )
        throw new SupportAcknowledgementRefusedError("source_evidence_changed");
      const eligibility = evaluateWebsiteAcknowledgement({
        context,
        source: {
          messageId: candidate.messageId,
          direction: sourceContent.data.direction,
          isPrivate: sourceContent.data.isPrivate,
          priority: sourceContent.data.priority,
          labels: sourceContent.data.labels,
          receivedAt: receipt.received_at.toISOString(),
          occurredAt: receipt.occurred_at?.toISOString() ?? null,
        },
        now: clock.now.toISOString(),
      });
      if (!eligibility.eligible)
        throw new SupportAcknowledgementRefusedError(eligibility.reason);

      await lockExternalActionProposalKey(
        tx,
        candidate.applicationId,
        chatwootAcknowledgeCapability,
        key,
      );
      const existing = await findExternalActionByIdempotencyKeyInTransaction(
        tx,
        candidate.applicationId,
        chatwootAcknowledgeCapability,
        key,
      );
      if (existing) return { action: existing, replayed: true };
      const [count] = await tx<{ count: number }[]>`
        SELECT count(*)::int AS count FROM external_actions
         WHERE application_id = ${candidate.applicationId}
           AND action_type = ${chatwootAcknowledgeCapability}
           AND created_at >= clock_timestamp() - interval '24 hours'
      `;
      if (
        (count?.count ?? automation.maxAcknowledgementsPerDay) >=
        automation.maxAcknowledgementsPerDay
      )
        throw new SupportAcknowledgementRefusedError("daily_ceiling_reached");

      const configSha256 = canonicalSha256(automation);
      const frozenContext =
        SupportAcknowledgementActionRequestSchema.shape.context.parse(context);
      const actionId = randomUUID();
      const approvalId = randomUUID();
      const createdAt = clock.now.toISOString();
      const contextSha256 = canonicalSha256(frozenContext);
      const request = SupportAcknowledgementActionRequestSchema.parse({
        applicationId: candidate.applicationId,
        connectionId: candidate.connectionId,
        endpointId: candidate.endpointId,
        externalAccountId: candidate.externalAccountId,
        receiptId: candidate.receiptId,
        evidenceId: candidate.evidenceId,
        accountIdentity: candidate.accountIdentity,
        inboxId: candidate.inboxId,
        conversationId: candidate.conversationId,
        messageId: candidate.messageId,
        idempotencyKey: key,
        context: frozenContext,
        provider: chatwootProvider,
        apiRevision: "4.17.1",
        policyRevision: chatwootAcknowledgePolicyRevision,
        endpointRevision: candidate.endpointRevision,
        configurationSha256: configSha256,
        policySha256,
        contextSha256,
        content: policy.fixedText,
      });
      const rawAction: ExternalAction = parseCompanyDefinition(
        "ExternalAction",
        {
          id: actionId,
          type: "external_action",
          schemaVersion: "1.0.0",
          companyId: app.company_id,
          applicationId: candidate.applicationId,
          createdAt,
          createdBy: { kind: "service", id: "support-acknowledgement-policy" },
          traceId: randomUUID(),
          causationId: candidate.evidenceId,
          correlationId: candidate.receiptId,
          provenance: [
            {
              kind: "upstream",
              source: "chatwoot_webhook",
              observedAt: receipt.received_at.toISOString(),
              contentSha256: source.contentSha256,
              revision: chatwootAcknowledgePolicyRevision,
            },
          ],
          runId: null,
          capability: chatwootAcknowledgeCapability,
          riskClass: 3,
          status: "pending_approval",
          request,
          requestSha256: canonicalSha256(request),
          idempotencyKey: key,
          approvalId,
          providerReference: null,
        },
      );
      const pending = await proposeExternalActionInTransaction(tx, rawAction);
      if (pending.status !== "pending_approval" || !pending.approvalId)
        throw new ExternalActionApprovalStateError(
          "Acknowledgement proposal did not create a pending approval",
        );
      const [locked] = await tx<
        {
          id: string;
          company_id: string;
          application_id: string;
          run_id: string | null;
          approval_id: string | null;
          action_type: string;
          risk_class: number;
          request: unknown;
          idempotency_key: string;
          request_sha256: string;
          status: ExternalAction["status"];
          created_at: Date;
          trace_id: string;
          causation_id: string | null;
          correlation_id: string | null;
          provenance: ExternalAction["provenance"];
          created_by_kind: ExternalAction["createdBy"]["kind"];
          created_by_id: string;
          provider_reference: string | null;
        }[]
      >`
        SELECT id, company_id, application_id, run_id, approval_id, action_type, risk_class,
               request, idempotency_key, request_sha256, status, created_at, trace_id,
               causation_id, correlation_id, provenance, created_by_kind, created_by_id,
               provider_reference FROM external_actions
         WHERE application_id = ${candidate.applicationId} AND id = ${pending.id} FOR UPDATE
      `;
      if (!locked)
        throw new Error("Acknowledgement action disappeared before approval");
      const approved = await resolveExternalActionApprovalInTransaction(
        tx,
        mapLockedAction(locked),
        "approved",
        "support-acknowledgement-policy",
        `website-ack-v1 config=${configSha256} policy=${policySha256} source=${canonicalSha256({ receiptId: candidate.receiptId, evidenceId: candidate.evidenceId })} request=${pending.requestSha256}`,
        async (sameTransaction, resolved) =>
          insertAcknowledgementPolicyEvent(
            sameTransaction,
            app.company_id,
            candidate,
            resolved.id,
            configSha256,
            policySha256,
            pending.requestSha256,
            createdAt,
          ),
      );
      return { action: approved, replayed: false };
    });
  }

  /** Revalidates an approved automatic action under current safety locks before secret access. */
  async authorizeDispatch(
    actionId: string,
    rawRequest: SupportAcknowledgementActionRequest,
  ): Promise<{
    secretRef: string;
    accountIdentity: string;
    inboxId: string;
  } | null> {
    const request = SupportAcknowledgementActionRequestSchema.parse(rawRequest);
    return this.sql.begin(async (tx) => {
      await lockKill(tx, request.applicationId, chatwootAcknowledgeCapability);
      const [stop] = await tx<{ stopped: boolean }[]>`
        SELECT stopped FROM platform_emergency_stop WHERE singleton FOR SHARE
      `;
      if (!stop || stop.stopped)
        throw new SupportAcknowledgementRefusedError("platform_stopped");
      const [company] = await tx<{ status: string }[]>`
SELECT status FROM companies
WHERE id = (SELECT company_id FROM applications WHERE id = ${request.applicationId})
FOR SHARE
`;
      if (company?.status !== "active")
        throw new SupportAcknowledgementRefusedError("company_inactive");
      const [app] = await tx<{ company_id: string; status: string }[]>`
        SELECT company_id::text, status FROM applications WHERE id = ${request.applicationId} FOR SHARE
      `;
      if (app?.status !== "active")
        throw new SupportAcknowledgementRefusedError("application_inactive");
      const [controls] = await tx<
        { external_actions_enabled: boolean; publishing_enabled: boolean }[]
      >`
        SELECT external_actions_enabled, publishing_enabled FROM application_controls
         WHERE application_id = ${request.applicationId} FOR UPDATE
      `;
      if (!controls?.external_actions_enabled || !controls.publishing_enabled)
        throw new SupportAcknowledgementRefusedError(
          "application_controls_disabled",
        );
      const [kill] = await tx<{ killed: boolean }[]>`
        SELECT killed FROM capability_autonomy_kill_controls
         WHERE application_id = ${request.applicationId} AND capability = ${chatwootAcknowledgeCapability} FOR SHARE
      `;
      if (kill?.killed)
        throw new SupportAcknowledgementRefusedError("capability_killed");
      const [configRow] = await tx<{ configuration: unknown }[]>`
        SELECT configuration FROM application_configurations WHERE application_id = ${request.applicationId} FOR SHARE
      `;
      const config = ApplicationConfigurationSchema.safeParse(
        configRow?.configuration,
      );
      const automation = config.success ? config.data.supportAutomation : null;
      if (
        !automation?.enabled ||
        !automation.endpointIds.includes(request.endpointId) ||
        canonicalSha256(automation) !== request.configurationSha256 ||
        request.policySha256 !== policySha256
      )
        throw new SupportAcknowledgementRefusedError(
          "configuration_or_policy_changed",
        );
      const [binding] = await tx<
        {
          endpoint_enabled: boolean;
          endpoint_revision: number;
          endpoint_account: string;
          inbox_id: string;
          connection_enabled: boolean;
          provider: string;
          scope: string;
          health_status: string;
          account_identity: string;
          secret_ref: string | null;
          capabilities: unknown;
          granted_scopes: unknown;
        }[]
      >`
        SELECT endpoint.enabled AS endpoint_enabled, endpoint.revision AS endpoint_revision,
               endpoint.external_account_id AS endpoint_account, endpoint.external_endpoint_id AS inbox_id,
               connection.enabled AS connection_enabled, connection.provider, connection.scope,
               connection.health_status, connection.account_identity, connection.secret_ref,
               connection.capabilities, connection.granted_scopes
          FROM integration_connection_endpoints endpoint
          JOIN integration_connections connection
            ON connection.application_id = endpoint.application_id
           AND connection.id = endpoint.connection_id AND connection.company_id = endpoint.company_id
         WHERE endpoint.application_id = ${request.applicationId}
           AND endpoint.id = ${request.endpointId} AND endpoint.connection_id = ${request.connectionId}
         FOR SHARE OF endpoint, connection
      `;
      if (
        !binding?.secret_ref ||
        !binding.endpoint_enabled ||
        binding.endpoint_revision !== request.endpointRevision ||
        binding.endpoint_account !== request.externalAccountId ||
        binding.inbox_id !== request.inboxId ||
        !binding.connection_enabled ||
        binding.provider !== chatwootProvider ||
        binding.scope !== "application" ||
        binding.health_status !== "healthy" ||
        binding.account_identity !== request.accountIdentity ||
        !chatwootAccountMatches(
          binding.account_identity,
          request.externalAccountId,
        ) ||
        !arrayContains(
          binding.capabilities,
          chatwootWebhookSigningCapability,
        ) ||
        !arrayContains(binding.capabilities, chatwootAcknowledgeCapability) ||
        !arrayContains(binding.granted_scopes, chatwootWebhookReadScope) ||
        !arrayContains(binding.granted_scopes, chatwootAcknowledgeScope)
      )
        throw new SupportAcknowledgementRefusedError("binding_changed");
      const [receipt] = await tx<
        {
          company_id: string;
          endpoint_id: string;
          endpoint_revision: number;
          connection_id: string;
          external_account_id: string;
          external_endpoint_id: string;
          provider_conversation_id: string;
          provider_message_id: string;
          lifecycle: string;
          normalized_kind: string;
          evidence_id: string;
          received_at: Date;
          occurred_at: Date | null;
          retention_deadline: Date;
        }[]
      >`
        SELECT company_id::text, endpoint_id::text, endpoint_revision, connection_id::text,
               external_account_id, external_endpoint_id, provider_conversation_id, provider_message_id,
               lifecycle, normalized_kind, evidence_id::text, received_at, occurred_at, retention_deadline
          FROM support_event_receipts
         WHERE application_id = ${request.applicationId} AND id = ${request.receiptId}
         FOR SHARE
      `;
      const [clock] = await tx<
        { now: Date }[]
      >`SELECT clock_timestamp() AS now`;
      if (
        !receipt ||
        !clock ||
        receipt.company_id !== app.company_id ||
        receipt.endpoint_id !== request.endpointId ||
        receipt.endpoint_revision !== request.endpointRevision ||
        receipt.connection_id !== request.connectionId ||
        receipt.external_account_id !== request.externalAccountId ||
        receipt.external_endpoint_id !== request.inboxId ||
        receipt.provider_conversation_id !== request.conversationId ||
        receipt.provider_message_id !== request.messageId ||
        receipt.evidence_id !== request.evidenceId ||
        receipt.lifecycle !== "recorded" ||
        receipt.normalized_kind !== "message_created" ||
        receipt.retention_deadline <= clock.now ||
        receipt.received_at > clock.now ||
        receipt.occurred_at === null ||
        receipt.occurred_at > clock.now ||
        clock.now.getTime() - receipt.received_at.getTime() >
          policy.maxAgeSeconds * 1_000 ||
        clock.now.getTime() - receipt.occurred_at.getTime() >
          policy.maxAgeSeconds * 1_000
      )
        throw new SupportAcknowledgementRefusedError(
          "source_receipt_changed_or_expired",
        );
      const source = await new PostgresEvidenceStore(tx as unknown as Sql).get(
        request.applicationId,
        request.evidenceId,
      );
      const sourceContent = SupportEventEvidenceContentSchema.safeParse(
        source?.content,
      );
      if (
        source?.source !== supportEventEvidenceSource ||
        source.sensitivity === "restricted" ||
        !sourceContent.success ||
        sourceContent.data.endpointId !== request.endpointId ||
        sourceContent.data.endpointRevision !== request.endpointRevision ||
        sourceContent.data.providerConversationId !== request.conversationId ||
        sourceContent.data.providerMessageId !== request.messageId ||
        sourceContent.data.direction !== "incoming" ||
        sourceContent.data.isPrivate ||
        sourceContent.data.contentState !== "redacted" ||
        sourceContent.data.priority === "high" ||
        sourceContent.data.priority === "urgent" ||
        sourceContent.data.labels.includes("lantern:needs-human") ||
        sourceContent.data.labels.includes("lantern:billing")
      )
        throw new SupportAcknowledgementRefusedError("source_evidence_changed");
      const eligibility = evaluateWebsiteAcknowledgement({
        context: request.context,
        source: {
          messageId: request.messageId,
          direction: sourceContent.data.direction,
          isPrivate: sourceContent.data.isPrivate,
          priority: sourceContent.data.priority,
          labels: sourceContent.data.labels,
          receivedAt: receipt.received_at.toISOString(),
          occurredAt: receipt.occurred_at.toISOString(),
        },
        now: clock.now.toISOString(),
      });
      if (
        !eligibility.eligible ||
        canonicalSha256(request.context) !== request.contextSha256
      )
        throw new SupportAcknowledgementRefusedError(
          "source_or_context_no_longer_eligible",
        );
      const expectedIdempotencyKey = websiteAcknowledgementIdempotencyKey({
        applicationId: request.applicationId,
        accountIdentity: request.accountIdentity,
        inboxId: request.inboxId,
        conversationId: request.conversationId,
      });
      if (request.idempotencyKey !== expectedIdempotencyKey)
        throw new SupportAcknowledgementRefusedError("idempotency_key_changed");
      const requestSha256 = canonicalSha256(request);
      const [approval] = await tx<
        {
          action_type: string;
          status: string;
          risk_class: number;
          request_sha256: string;
          approved_request_sha256: string | null;
          action_status: string;
          action_request_sha256: string;
          created_by_kind: string;
          created_by_id: string;
          resolved_by: string | null;
          reason: string | null;
        }[]
      >`
         SELECT action.action_type, approval.status, action.risk_class, approval.request_sha256,
               action.approved_request_sha256, action.status AS action_status,
         action.request_sha256 AS action_request_sha256, action.created_by_kind,
         action.created_by_id, approval.resolved_by, approval.reason
          FROM external_actions action
          JOIN external_action_approvals approval ON approval.application_id = action.application_id
           AND approval.external_action_id = action.id AND approval.id = action.approval_id
         WHERE action.application_id = ${request.applicationId} AND action.id = ${actionId}
         FOR UPDATE OF action, approval
      `;
      const sourceSha256 = canonicalSha256({
        receiptId: request.receiptId,
        evidenceId: request.evidenceId,
      });
      const expectedApprovalReason = `website-ack-v1 config=${request.configurationSha256} policy=${policySha256} source=${sourceSha256} request=${requestSha256}`;
      if (
        approval?.action_type !== chatwootAcknowledgeCapability ||
        approval.status !== "approved" ||
        approval.risk_class !== policy.riskClass ||
        approval.action_status !== "executing" ||
        approval.action_request_sha256 !== requestSha256 ||
        approval.request_sha256 !== requestSha256 ||
        approval.approved_request_sha256 !== requestSha256 ||
        approval.resolved_by !== "support-acknowledgement-policy" ||
        approval.reason !== expectedApprovalReason ||
        approval.created_by_kind !== "service" ||
        approval.created_by_id !== "support-acknowledgement-policy"
      )
        throw new SupportAcknowledgementRefusedError("policy_approval_changed");
      return {
        secretRef: binding.secret_ref,
        accountIdentity: binding.account_identity,
        inboxId: binding.inbox_id,
      };
    });
  }
}

function arrayContains(value: unknown, expected: string): boolean {
  return Array.isArray(value) && value.includes(expected);
}

function chatwootAccountMatches(
  accountIdentity: string,
  externalAccountId: string,
): boolean {
  try {
    const url = new URL(accountIdentity);
    return url.pathname
      .replace(/\/$/, "")
      .endsWith(`/accounts/${externalAccountId}`);
  } catch {
    return false;
  }
}

function mapLockedAction(row: {
  id: string;
  company_id: string;
  application_id: string;
  run_id: string | null;
  approval_id: string | null;
  action_type: string;
  risk_class: number;
  request: unknown;
  idempotency_key: string;
  request_sha256: string;
  status: ExternalAction["status"];
  created_at: Date;
  trace_id: string;
  causation_id: string | null;
  correlation_id: string | null;
  provenance: ExternalAction["provenance"];
  created_by_kind: ExternalAction["createdBy"]["kind"];
  created_by_id: string;
  provider_reference: string | null;
}): ExternalAction {
  return parseCompanyDefinition("ExternalAction", {
    id: row.id,
    type: "external_action",
    schemaVersion: "1.0.0",
    companyId: row.company_id,
    applicationId: row.application_id,
    runId: row.run_id,
    approvalId: row.approval_id,
    capability: row.action_type,
    riskClass: row.risk_class,
    request: row.request,
    idempotencyKey: row.idempotency_key,
    requestSha256: row.request_sha256,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    traceId: row.trace_id,
    causationId: row.causation_id,
    correlationId: row.correlation_id,
    provenance: row.provenance,
    createdBy: { kind: row.created_by_kind, id: row.created_by_id },
    providerReference: row.provider_reference,
  });
}

async function insertAcknowledgementPolicyEvent(
  tx: TransactionSql,
  companyId: string,
  candidate: SupportAcknowledgementCandidate,
  actionId: string,
  configSha256: string,
  policyDigest: string,
  requestSha256: string,
  occurredAt: string,
): Promise<void> {
  await insertCompanyEvent(tx, {
    companyId,
    applicationId: candidate.applicationId,
    runId: null,
    eventType: "support.acknowledgement.approved",
    aggregateType: "external_action",
    aggregateId: actionId,
    idempotencyKey: `${actionId}:support-policy-approved`,
    payload: {
      capability: chatwootAcknowledgeCapability,
      policyRevision: chatwootAcknowledgePolicyRevision,
      configSha256,
      policySha256: policyDigest,
      receiptId: candidate.receiptId,
      evidenceId: candidate.evidenceId,
      requestSha256,
    },
    occurredAt,
  });
}
