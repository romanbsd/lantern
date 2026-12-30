import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { describe, expect, it, vi } from "vitest";
import {
  ArtifactBlobStoreError,
  S3ArtifactBlobStore,
  parseS3Uri,
} from "../src/s3-artifact-blob-store.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const sha256 = "a".repeat(64);
const key = `applications/${applicationId}/sha256/${sha256}`;

describe("S3ArtifactBlobStore", () => {
  it("parses a bucket prefix and writes scoped integrity metadata", async () => {
    expect(parseS3Uri("s3://lantern-artifacts/prod/raw/")).toEqual({
      bucket: "lantern-artifacts",
      prefix: "prod/raw",
    });
    const send = vi
      .fn<(command: PutObjectCommand) => Promise<Record<string, never>>>()
      .mockResolvedValue({});
    const store = new S3ArtifactBlobStore({
      uri: "s3://lantern-artifacts/prod/raw",
      client: { send } as never,
      serverSideEncryption: "AES256",
    });
    await store.put({
      applicationId,
      key,
      bytes: Buffer.from("fixture"),
      mediaType: "application/octet-stream",
      sha256,
      sensitivity: "internal",
    });
    const command = send.mock.calls[0]?.[0];
    expect(command).toBeInstanceOf(PutObjectCommand);
    expect(command!.input).toMatchObject({
      Bucket: "lantern-artifacts",
      Key: `prod/raw/${key}`,
      ContentLength: 7,
      Metadata: { "application-id": applicationId, sha256 },
      ServerSideEncryption: "AES256",
    });
  });

  it("reads bounded bytes and rejects cross-application keys", async () => {
    const send = vi.fn(async (command: unknown) => {
      expect(command).toBeInstanceOf(GetObjectCommand);
      return {
        ContentLength: 7,
        Body: { transformToByteArray: async () => Buffer.from("fixture") },
      };
    });
    const store = new S3ArtifactBlobStore({
      uri: "s3://lantern-artifacts",
      client: { send } as never,
    });
    await expect(
      store.get({ applicationId, key, maxBytes: 10, sha256 }),
    ).resolves.toEqual(Buffer.from("fixture"));
    await expect(
      store.get({
        applicationId,
        key: `applications/22222222-2222-4222-8222-222222222222/sha256/${sha256}`,
        maxBytes: 10,
        sha256,
      }),
    ).rejects.toBeInstanceOf(ArtifactBlobStoreError);
  });

  it("rejects unsafe URIs and oversized response metadata", async () => {
    expect(() => parseS3Uri("https://bucket/path")).toThrow(/must use s3/);
    expect(() => parseS3Uri("s3://bucket/a/../b")).toThrow(/safely scoped/);
    const store = new S3ArtifactBlobStore({
      uri: "s3://lantern-artifacts",
      client: {
        send: async () => ({ ContentLength: 11, Body: {} }),
      } as never,
    });
    await expect(
      store.get({ applicationId, key, maxBytes: 10, sha256 }),
    ).rejects.toThrow(/exceeds its read limit/);
  });

  it("releases the owned client resources on close", async () => {
    const destroy = vi.fn();
    const store = new S3ArtifactBlobStore({
      uri: "s3://lantern-artifacts",
      client: { send: vi.fn(), destroy } as never,
    });

    await store.close();

    expect(destroy).toHaveBeenCalledOnce();
  });
});
