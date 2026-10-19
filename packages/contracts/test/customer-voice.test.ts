import { describe, expect, it } from "vitest";
import {
  ChatwootAccountIdentitySchema,
  CustomerVoiceCollectionInputSchema,
  CustomerVoiceFeedUrlSchema,
  CustomerVoiceSensorItemSchema,
  CustomerVoicePrivacyRequestSchema,
  CustomerVoiceEvidenceContentSchema,
  customerVoiceEvidenceSourcePrefix,
  customerVoiceEvidenceSource,
} from "../src/customer-voice.js";

describe("customer voice contracts", () => {
  it("preserves the persisted customer voice evidence source namespace", () => {
    expect(customerVoiceEvidenceSourcePrefix).toBe("customer_voice:");
    expect(
      customerVoiceEvidenceSource("google-play-console", "app_review"),
    ).toBe("customer_voice:google-play-console:app_review");
  });

  it("applies bounded collection defaults", () => {
    expect(
      CustomerVoiceCollectionInputSchema.parse({
        connectionId: "55555555-5555-4555-8555-555555555555",
        provider: "google-play-console",
        expectedAccountIdentity: "applications/com.example.app",
      }),
    ).toMatchObject({
      pageSize: 100,
      pageLimit: 5,
      itemLimit: 500,
      freshnessHours: 24,
      sensitiveTerms: [],
    });
  });

  it("requires deletion tombstones to be content-free", () => {
    const tombstone = {
      externalId: "review-id",
      occurredAt: "2026-09-01T00:00:00Z",
      updatedAt: "2026-09-02T00:00:00Z",
      deleted: true,
      rating: null,
      locale: null,
      text: null,
    };
    expect(CustomerVoiceSensorItemSchema.safeParse(tombstone).success).toBe(
      true,
    );
    expect(
      CustomerVoiceSensorItemSchema.safeParse({
        ...tombstone,
        text: "content that must not survive deletion",
      }).success,
    ).toBe(false);
  });

  it("rejects correction timestamps before the original observation", () => {
    expect(
      CustomerVoiceSensorItemSchema.safeParse({
        externalId: "review-id",
        occurredAt: "2026-09-02T00:00:00Z",
        updatedAt: "2026-09-01T00:00:00Z",
        deleted: false,
        rating: 4,
        locale: "en",
        text: "Useful",
      }).success,
    ).toBe(false);
  });

  it("accepts configured feedback feeds and rejects unsafe endpoint URLs", () => {
    expect(
      CustomerVoiceCollectionInputSchema.parse({
        connectionId: "55555555-5555-4555-8555-555555555555",
        provider: "customer-voice-feed",
        expectedAccountIdentity:
          "https://feedback.example.com/lantern/v1/customer-voice",
        sourceKind: "feedback",
        termsReference: "https://feedback.example.com/privacy",
      }),
    ).toMatchObject({ pageLimit: 5, sourceKind: "feedback" });
    for (const value of [
      "http://feedback.example.com/feed",
      "https://user@feedback.example.com/feed",
      "https://feedback.example.com/feed#fragment",
    ]) {
      expect(CustomerVoiceFeedUrlSchema.safeParse(value).success).toBe(false);
    }
  });

  it("requires an exact Chatwoot account URL and explicit safe theme labels", () => {
    expect(
      CustomerVoiceCollectionInputSchema.parse({
        connectionId: "55555555-5555-4555-8555-555555555555",
        provider: "chatwoot",
        expectedAccountIdentity:
          "https://support.example.com/api/v1/accounts/42",
        themeLabels: ["billing", "app_crash"],
        termsReference: "https://support.example.com/privacy",
      }),
    ).toMatchObject({
      conversationStatus: "all",
      themeLabels: ["billing", "app_crash"],
      pageSize: 100,
    });
    for (const value of [
      "http://support.example.com/api/v1/accounts/42",
      "https://support.example.com/api/v1/accounts/0",
      "https://support.example.com/api/v1/accounts/42/conversations",
      "https://support.example.com/api/v1/accounts/42?token=secret",
    ]) {
      expect(ChatwootAccountIdentitySchema.safeParse(value).success).toBe(
        false,
      );
    }
    expect(
      CustomerVoiceCollectionInputSchema.safeParse({
        connectionId: "55555555-5555-4555-8555-555555555555",
        provider: "chatwoot",
        expectedAccountIdentity:
          "https://support.example.com/api/v1/accounts/42",
        themeLabels: ["Customer Name"],
        termsReference: "https://support.example.com/privacy",
      }).success,
    ).toBe(false);
  });

  it("requires bounded, idempotent operator privacy requests", () => {
    const request = {
      requestId: "11111111-1111-4111-8111-111111111111",
      evidenceId: "22222222-2222-4222-8222-222222222222",
      action: "redact",
      reason: "Customer requested suppression",
    };
    expect(CustomerVoicePrivacyRequestSchema.parse(request)).toEqual(request);
    expect(
      CustomerVoicePrivacyRequestSchema.safeParse({ ...request, reason: " " })
        .success,
    ).toBe(false);
    expect(
      CustomerVoicePrivacyRequestSchema.safeParse({
        ...request,
        action: "restore",
      }).success,
    ).toBe(false);
  });

  it("requires operator redaction and deletion evidence to be content-free", () => {
    const tombstone = {
      kind: "customer_voice",
      schemaVersion: "1.0.0",
      sourceKind: "feedback",
      provider: "customer-voice-feed",
      externalKeySha256: "a".repeat(64),
      lifecycle: "redacted",
      rating: null,
      locale: null,
      text: null,
      redactions: {},
      untrusted: true,
    };
    expect(
      CustomerVoiceEvidenceContentSchema.safeParse(tombstone).success,
    ).toBe(true);
    expect(
      CustomerVoiceEvidenceContentSchema.safeParse({
        ...tombstone,
        text: "content must not survive",
      }).success,
    ).toBe(false);
  });
});
