import { sqlFixtureDatabase } from "../../../test-support/sql-fixture-database.js";
import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import {
  SocialExportPackageRevisionSchema,
  SocialExportPackageSchema,
  SocialManualPublicationSchema,
} from "@lantern/contracts";
import {
  SocialConstraintPackNotFoundError,
  SocialExportConflictError,
  SocialExportNotFoundError,
  SocialExportValidationError,
  type ApplicationStore,
  type DatabaseClient,
  type SocialExportStore,
} from "@lantern/db";
import { renderSocialExportMarkdown, socialExportBundle } from "@lantern/core";
import type { AuditStore } from "@lantern/observability";
import { createApp } from "../src/app.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const campaignId = "22222222-2222-4222-8222-222222222222";
const deliverableId = "88888888-8888-4888-8888-888888888888";
const packageId = "66666666-6666-4666-8666-666666666666";
const evidenceId = "77777777-7777-4777-8777-777777777777";
const sha256 = "a".repeat(64);
const actor = {
  session: { id: "session-1", userId: "operator-1" },
  user: { id: "operator-1", email: "operator@example.com", name: "Operator" },
};

const revision = SocialExportPackageRevisionSchema.parse({
  packageId,
  applicationId,
  revision: 1,
  sha256,
  campaignId,
  campaignRevision: 1,
  deliverableId,
  deliverableRevision: 1,
  constraintPack: {
    key: "x_post",
    revision: 1,
    platform: "x",
    placement: "post",
  },
  accountRef: "spore-x-main",
  locale: "en-US",
  copy: "Spore makes the first grow calm.",
  thread: [],
  media: [],
  destination: null,
  scheduledAt: null,
  checklist: [],
  sourceEvidenceIds: [evidenceId],
  createdBy: actor.user.id,
  createdAt: "2026-09-09T12:00:00.000Z",
});

const pkg = SocialExportPackageSchema.parse({
  id: packageId,
  applicationId,
  campaignId,
  deliverableId,
  revision: 1,
  sha256,
  createdBy: actor.user.id,
  createdAt: "2026-09-09T12:00:00.000Z",
  updatedAt: "2026-09-09T12:00:00.000Z",
});

const publication = SocialManualPublicationSchema.parse({
  id: "99999999-9999-4999-8999-999999999999",
  applicationId,
  packageId,
  revision: 1,
  packageSha256: sha256,
  remoteUrl: "https://x.com/spore/status/4242",
  publishedAt: "2026-09-09T12:00:00.000Z",
  remotePostId: "4242",
  evidenceId,
  requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  archivedBy: actor.user.id,
  archivedAt: "2026-09-09T12:05:00.000Z",
});

