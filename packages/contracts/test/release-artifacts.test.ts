import { describe, expect, it } from "vitest";
import {
  RegisterReleaseArtifactRequestSchema,
  ReleaseArtifactAttestationEvidenceSchema,
  ReleaseTestEvidenceSchema,
  VerifyReleaseArtifactRequestSchema,
} from "../src/release-artifacts.js";

const base = {
  requestId: "release-artifact-001",
  campaignId: "11111111-1111-4111-8111-111111111111",
  platform: "google_play" as const,
  kind: "aab" as const,
  version: "2.4.0",
  build: "240",
  downloadUrl: "https://ci.example/artifacts/app.aab",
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
};

describe("release artifact contracts", () => {
  it("accepts a bounded Google Play AAB registration", () => {
    expect(RegisterReleaseArtifactRequestSchema.parse(base)).toEqual(base);
    expect(
      RegisterReleaseArtifactRequestSchema.safeParse({
        ...base,
        platform: "apple_app_store",
        kind: "ipa",
        downloadUrl: "https://ci.example/artifacts/app.ipa",
      }).success,
    ).toBe(true);
  });

  it("rejects platform-kind drift and insecure artifact URLs", () => {
    expect(
      RegisterReleaseArtifactRequestSchema.safeParse({
        ...base,
        platform: "apple_app_store",
      }).success,
    ).toBe(false);
    expect(
      RegisterReleaseArtifactRequestSchema.safeParse({
        ...base,
        downloadUrl: "http://ci.example/app.aab",
      }).success,
    ).toBe(false);
    expect(
      RegisterReleaseArtifactRequestSchema.safeParse({
        ...base,
        ci: { ...base.ci, runUrl: "http://ci.example/runs/123" },
      }).success,
    ).toBe(false);
  });

  it("requires unique test evidence for verification", () => {
    const evidenceId = "22222222-2222-4222-8222-222222222222";
    expect(
      VerifyReleaseArtifactRequestSchema.safeParse({
        requestId: "release-verify-001",
        expectedVersion: 1,
        artifactEvidenceId: "33333333-3333-4333-8333-333333333333",
        testEvidenceIds: [evidenceId, evidenceId],
      }).success,
    ).toBe(false);
    expect(
      VerifyReleaseArtifactRequestSchema.safeParse({
        requestId: "release-verify-002",
        expectedVersion: 1,
        artifactEvidenceId: "33333333-3333-4333-8333-333333333333",
        testEvidenceIds: [evidenceId],
      }).success,
    ).toBe(true);
  });

  it("uses typed immutable evidence for artifact and test claims", () => {
    expect(
      ReleaseArtifactAttestationEvidenceSchema.safeParse({
        kind: "release_artifact_attestation",
        artifactUrl: base.downloadUrl,
        sha256: base.sha256,
        byteSize: base.byteSize,
        commitSha: base.ci.commitSha,
        observedAt: "2026-09-09T00:00:00.000Z",
      }).success,
    ).toBe(true);
    expect(
      ReleaseTestEvidenceSchema.safeParse({
        kind: "release_test_result",
        suite: "quality",
        status: "skipped",
        commitSha: base.ci.commitSha,
        completedAt: "2026-09-09T00:00:00.000Z",
      }).success,
    ).toBe(false);
  });
});
