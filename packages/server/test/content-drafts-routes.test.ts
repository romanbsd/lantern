import { sqlFixtureDatabase } from "../../../test-support/sql-fixture-database.js";
import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { ExternalAction } from "@lantern/company-model";
import {
  PayloadContentDraftSchema,
  PayloadDraftMutationInputSchema,
  PayloadPublicationMutationInputSchema,
  PayloadPublicationRecordSchema,
} from "@lantern/contracts";
import type { ApplicationStore, DatabaseClient } from "@lantern/db";
import type { AuditStore } from "@lantern/observability";
import { createApp } from "../src/app.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const assetId = "22222222-2222-4222-8222-222222222222";
const trustedOrigin = "https://trusted.example";
const actor = {
  session: { id: "session-1", userId: "operator-1" },
  user: { id: "operator-1", email: "operator@example.com", name: "Operator" },
};
const content = {
  locale: "en-US",
  slug: "private-tracking",
  title: "Private tracking",
  excerpt: null,
  body: "Exact body",
  seo: {
    title: "Private tracking explained",
    description: "Understand private tracking while preserving user privacy.",
    canonicalPath: "/learn/private-tracking",
    noIndex: false,
  },
  media: [],
};
const mutation = PayloadDraftMutationInputSchema.parse({
  operation: "create",
  assetId,
  idempotencyKey: "payload-draft-create-0001",
  content,
});
const action: ExternalAction = {
  id: "33333333-3333-4333-8333-333333333333",
  type: "external_action",
  schemaVersion: "1.0.0",
  companyId,
  applicationId,
  createdAt: "2026-09-06T00:00:00.000Z",
  createdBy: { kind: "human", id: actor.user.id },
  traceId: "44444444-4444-4444-8444-444444444444",
  causationId: null,
  correlationId: null,
  provenance: [],
  runId: null,
  capability: "payload_content_draft",
  riskClass: 1,
  status: "pending_approval",
  request: {},
  requestSha256: "a".repeat(64),
  idempotencyKey: mutation.idempotencyKey,
  approvalId: "55555555-5555-4555-8555-555555555555",
  providerReference: null,
};
const draft = PayloadContentDraftSchema.parse({
  id: "66666666-6666-4666-8666-666666666666",
  applicationId,
  assetId,
  locale: "en-US",
  documentKey: `${applicationId}:${assetId}:en-US`,
  providerDocumentId: "page-1",
  remoteRevision: "revision-1",
  status: "draft",
  content,
  contentSha256: "b".repeat(64),
  requestSha256: "a".repeat(64),
  lastIdempotencyKey: mutation.idempotencyKey,
  previewUrl:
    "http://127.0.0.1:3211/preview/learn/third-app/en-US/private-tracking",
  previewEvidenceId: "77777777-7777-4777-8777-777777777777",
  createdAt: "2026-09-06T00:00:00.000Z",
  updatedAt: "2026-09-06T00:00:00.000Z",
});
const publicationMutation = PayloadPublicationMutationInputSchema.parse({
  operation: "publish",
  assetId,
  locale: "en-US",
  expectedRemoteRevision: "revision-1",
  idempotencyKey: "payload-publication-publish-0001",
  scheduledFor: "2026-09-07T09:00:00.000Z",
  compensatesActionId: null,
});
const publication = PayloadPublicationRecordSchema.parse({
  id: "88888888-8888-4888-8888-888888888888",
  applicationId,
  actionId: "99999999-9999-4999-8999-999999999999",
  draftId: draft.id,
  operation: "publish",
  status: "published",
  providerDocumentId: "page-1",
  remoteRevision: "revision-2",
  canonicalUrl: "https://content.example.test/learn/private-tracking",
  evidenceId: "99999999-9999-4999-8999-999999999999",
  compensatesActionId: null,
  occurredAt: "2026-09-07T09:01:00.000Z",
});

function harness() {
  const payloadDraftService = {
    list: vi.fn(async () => [draft]),
    propose: vi.fn(async () => action),
  };
  const payloadPublicationService = {
    list: vi.fn(async () => [publication]),
    propose: vi.fn(async () => ({
      ...action,
      id: publication.actionId,
      capability: "payload_content_publication",
      idempotencyKey: publicationMutation.idempotencyKey,
    })),
  };
  const applicationStore = {
    companyId: vi.fn(async () => companyId),
    list: vi.fn(async () => [
      { id: applicationId, companyId, slug: "third-app", name: "Third App" },
    ]),
  } as unknown as ApplicationStore;
  const audit = {
    record: vi.fn(async () => {}),
    search: vi.fn(),
    purgeOlderThan: vi.fn(),
  } satisfies AuditStore;
  const sql = (async () => []) as unknown as DatabaseClient["sql"];
  const app = createApp({
    database: sqlFixtureDatabase(sql),
    applicationStore,
    payloadDraftService,
    payloadPublicationService,
    audit,
    sessionResolver: async () => actor,
    trustedOrigins: [trustedOrigin],
  });
  return { app, audit, payloadDraftService, payloadPublicationService };
}

describe("content draft routes", () => {
  it("lists only the requested application's reconciled drafts", async () => {
    const { app, payloadDraftService } = harness();
    const response = await request(app).get(
      `/api/applications/${applicationId}/content-drafts`,
    );
    expect(response.status).toBe(200);
    expect(response.body.drafts).toEqual([draft]);
    expect(payloadDraftService.list).toHaveBeenCalledWith(applicationId);
  });

  it("proposes an approval-gated exact mutation as the operator", async () => {
    const { app, audit, payloadDraftService } = harness();
    const response = await request(app)
      .post(`/api/applications/${applicationId}/content-drafts/actions`)
      .set("Origin", trustedOrigin)
      .send(mutation);
    expect(response.status).toBe(202);
    expect(response.body).toMatchObject({
      id: action.id,
      capability: "payload_content_draft",
      status: "pending_approval",
    });
    expect(payloadDraftService.propose).toHaveBeenCalledWith({
      companyId,
      applicationId,
      applicationSlug: "third-app",
      mutation,
      actorId: actor.user.id,
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "payload.content_draft.proposed",
        applicationId,
      }),
    );
  });

  it("rejects malformed mutations before creating external work", async () => {
    const { app, payloadDraftService } = harness();
    const response = await request(app)
      .post(`/api/applications/${applicationId}/content-drafts/actions`)
      .set("Origin", trustedOrigin)
      .send({ ...mutation, content: { ...content, slug: "Unsafe Slug" } });
    expect(response.status).toBe(400);
    expect(payloadDraftService.propose).not.toHaveBeenCalled();
  });

  it("lists history and proposes a scheduled approval-gated publication", async () => {
    const { app, audit, payloadPublicationService } = harness();
    const listed = await request(app).get(
      `/api/applications/${applicationId}/content-drafts/publications`,
    );
    expect(listed.status).toBe(200);
    expect(listed.body.publications).toEqual([publication]);

    const proposed = await request(app)
      .post(
        `/api/applications/${applicationId}/content-drafts/publication-actions`,
      )
      .set("Origin", trustedOrigin)
      .send(publicationMutation);
    expect(proposed.status).toBe(202);
    expect(proposed.body.capability).toBe("payload_content_publication");
    expect(payloadPublicationService.propose).toHaveBeenCalledWith({
      companyId,
      applicationId,
      applicationSlug: "third-app",
      mutation: publicationMutation,
      actorId: actor.user.id,
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "payload.publication.proposed",
        applicationId,
      }),
    );
  });
});
