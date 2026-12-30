import {
  ApplicationIdSchema,
  CampaignIdSchema,
  ReleaseArtifactIdSchema,
} from "@lantern/contracts";
import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import type { ReleaseArtifactStore } from "@lantern/db";
import type { ReleaseArtifact } from "@lantern/contracts";
import { createReleaseArtifactsRouter } from "../src/routes/release-artifacts.js";

const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const campaignId = CampaignIdSchema.parse(
  "22222222-2222-4222-8222-222222222222",
);
const artifactId = ReleaseArtifactIdSchema.parse(
  "33333333-3333-4333-8333-333333333333",
);
const artifact: ReleaseArtifact = {
  id: artifactId,
  applicationId,
  campaignId,
  platform: "google_play",
  kind: "aab",
  version: "2.4.0",
  build: "240",
  downloadUrl: "https://ci.example/app.aab",
  sha256: "a".repeat(64),
  byteSize: 1024,
  ci: {
    provider: "github-actions",
    repository: "roman/spore",
    workflow: "release",
    runId: "123",
    runUrl: "https://github.com/roman/spore/actions/runs/123",
    commitSha: "abcdef1234567",
    ref: "refs/tags/v2.4.0",
  },
  status: "unverified",
  revision: 1,
  verification: null,
  createdBy: "operator-1",
  createdAt: "2026-09-09T00:00:00.000Z",
  updatedAt: "2026-09-09T00:00:00.000Z",
};

function harness() {
  const list = vi.fn(async () => [artifact]);
  const register = vi.fn(async () => artifact);
  const verify = vi.fn(async () => ({
    ...artifact,
    status: "verified" as const,
    revision: 2,
  }));
  const store: ReleaseArtifactStore = {
    get: vi.fn(async () => null),
    list,
    register,
    verify,
  };
  const audit = vi.fn(async () => undefined);
  const app = express();
  app.use(express.json());
  app.use((_, response, next) => {
    response.locals.operator = {
      id: "operator-1",
      email: "operator@example.com",
      name: "Operator",
    };
    next();
  });
  app.use(
    "/api/applications/:applicationId/release-artifacts",
    createReleaseArtifactsRouter(store, audit),
  );
  return { app, list, register, verify, audit };
}

describe("release artifact routes", () => {
  it("lists only the requested campaign", async () => {
    const { app, list } = harness();
    const response = await request(app).get(
      `/api/applications/${applicationId}/release-artifacts?campaignId=${campaignId}`,
    );
    expect(response.status).toBe(200);
    expect(response.body.artifacts).toHaveLength(1);
    expect(list).toHaveBeenCalledWith(applicationId, campaignId);
  });

  it("registers through the scoped store and writes an audit event", async () => {
    const { app, register, audit } = harness();
    const response = await request(app)
      .post(`/api/applications/${applicationId}/release-artifacts`)
      .send({
        requestId: "release-artifact-001",
        campaignId,
        platform: "google_play",
        kind: "aab",
        version: "2.4.0",
        build: "240",
        downloadUrl: "https://ci.example/app.aab",
        sha256: "a".repeat(64),
        byteSize: 1024,
        ci: artifact.ci,
      });
    expect(response.status).toBe(201);
    expect(register).toHaveBeenCalledWith(
      applicationId,
      expect.objectContaining({ campaignId, sha256: "a".repeat(64) }),
      "operator-1",
    );
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "release_artifact.registered",
        applicationId,
      }),
    );
  });

  it("passes exact verification evidence to the store", async () => {
    const { app, verify } = harness();
    const response = await request(app)
      .post(
        `/api/applications/${applicationId}/release-artifacts/${artifactId}/verifications`,
      )
      .send({
        requestId: "release-verify-001",
        expectedVersion: 1,
        artifactEvidenceId: "44444444-4444-4444-8444-444444444444",
        testEvidenceIds: ["55555555-5555-4555-8555-555555555555"],
      });
    expect(response.status).toBe(201);
    expect(verify).toHaveBeenCalledWith(
      applicationId,
      artifactId,
      expect.objectContaining({ expectedVersion: 1 }),
      "operator-1",
    );
  });
});
