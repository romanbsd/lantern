import { sqlFixtureDatabase } from "../../../test-support/sql-fixture-database.js";
import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import {
  CreativeVariantOutcomeSchema,
  CreativeVariantSchema,
} from "@lantern/contracts";
import type { ApplicationStore, DatabaseClient } from "@lantern/db";
import type { AuditStore } from "@lantern/observability";
import type { CreativeVariantStore } from "@lantern/publishing";
import { createApp } from "../src/app.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const variantId = "22222222-2222-4222-8222-222222222222";
const actor = {
  session: { id: "session-1", userId: "operator-1" },
  user: { id: "operator-1", email: "operator@example.com", name: "Operator" },
};
const payload = {
  locale: "de-DE",
  slug: "pilze-sicher-zuechten",
  title: "Pilze sicher zuechten",
  excerpt: null,
  body: "Ein lokalisierter Leitfaden.",
  seo: {
    title: "Pilze sicher zuechten",
    description:
      "Ein praktischer Leitfaden fuer die sichere Pilzzucht zu Hause.",
    canonicalPath: "/learn/pilze-sicher-zuechten",
    noIndex: false,
  },
  media: [],
};
const variant = CreativeVariantSchema.parse({
  id: variantId,
  applicationId,
  sourceAssetId: "33333333-3333-4333-8333-333333333333",
  sourceRevisionId: "44444444-4444-4444-8444-444444444444",
  sourceContentSha256: "a".repeat(64),
  locale: "de-DE",
  mode: "translation",
  content: { payload, links: [] },
  contentSha256: "b".repeat(64),
  payloadContentSha256: "c".repeat(64),
  terminology: [],
  fallbackLocale: null,
  marketClaimEvidenceIds: [],
  status: "draft",
  reviewerId: null,
  reviewedAt: null,
  createdAt: "2026-09-06T00:00:00.000Z",
  updatedAt: "2026-09-06T00:00:00.000Z",
});

function harness() {
  const store = {
    list: vi.fn(async () => [variant]),
    upsert: vi.fn(async () => variant),
    review: vi.fn(async () => ({
      ...variant,
      status: "reviewed" as const,
      reviewerId: actor.user.id,
      reviewedAt: "2026-09-06T01:00:00.000Z",
    })),
    recordOutcome: vi.fn(async (_applicationId, selectedVariantId, input) =>
      CreativeVariantOutcomeSchema.parse({
        ...input,
        applicationId,
        variantId: selectedVariantId,
      }),
    ),
    listOutcomes: vi.fn(async () => []),
  } satisfies CreativeVariantStore;
  const applicationStore = {
    companyId: vi.fn(async () => companyId),
    list: vi.fn(async () => []),
  } as unknown as ApplicationStore;
  const audit = {
    record: vi.fn(async () => {}),
    search: vi.fn(),
    purgeOlderThan: vi.fn(),
  } satisfies AuditStore;
  const sql = (async () => []) as unknown as DatabaseClient["sql"];
  return {
    store,
    audit,
    app: createApp({
      database: sqlFixtureDatabase(sql),
      applicationStore,
      creativeVariantStore: store,
      audit,
      sessionResolver: async () => actor,
      trustedOrigins: ["https://trusted.example"],
    }),
  };
}

describe("creative variant routes", () => {
  it("lists and saves project-scoped variants as the authenticated operator", async () => {
    const { app, store, audit } = harness();
    const listed = await request(app).get(
      `/api/applications/${applicationId}/creative-variants`,
    );
    expect(listed.status).toBe(200);
    expect(listed.body.variants).toEqual([variant]);

    const saved = await request(app)
      .put(`/api/applications/${applicationId}/creative-variants/${variantId}`)
      .set("Origin", "https://trusted.example")
      .send({
        sourceAssetId: variant.sourceAssetId,
        locale: variant.locale,
        mode: variant.mode,
        expectedSourceContentSha256: variant.sourceContentSha256,
        expectedVariantContentSha256: null,
        content: variant.content,
        terminology: [],
        fallbackLocale: null,
        marketClaimEvidenceIds: [],
      });
    expect(saved.status).toBe(200);
    expect(store.upsert).toHaveBeenCalledWith(
      applicationId,
      expect.objectContaining({ variantId }),
      actor.user.id,
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "creative_variant.saved" }),
    );
  });

  it("takes reviewer identity from the session and assigns outcome identity", async () => {
    const { app, store } = harness();
    const reviewed = await request(app)
      .post(
        `/api/applications/${applicationId}/creative-variants/${variantId}/reviews`,
      )
      .set("Origin", "https://trusted.example")
      .send({
        expectedSourceContentSha256: variant.sourceContentSha256,
        expectedVariantContentSha256: variant.contentSha256,
        notes: null,
      });
    expect(reviewed.status).toBe(201);
    expect(store.review).toHaveBeenCalledWith(
      applicationId,
      variantId,
      expect.anything(),
      actor.user.id,
    );

    const outcome = await request(app)
      .post(
        `/api/applications/${applicationId}/creative-variants/${variantId}/outcomes`,
      )
      .set("Origin", "https://trusted.example")
      .send({
        publicationId: "55555555-5555-4555-8555-555555555555",
        experimentId: "66666666-6666-4666-8666-666666666666",
        metric: "signup_conversion",
        value: 0.12,
        confidence: 0.8,
        evidenceId: "77777777-7777-4777-8777-777777777777",
        measuredAt: "2026-09-06T02:00:00.000Z",
      });
    expect(outcome.status).toBe(201);
    expect(store.recordOutcome).toHaveBeenCalledWith(
      applicationId,
      variantId,
      expect.objectContaining({ outcomeId: expect.any(String) }),
    );
  });
});
