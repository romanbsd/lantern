import { describe, expect, it } from "vitest";
import {
  CustomerVoiceCollectionInputSchema,
  CustomerVoiceSensorItemSchema,
} from "../src/customer-voice.js";

describe("customer voice contracts", () => {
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
});
