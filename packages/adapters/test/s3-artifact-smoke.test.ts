import { PutObjectCommand } from "@aws-sdk/client-s3";
import type { GetObjectCommand } from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";
import {
  deterministicArtifactSmokeBytes,
  runS3ArtifactSmoke,
} from "../src/s3-artifact-smoke.js";
import { S3ArtifactBlobStore } from "../src/s3-artifact-blob-store.js";

const applicationId = "11111111-1111-4111-8111-111111111111";

function memoryClient(
  options: { corrupt?: boolean; missingError?: Error } = {},
) {
  const objects = new Map<string, Uint8Array>();
  const send = vi.fn(async (command: PutObjectCommand | GetObjectCommand) => {
    if (command instanceof PutObjectCommand) {
      objects.set(
        command.input.Key ?? "",
        new Uint8Array(command.input.Body as Uint8Array),
      );
      return {};
    }
    const bytes = objects.get(command.input.Key ?? "");
    if (!bytes) {
      if (options.missingError) throw options.missingError;
      const error = new Error("missing");
      error.name = "NoSuchKey";
      throw error;
    }
    const response = new Uint8Array(bytes);
    if (options.corrupt) response[0] = (response[0] ?? 0) + 1;
    return {
      ContentLength: response.byteLength,
      Body: { transformToByteArray: async () => response },
    };
  });
  return { send, objects };
}

describe("runS3ArtifactSmoke", () => {
  it("exercises a large exact round trip, idempotent rewrite, missing object, and tenant refusal", async () => {
    const client = memoryClient();
    const store = new S3ArtifactBlobStore({
      uri: "s3://lantern-artifacts/proof",
      client: client as never,
    });

    const report = await runS3ArtifactSmoke(store, {
      applicationId,
      bytes: deterministicArtifactSmokeBytes(512 * 1_024 + 1),
    });

    expect(report).toMatchObject({
      backend: "s3",
      bucket: "lantern-artifacts",
      prefix: "proof",
      applicationId,
      byteSize: 512 * 1_024 + 1,
      checks: {
        roundTripDigest: true,
        idempotentRewrite: true,
        missingObjectFailedClosed: true,
        crossApplicationRefused: true,
      },
    });
    expect(report.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(client.objects.get(`proof/${report.objectKey}`)).toEqual(
      deterministicArtifactSmokeBytes(512 * 1_024 + 1),
    );
    expect(client.send).toHaveBeenCalledTimes(5);
  });

  it("detects corrupt bytes with an independent digest", async () => {
    const client = memoryClient({ corrupt: true });
    const store = new S3ArtifactBlobStore({
      uri: "s3://lantern-artifacts",
      client: client as never,
    });

    await expect(
      runS3ArtifactSmoke(store, {
        applicationId,
        bytes: deterministicArtifactSmokeBytes(512 * 1_024 + 1),
      }),
    ).rejects.toThrow(/different SHA-256 digest/);
  });

  it("does not misclassify an authorization or transport failure as a missing object", async () => {
    const error = new Error("denied");
    error.name = "AccessDenied";
    const client = memoryClient({ missingError: error });
    const store = new S3ArtifactBlobStore({
      uri: "s3://lantern-artifacts",
      client: client as never,
    });

    await expect(
      runS3ArtifactSmoke(store, {
        applicationId,
        bytes: deterministicArtifactSmokeBytes(512 * 1_024 + 1),
      }),
    ).rejects.toThrow(/not fail with a not-found response/);
  });

  it("rejects an inline-sized or invalid generated payload", async () => {
    const store = new S3ArtifactBlobStore({
      uri: "s3://lantern-artifacts",
      client: memoryClient() as never,
    });
    await expect(
      runS3ArtifactSmoke(store, {
        applicationId,
        bytes: deterministicArtifactSmokeBytes(512 * 1_024),
      }),
    ).rejects.toThrow(/must exceed/);
    expect(() => deterministicArtifactSmokeBytes(0)).toThrow(/positive/);
  });
});
