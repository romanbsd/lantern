import { createHash, randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import {
  chatwootAcknowledgeCapability,
  chatwootAcknowledgeScope,
  chatwootConversationReadCapability,
  chatwootConversationsReadScope,
  chatwootProvider,
  chatwootWebhookReadScope,
  chatwootWebhookSignatureScheme,
  chatwootWebhookSigningCapability,
  type NormalizedSupportEvent,
  type WebsiteAcknowledgementContext,
} from "@lantern/contracts";
import { type SupportAcknowledgementCandidate } from "../src/support-acknowledgement-store.js";
import { PostgresSupportEventStore } from "../src/support-event-store.js";

export type SupportAcknowledgementFixtureOptions = {
  companyId?: string;
  enabled?: boolean;
  maxAcknowledgementsPerDay?: number;
  inboxId?: string;
  conversationId?: string;
  messageId?: string;
  direction?: NormalizedSupportEvent["direction"];
  isPrivate?: boolean;
  priority?: NormalizedSupportEvent["priority"];
  labels?: string[];
  receivedAt?: string;
};

export type SupportAcknowledgementFixture = {
  companyId: string;
  applicationId: string;
  connectionId: string;
  endpointId: string;
  receiptId: string;
  evidenceId: string;
  candidate: SupportAcknowledgementCandidate;
  context: WebsiteAcknowledgementContext;
};

// Endpoint account/inbox uniqueness spans applications. Keep all48random bits
// from the fixture suffix while remaining below JavaScript's safe integer limit.
export function supportAcknowledgementFixtureInboxId(suffix: string): string {
  return String(100 + Number.parseInt(suffix, 16));
}

/** Creates a real opt-in application and retained confidential evidence through the webhook producer. */
export async function seedSupportAcknowledgementFixture(
  sql: Sql,
  options: SupportAcknowledgementFixtureOptions = {},
): Promise<SupportAcknowledgementFixture> {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
  const companyId = options.companyId ?? randomUUID();
  const applicationId = randomUUID();
  const connectionId = randomUUID();
  const inboxId =
    options.inboxId ?? supportAcknowledgementFixtureInboxId(suffix);
  const conversationId =
    options.conversationId ??
    String(200 + Number.parseInt(suffix.slice(3, 6), 16));
  const messageId =
    options.messageId ?? String(300 + Number.parseInt(suffix.slice(6, 9), 16));
  const externalAccountId = "42";
  const accountIdentity = `https://chatwoot.example.com/api/v1/accounts/${externalAccountId}`;
  // Policy compares against PostgreSQL time. Keep otherwise-valid fixtures in
  // its recent past, independent of small host/VM clock skew.
  const [clock] = await sql<
    { now: Date }[]
  >`SELECT clock_timestamp() - interval '1 second' AS now`;
  const receivedAt = options.receivedAt ?? clock!.now.toISOString();
  const context: WebsiteAcknowledgementContext = {
    accountIdentity,
    inboxId,
    conversationId,
    channel: "Channel::WebWidget",
    canReply: true,
    latestMessageId: messageId,
    latestMessagePrivate: options.isPrivate ?? false,
    latestMessageType:
      options.direction === "outgoing" ? "outgoing" : "incoming",
    firstReplyCreatedAt: null,
    priority: options.priority ?? "none",
    status: "open",
    labels: options.labels ?? [],
    assigneeId: null,
    assigneeType: null,
    teamId: null,
    inboxChannel: "Channel::WebWidget",
    continuityViaEmail: false,
    greetingEnabled: false,
    workingHoursEnabled: false,
  };
  const configuration: {
    productSummary: string;
    supportAutomation: {
      enabled: boolean;
      endpointIds: string[];
      maxAcknowledgementsPerDay: number;
    };
  } = {
    productSummary:
      "Fixture application for website acknowledgement policy tests.",
    supportAutomation: {
      enabled: options.enabled ?? true,
      endpointIds: [],
      maxAcknowledgementsPerDay: options.maxAcknowledgementsPerDay ?? 20,
    },
  };
  await sql`INSERT INTO companies (id, slug, name, status)
    VALUES (${companyId}, ${`support-ack-${suffix}`}, 'Support acknowledgement fixture', 'active')
    ON CONFLICT (id) DO NOTHING`;
  await sql`INSERT INTO applications
    (id, company_id, slug, name, status, default_monthly_budget_micros)
    VALUES (${applicationId}, ${companyId}, ${`support-ack-${suffix}`}, 'Support acknowledgement fixture', 'active', 1000000)`;
  await sql`INSERT INTO application_controls
    (application_id, external_actions_enabled, publishing_enabled, updated_by)
    VALUES (${applicationId}, true, true, 'support-ack-test')`;
  await sql`INSERT INTO integration_connections
    (id, company_id, application_id, scope, provider, display_name, capabilities,
     secret_ref, granted_scopes, account_identity, manifest_revision, enabled,
     health_status, created_by)
    VALUES (${connectionId}, ${companyId}, ${applicationId}, 'application', ${chatwootProvider},
      'Chatwoot acknowledgement fixture',
      ${sql.json([chatwootWebhookSigningCapability, chatwootConversationReadCapability, chatwootAcknowledgeCapability])},
      'CHATWOOT_API_TOKEN',
      ${sql.json([chatwootWebhookReadScope, chatwootConversationsReadScope, chatwootAcknowledgeScope])},
      ${accountIdentity}, 'test', true, 'healthy', 'support-ack-test')`;
  const endpoints = new PostgresSupportEventStore(sql);
  const endpointView = await endpoints.createEndpoint(
    applicationId,
    connectionId,
    {
      provider: chatwootProvider,
      endpointKind: "support_inbox",
      externalAccountId,
      externalEndpointId: inboxId,
      authenticationScheme: chatwootWebhookSignatureScheme,
      authenticationSecretRef: "CHATWOOT_WEBHOOK_SECRET",
    },
    "support-ack-test",
  );
  const endpointId = endpointView.id;
  configuration.supportAutomation.endpointIds = [endpointId];
  await sql`INSERT INTO application_configurations (application_id, configuration)
    VALUES (${applicationId}, ${sql.json(configuration as never)})
    ON CONFLICT (application_id) DO UPDATE SET configuration = EXCLUDED.configuration`;
  const endpoint = await endpoints.resolveEndpoint(endpointId);
  if (!endpoint) throw new Error("Fixture support endpoint was not created");
  const normalized: NormalizedSupportEvent = {
    providerEventType: "message_created",
    kind: "message_created",
    direction: options.direction ?? "incoming",
    isPrivate: options.isPrivate ?? false,
    providerConversationId: conversationId,
    providerMessageId: messageId,
    occurredAt: receivedAt,
    providerUpdatedAt: receivedAt,
    status: "open",
    priority: options.priority ?? "none",
    labels: options.labels ?? [],
    text: "Customer asked for help [redacted-email]",
    contentState: "redacted",
    redactions: { email: 1 },
    attachmentCount: 0,
    attachmentTypes: [],
    attachmentBytes: 0,
    untrusted: true,
  };
  const digest = (value: string) =>
    createHash("sha256").update(value).digest("hex");
  const result = await endpoints.recordReceipt({
    endpoint,
    traceId: randomUUID(),
    providerDeliveryId: randomUUID(),
    replayFingerprintSha256: digest(randomUUID()),
    rawBodySha256: digest(randomUUID()),
    providerEventType: "message_created",
    normalizedKind: "message_created",
    providerConversationId: conversationId,
    providerMessageId: messageId,
    occurredAt: receivedAt,
    providerUpdatedAt: receivedAt,
    receivedAt,
    lifecycle: "recorded",
    contentState: "redacted",
    reasonCode: null,
    normalized,
    normalizedContentSha256: digest(randomUUID()),
  });
  if (!result.evidenceId)
    throw new Error("Fixture webhook producer did not retain evidence");
  const candidate: SupportAcknowledgementCandidate = {
    applicationId,
    receiptId: result.receiptId,
    evidenceId: result.evidenceId,
    endpointId,
    endpointRevision: endpoint.revision,
    connectionId,
    accountIdentity,
    externalAccountId,
    inboxId,
    conversationId,
    messageId,
    receivedAt,
    occurredAt: receivedAt,
    sourceDirection: options.direction ?? "incoming",
    sourceIsPrivate: options.isPrivate ?? false,
  };
  return {
    companyId,
    applicationId,
    connectionId,
    endpointId,
    receiptId: result.receiptId,
    evidenceId: result.evidenceId,
    candidate,
    context,
  };
}
