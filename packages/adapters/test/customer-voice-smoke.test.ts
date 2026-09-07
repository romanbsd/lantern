import type { CustomerVoicePage } from "@lantern/contracts";
import { describe, expect, it, vi } from "vitest";
import type {
  CustomerVoicePageRequest,
  CustomerVoiceSensor,
} from "../src/customer-voice.js";
import { runCustomerVoiceSmoke } from "../src/customer-voice-smoke.js";

const accountIdentity = "applications/com.example.private";
const externalId = "review-secret-id";
const feedbackText = "private feedback body";

function sensor(
  page: CustomerVoicePage,
  overrides: Partial<CustomerVoiceSensor> = {},
): CustomerVoiceSensor {
  return {
    provider: "google-play-console",
    sourceAuthority: "official_api",
    sourceKind: "app_review",
    termsReference: "https://developers.google.com/android-publisher/terms",
    collectPage: vi.fn(async () => page),
    ...overrides,
  };
}

function request(overrides: Partial<CustomerVoicePageRequest> = {}) {
  return {
    accountIdentity,
    cursor: null,
    pageSize: 10,
    ...overrides,
  };
}

function page(overrides: Partial<CustomerVoicePage> = {}): CustomerVoicePage {
  return {
    provider: "google-play-console",
    accountIdentity,
    items: [
      {
        externalId,
        occurredAt: "2026-09-05T08:00:00.000Z",
        updatedAt: "2026-09-06T09:00:00.000Z",
        deleted: false,
        rating: 4,
        locale: "en-US",
        text: feedbackText,
      },
      {
        externalId: "deleted-review",
        occurredAt: "2026-09-04T07:00:00.000Z",
        updatedAt: "2026-09-07T10:00:00.000Z",
        deleted: true,
        rating: null,
        locale: null,
        text: null,
      },
    ],
    nextCursor: "private-next-cursor",
    responseSha256: "a".repeat(64),
    ...overrides,
  };
}

describe("runCustomerVoiceSmoke", () => {
  it("returns aggregate live-path evidence without feedback content or identifiers", async () => {
    const report = await runCustomerVoiceSmoke(sensor(page()), request());

    expect(report).toMatchObject({
      provider: "google-play-console",
      sourceAuthority: "official_api",
      sourceKind: "app_review",
      termsHost: "developers.google.com",
      itemCount: 2,
      tombstoneCount: 1,
      itemsWithRating: 1,
      itemsWithLocale: 1,
      itemsWithText: 1,
      oldestOccurrenceAt: "2026-09-04T07:00:00.000Z",
      newestUpdateAt: "2026-09-07T10:00:00.000Z",
      checks: {
        exactAccountBinding: true,
        boundedPage: true,
        validProviderContract: true,
        contentOmittedFromReport: true,
      },
    });
    expect(report.accountIdentitySha256).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(report)).not.toContain(accountIdentity);
    expect(JSON.stringify(report)).not.toContain(externalId);
    expect(JSON.stringify(report)).not.toContain(feedbackText);
    expect(JSON.stringify(report)).not.toContain("private-next-cursor");
  });

  it("fails closed on account, provider, and page-boundary mismatches", async () => {
    await expect(
      runCustomerVoiceSmoke(
        sensor(page({ accountIdentity: "applications/com.example.other" })),
        request(),
      ),
    ).rejects.toThrow(/outside the requested account/);
    await expect(
      runCustomerVoiceSmoke(
        sensor(page({ provider: "customer-voice-feed" })),
        request(),
      ),
    ).rejects.toThrow(/different provider/);
    await expect(
      runCustomerVoiceSmoke(sensor(page()), request({ pageSize: 1 })),
    ).rejects.toThrow(/more items than the requested page bound/);

    const collectPage = vi.fn(async () => page());
    const uncalled = sensor(page(), { collectPage });
    await expect(
      runCustomerVoiceSmoke(uncalled, request({ pageSize: 101 })),
    ).rejects.toThrow(/integer from 1 to 100/);
    expect(collectPage).not.toHaveBeenCalled();
  });

  it("requires a credential-free HTTPS terms reference", async () => {
    for (const termsReference of [
      null,
      "http://example.com/terms",
      "https://user:secret@example.com/terms",
      "https://example.com/terms#private",
    ]) {
      await expect(
        runCustomerVoiceSmoke(sensor(page(), { termsReference }), request()),
      ).rejects.toThrow(/terms reference/);
    }
  });
});
