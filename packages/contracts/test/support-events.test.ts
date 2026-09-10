import { describe, expect, it } from "vitest";
import {
  IntegrationConnectionEndpointInputSchema,
  IntegrationConnectionEndpointViewSchema,
  SupportEventEvidenceContentSchema,
  chatwootWebhookSignatureScheme,
} from "../src/support-events.js";

const endpointInput = {
  provider: "chatwoot",
  endpointKind: "support_inbox",
  externalAccountId: "42",
  externalEndpointId: "7",
  authenticationScheme: chatwootWebhookSignatureScheme,
  authenticationSecretRef: "CHATWOOT_WEBHOOK_SECRET",
};

const evidenceContent = {
  kind: "support_event",
  eventKind: "message_created",
  schemaVersion: "1.0.0",
  provider: "chatwoot",
  endpointId: "11111111-1111-4111-8111-111111111111",
  endpointRevision: 1,
  providerEventType: "message_created",
  direction: "incoming",
  isPrivate: false,
  providerConversationId: "555",
  providerMessageId: "90210",
  occurredAt: "2026-08-11T00:00:00.000Z",
  providerUpdatedAt: "2026-08-11T00:00:00.000Z",
  status: "open",
  priority: "high",
  labels: ["chatwoot:billing"],
  text: "[redacted-email]",
  contentState: "redacted",
  redactions: { email: 1 },
  attachmentCount: 0,
  attachmentTypes: [],
  attachmentBytes: 0,
  untrusted: true,
};

describe("integration connection endpoint contracts", () => {
  it("accepts a bounded provider-neutral binding", () => {
    expect(
      IntegrationConnectionEndpointInputSchema.parse(endpointInput),
    ).toMatchObject({ provider: "chatwoot", endpointKind: "support_inbox" });
  });

  it("rejects unknown schemes, secret references, and extra fields", () => {
    expect(
      IntegrationConnectionEndpointInputSchema.safeParse({
        ...endpointInput,
        authenticationScheme: "unsigned",
      }).success,
    ).toBe(false);
    expect(
      IntegrationConnectionEndpointInputSchema.safeParse({
        ...endpointInput,
        authenticationSecretRef: "lowercase",
      }).success,
    ).toBe(false);
    expect(
      IntegrationConnectionEndpointInputSchema.safeParse({
        ...endpointInput,
        secret: "leak",
      }).success,
    ).toBe(false);
    expect(
      IntegrationConnectionEndpointInputSchema.safeParse({
        ...endpointInput,
        provider: "google-play-console",
      }).success,
    ).toBe(false);
  });

  it("never presents the secret reference in the endpoint view", () => {
    const view = {
      id: "22222222-2222-4222-8222-222222222222",
      companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      applicationId: "11111111-1111-4111-8111-111111111111",
      connectionId: "33333333-3333-4333-8333-333333333333",
      provider: "chatwoot",
      endpointKind: "support_inbox",
      externalAccountId: "42",
      externalEndpointId: "7",
      authenticationScheme: chatwootWebhookSignatureScheme,
      revision: 1,
      enabled: true,
      callbackPath: "/webhooks/chatwoot/22222222-2222-4222-8222-222222222222",
      createdAt: "2026-08-11T00:00:00.000Z",
      updatedAt: "2026-08-11T00:00:00.000Z",
    };
    expect(IntegrationConnectionEndpointViewSchema.parse(view)).toMatchObject({
      callbackPath: view.callbackPath,
    });
    expect(
      IntegrationConnectionEndpointViewSchema.safeParse({
        ...view,
        authenticationSecretRef: "CHATWOOT_WEBHOOK_SECRET",
      }).success,
    ).toBe(false);
  });
});

describe("support event evidence contracts", () => {
  it("accepts a versioned, provenance-ready normalized subset", () => {
    expect(
      SupportEventEvidenceContentSchema.parse(evidenceContent),
    ).toMatchObject({ eventKind: "message_created", contentState: "redacted" });
  });

  it("rejects text in any non-redacted content state", () => {
    expect(
      SupportEventEvidenceContentSchema.safeParse({
        ...evidenceContent,
        contentState: "withheld",
      }).success,
    ).toBe(false);
    expect(
      SupportEventEvidenceContentSchema.safeParse({
        ...evidenceContent,
        contentState: "withheld",
        text: null,
      }).success,
    ).toBe(true);
  });

  it("rejects unknown fields and unsupported event kinds", () => {
    expect(
      SupportEventEvidenceContentSchema.safeParse({
        ...evidenceContent,
        rawBody: "secret",
      }).success,
    ).toBe(false);
    expect(
      SupportEventEvidenceContentSchema.safeParse({
        ...evidenceContent,
        eventKind: "contact_created",
      }).success,
    ).toBe(false);
  });
});