function harness() {
  const store = {
    listByCampaign: vi.fn(async () => [pkg]),
    getRevision: vi.fn(async () => revision),
    create: vi.fn(async () => revision),
    archiveManualPublication: vi.fn(async () => publication),
    getManualPublication: vi.fn(async () => null),
  } satisfies SocialExportStore;
  const audit = {
    record: vi.fn(async () => {}),
    search: vi.fn(),
    purgeOlderThan: vi.fn(),
  } satisfies AuditStore;
  const sql = (async () => []) as unknown as DatabaseClient["sql"];
  const applicationStore = {
    companyId: vi.fn(async () => "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
    list: vi.fn(async () => []),
  } as unknown as ApplicationStore;
  return {
    store,
    audit,
    app: createApp({
      database: sqlFixtureDatabase(sql),
      applicationStore,
      socialExportStore: store,
      audit,
      sessionResolver: async () => actor,
      trustedOrigins: ["https://trusted.example"],
    }),
  };
}

function packageBody(overrides: Record<string, unknown> = {}) {
  return {
    requestId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    campaignId,
    campaignRevision: 1,
    deliverableId,
    deliverableRevision: 1,
    constraintPack: { key: "x_post", revision: 1 },
    accountRef: "spore-x-main",
    locale: "en-US",
    copy: "Spore makes the first grow calm.",
    thread: [],
    media: [],
    destination: null,
    scheduledAt: null,
    checklist: [],
    sourceEvidenceIds: [evidenceId],
    ...overrides,
  };
}

describe("social export routes", () => {
  it("lists packages for the requested campaign", async () => {
    const { app, store } = harness();

    const response = await request(app).get(
      `/api/applications/${applicationId}/campaigns/${campaignId}/social-exports`,
    );

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ packages: [pkg] });
    expect(store.listByCampaign).toHaveBeenCalledWith(
      applicationId,
      campaignId,
    );
  });

  it("creates a package revision as the authenticated operator and audits without copy", async () => {
    const { app, store, audit } = harness();

    const response = await request(app)
      .post(
        `/api/applications/${applicationId}/campaigns/${campaignId}/social-exports`,
      )
      .set("Origin", "https://trusted.example")
      .send(packageBody());

    expect(response.status).toBe(201);
    expect(response.body).toEqual(revision);
    expect(store.create).toHaveBeenCalledWith(
      applicationId,
      expect.objectContaining({
        requestId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      }),
      actor.user.id,
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "social_export.revision_created",
        metadata: expect.not.objectContaining({ copy: expect.anything() }),
      }),
    );
  });

  it("rejects a create whose body campaignId differs from the request path", async () => {
    const { app, store } = harness();

    const response = await request(app)
      .post(
        `/api/applications/${applicationId}/campaigns/${campaignId}/social-exports`,
      )
      .set("Origin", "https://trusted.example")
      .send(
        packageBody({ campaignId: "44444444-4444-4444-8444-444444444444" }),
      );

    expect(response.status).toBe(400);
    expect(response.body.error).toBe("invalid_request");
    expect(store.create).not.toHaveBeenCalled();
  });

  it("returns a stored revision by package and revision", async () => {
    const { app, store } = harness();

    const response = await request(app).get(
      `/api/applications/${applicationId}/social-exports/${packageId}/revisions/1`,
    );

    expect(response.status).toBe(200);
    expect(response.body).toEqual(revision);
    expect(store.getRevision).toHaveBeenCalledWith(applicationId, packageId, 1);
  });

  it("rejects a non-numeric revision", async () => {
    const { app, store } = harness();

    const response = await request(app).get(
      `/api/applications/${applicationId}/social-exports/${packageId}/revisions/not-a-number`,
    );

    expect(response.status).toBe(400);
    expect(response.body.error).toBe("invalid_request");
    expect(store.getRevision).not.toHaveBeenCalled();
  });

  it("rejects a malformed package id on package-scoped routes", async () => {
    const { app, store } = harness();

    const getResponse = await request(app).get(
      `/api/applications/${applicationId}/social-exports/not-a-uuid/revisions/1`,
    );
    expect(getResponse.status).toBe(400);
    expect(getResponse.body.error).toBe("invalid_request");
    expect(store.getRevision).not.toHaveBeenCalled();

    store.getRevision.mockClear();
    const jsonResponse = await request(app).get(
      `/api/applications/${applicationId}/social-exports/not-a-uuid/revisions/1/export.json`,
    );
    expect(jsonResponse.status).toBe(400);
    expect(store.getRevision).not.toHaveBeenCalled();

    store.getRevision.mockClear();
    const mdResponse = await request(app).get(
      `/api/applications/${applicationId}/social-exports/not-a-uuid/revisions/1/export.md`,
    );
    expect(mdResponse.status).toBe(400);
    expect(store.getRevision).not.toHaveBeenCalled();

    store.archiveManualPublication.mockClear();
    const archiveResponse = await request(app)
      .post(
        `/api/applications/${applicationId}/social-exports/not-a-uuid/revisions/1/manual-publications`,
      )
      .set("Origin", "https://trusted.example")
      .send({
        requestId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        packageSha256: sha256,
        remoteUrl: "https://x.com/spore/status/4242",
      });
    expect(archiveResponse.status).toBe(400);
    expect(store.archiveManualPublication).not.toHaveBeenCalled();
  });

  it("serves a deterministic JSON bundle for a revision", async () => {
    const { app } = harness();

    const response = await request(app).get(
      `/api/applications/${applicationId}/social-exports/${packageId}/revisions/1/export.json`,
    );

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("application/json");
    expect(response.headers["content-disposition"]).toBe(
      `attachment; filename="social-export-${packageId}-r1.json"`,
    );
    expect(response.body).toEqual(socialExportBundle(revision));
    expect(response.body.exportFormat).toBe("lantern.social_export");
  });

  it("serves a deterministic markdown export for a revision", async () => {
    const { app } = harness();

    const response = await request(app).get(
      `/api/applications/${applicationId}/social-exports/${packageId}/revisions/1/export.md`,
    );

    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("text/markdown");
    expect(response.headers["content-disposition"]).toBe(
      `attachment; filename="social-export-${packageId}-r1.md"`,
    );
    expect(response.text).toBe(renderSocialExportMarkdown(revision));
    expect(response.text).toContain(`# Social export ${packageId} revision 1`);
    expect(response.text).toContain(`Digest (sha256): \`${sha256}\``);
  });

  it("archives a manual publication and audits without the remote URL", async () => {
    const { app, store, audit } = harness();

    const response = await request(app)
      .post(
        `/api/applications/${applicationId}/social-exports/${packageId}/revisions/1/manual-publications`,
      )
      .set("Origin", "https://trusted.example")
      .send({
        requestId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        packageSha256: sha256,
        remoteUrl: "https://x.com/spore/status/4242",
        publishedAt: "2026-09-09T12:00:00.000Z",
        remotePostId: "4242",
      });

    expect(response.status).toBe(201);
    expect(response.body).toEqual(publication);
    expect(store.archiveManualPublication).toHaveBeenCalledWith(
      applicationId,
      packageId,
      1,
      expect.objectContaining({ packageSha256: sha256 }),
      actor.user.id,
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "social_export.manual_publication_archived",
        metadata: expect.not.objectContaining({
          remoteUrl: expect.anything(),
        }),
      }),
    );
  });

  it("maps missing revisions and packages to 404", async () => {
    const { app, store } = harness();
    store.getRevision.mockRejectedValueOnce(
      new SocialExportNotFoundError("No such social export revision"),
    );

    const response = await request(app).get(
      `/api/applications/${applicationId}/social-exports/${packageId}/revisions/9`,
    );

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      error: "SocialExportNotFoundError",
      message: "No such social export revision",
    });
  });

  it("maps conflicting retries and unknown constraint packs to 409", async () => {
    const { app, store } = harness();
    store.create.mockRejectedValueOnce(
      new SocialExportConflictError(
        "Request already processed with different content",
      ),
    );

    const conflicted = await request(app)
      .post(
        `/api/applications/${applicationId}/campaigns/${campaignId}/social-exports`,
      )
      .set("Origin", "https://trusted.example")
      .send(packageBody());
    expect(conflicted.status).toBe(409);
    expect(conflicted.body).toEqual({
      error: "SocialExportConflictError",
      message: "Request already processed with different content",
    });

    store.create.mockRejectedValueOnce(
      new SocialConstraintPackNotFoundError("Unknown constraint pack"),
    );
    const missingPack = await request(app)
      .post(
        `/api/applications/${applicationId}/campaigns/${campaignId}/social-exports`,
      )
      .set("Origin", "https://trusted.example")
      .send(packageBody());
    expect(missingPack.status).toBe(409);
    expect(missingPack.body.error).toBe("SocialConstraintPackNotFoundError");
  });

  it("surfaces deterministic validation issues as a 409 with issues", async () => {
    const { app, store } = harness();
    store.create.mockRejectedValueOnce(
      new SocialExportValidationError([
        {
          code: "copy_too_long",
          path: ["copy"],
          message: "Copy exceeds the platform limit",
        },
      ]),
    );

    const response = await request(app)
      .post(
        `/api/applications/${applicationId}/campaigns/${campaignId}/social-exports`,
      )
      .set("Origin", "https://trusted.example")
      .send(packageBody());

    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      error: "SocialExportValidationError",
      message: "Social export validation failed with 1 issue(s)",
      issues: [
        {
          code: "copy_too_long",
          path: ["copy"],
          message: "Copy exceeds the platform limit",
        },
      ],
    });
  });
});
