import { randomUUID } from "node:crypto";
import {
  parseCompanyDefinition,
  type ExternalAction,
} from "@lantern/company-model";
import {
  ApplicationIdSchema,
  ChatwootAccountIdentitySchema,
  chatwootHumanAssistApiRevision,
  chatwootHumanAssistCapability,
  chatwootHumanAssistScope,
  chatwootProvider,
  SupportHumanAssistActionRequestSchema,
  SupportHumanAssistProposalInputSchema,
  type OperatorApplication,
  type SupportHumanAssistProposalInput,
} from "@lantern/contracts";
import {
  ApplicationNotFoundError,
  IntegrationConnectionNotFoundError,
  IntegrationConnectionStateError,
  canonicalSha256,
  type ApplicationStore,
  type IntegrationConnectionStore,
  type PostgresEvidenceStore,
  type SupportEventStore,
} from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import {
  ChatwootSupportActions,
  digestSupportActionState,
} from "@lantern/adapters";
import type { ExternalActionCommandStore } from "./operator-command-types.js";
import {
  findExternalActionReplay,
  proposeAndAuditExternalAction,
} from "./external-action-proposal.js";

export class SupportHumanAssistCommandService {
  constructor(
    private readonly applications: ApplicationStore,
    private readonly externalActions: ExternalActionCommandStore,
    private readonly audit: AuditRecorder,
    private readonly integrationConnections: IntegrationConnectionStore,
    private readonly supportEvents: SupportEventStore,
    private readonly evidence: Pick<PostgresEvidenceStore, "get">,
    private readonly options: {
      chatwootAllowedHosts: readonly string[];
      chatwootTimeoutMs: number;
      loadSecret: (secretRef: string) => string;
      fetchImplementation?: typeof fetch;
    },
  ) {}

  async propose(
    rawApplicationId: string,
    rawInput: SupportHumanAssistProposalInput,
    actorId: string,
  ): Promise<ExternalAction> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input = SupportHumanAssistProposalInputSchema.parse(rawInput);
    if (input.applicationId !== applicationId) {
      throw new IntegrationConnectionStateError(
        "Support action application does not match the command",
      );
    }
    const idempotencyKey = `support-human-assist:${input.idempotencyKey}`;
    const existing = await findExternalActionReplay({
      externalActions: this.externalActions,
      applicationId,
      capability: chatwootHumanAssistCapability,
      idempotencyKey,
      isSameRequest: (candidate) => sameCallerRequest(candidate, input),
    });
    if (existing) return existing;

    const [application, connection, companyId, endpoints] = await Promise.all([
      this.requireApplication(applicationId),
      this.integrationConnections.get(applicationId, input.connectionId),
      this.applications.companyId(applicationId),
      this.supportEvents.listEndpoints(applicationId, input.connectionId),
    ]);
    if (!connection) {
      throw new IntegrationConnectionNotFoundError(
        "Integration connection not found",
      );
    }
    const endpoint = endpoints.find(
      (candidate) => candidate.id === input.endpointId,
    );
    if (
      endpoint?.applicationId !== applicationId ||
      endpoint.connectionId !== connection.id
    ) {
      throw new IntegrationConnectionNotFoundError(
        "Support endpoint not found",
      );
    }
    const accountIdentity = ChatwootAccountIdentitySchema.safeParse(
      connection.accountIdentity,
    );
    const accountMatches =
      accountIdentity.success &&
      accountIdentity.data.endsWith(`/accounts/${endpoint.externalAccountId}`);
    if (
      application.status !== "active" ||
      !application.controls.externalActionsEnabled ||
      !companyId ||
      connection.companyId !== companyId ||
      connection.applicationId !== applicationId ||
      connection.provider !== chatwootProvider ||
      connection.scope !== "application" ||
      !connection.enabled ||
      connection.health.status !== "healthy" ||
      !connection.secretRef ||
      !connection.capabilities.includes(chatwootHumanAssistCapability) ||
      !connection.grantedScopes.includes(chatwootHumanAssistScope) ||
      endpoint.provider !== chatwootProvider ||
      !endpoint.enabled ||
      !accountMatches
    ) {
      throw new IntegrationConnectionStateError(
        "Connection cannot perform Chatwoot human-assist actions for this application",
      );
    }
    const evidenceIds = [...input.evidenceIds].sort();
    const evidenceRecords = await Promise.all(
      evidenceIds.map((evidenceId) =>
        this.evidence.get(applicationId, evidenceId),
      ),
    );
    if (
      evidenceRecords.some((record) => record?.applicationId !== applicationId)
    ) {
      throw new IntegrationConnectionStateError(
        "Evidence does not belong to this application",
      );
    }

    const token = this.options.loadSecret(connection.secretRef);
    const client = new ChatwootSupportActions(
      accountIdentity.data,
      token,
      this.options.chatwootAllowedHosts,
      this.options.chatwootTimeoutMs,
      endpoint.externalEndpointId,
      this.options.fetchImplementation,
    );
    const providerState = await client.readConversation(
      input.externalConversationId,
    );
    if (providerState.inboxId !== endpoint.externalEndpointId) {
      throw new IntegrationConnectionStateError(
        "Chatwoot conversation does not belong to the configured inbox",
      );
    }
    const request = SupportHumanAssistActionRequestSchema.parse({
      provider: chatwootProvider,
      apiRevision: chatwootHumanAssistApiRevision,
      operation: input.action.operation,
      applicationId,
      connectionId: connection.id,
      endpointId: endpoint.id,
      accountIdentity: accountIdentity.data,
      externalAccountId: endpoint.externalAccountId,
      externalInboxId: endpoint.externalEndpointId,
      externalConversationId: input.externalConversationId,
      idempotencyKey: input.idempotencyKey,
      evidenceIds,
      providerState,
      providerStateSha256: digestSupportActionState(providerState),
      action: input.action,
    });
    const frozenSha256 = canonicalSha256(request);
    const now = new Date().toISOString();
    const action = parseCompanyDefinition<ExternalAction>("ExternalAction", {
      id: randomUUID(),
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId: connection.companyId,
      applicationId,
      createdAt: now,
      createdBy: { kind: "human", id: actorId },
      traceId: randomUUID(),
      causationId: null,
      correlationId: null,
      provenance: [
        {
          kind: "human",
          source: "payload-dashboard",
          observedAt: now,
          contentSha256: frozenSha256,
        },
      ],
      runId: null,
      capability: chatwootHumanAssistCapability,
      riskClass: 2,
      status: "pending_approval",
      request,
      requestSha256: frozenSha256,
      idempotencyKey,
      approvalId: randomUUID(),
      providerReference: null,
    });
    return proposeAndAuditExternalAction({
      externalActions: this.externalActions,
      audit: this.audit,
      action,
      auditEventType: "support.human_assist.proposed",
      auditMessage: "Chatwoot human-assist action proposed",
      companyId: connection.companyId,
      applicationId,
      actorId,
      auditMetadata: (stored) => ({
        actionId: stored.id,
        approvalId: stored.approvalId,
        connectionId: connection.id,
        endpointId: endpoint.id,
        externalConversationId: input.externalConversationId,
        operation: input.action.operation,
        evidenceIds,
        idempotencyKey: input.idempotencyKey,
        requestSha256: stored.requestSha256,
        providerStateSha256: request.providerStateSha256,
      }),
    });
  }

  private async requireApplication(
    applicationId: string,
  ): Promise<OperatorApplication> {
    const application = (await this.applications.list()).find(
      (candidate) => candidate.id === applicationId,
    );
    if (!application) {
      throw new ApplicationNotFoundError(
        `Application ${applicationId} not found`,
      );
    }
    return application;
  }
}

function sameCallerRequest(
  candidate: ExternalAction,
  input: SupportHumanAssistProposalInput,
): boolean {
  const parsed = SupportHumanAssistActionRequestSchema.safeParse(
    candidate.request,
  );
  if (!parsed.success) return false;
  return (
    parsed.data.applicationId === input.applicationId &&
    parsed.data.connectionId === input.connectionId &&
    parsed.data.endpointId === input.endpointId &&
    parsed.data.externalConversationId === input.externalConversationId &&
    parsed.data.idempotencyKey === input.idempotencyKey &&
    JSON.stringify(parsed.data.evidenceIds) ===
      JSON.stringify([...input.evidenceIds].sort()) &&
    JSON.stringify(parsed.data.action) === JSON.stringify(input.action)
  );
}
