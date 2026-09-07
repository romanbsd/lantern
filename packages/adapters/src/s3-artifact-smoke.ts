import { createHash } from "node:crypto";
import { ArtifactBlobStoreError } from "./s3-artifact-blob-store.js";
import type { S3ArtifactBlobStore } from "./s3-artifact-blob-store.js";

export type S3ArtifactSmokeReport = {
  backend: "s3";
  bucket: string;
  prefix: string;
  applicationId: string;
  objectKey: string;
  byteSize: number;
  sha256: string;
  checks: {
    roundTripDigest: true;
    idempotentRewrite: true;
    missingObjectFailedClosed: true;
    crossApplicationRefused: true;
  };
};

export async function runS3ArtifactSmoke(
  store: S3ArtifactBlobStore,
  input: { applicationId: string; bytes: Uint8Array },
): Promise<S3ArtifactSmokeReport> {
  if (input.bytes.byteLength <= 512 * 1_024)
    throw new ArtifactBlobStoreError(
      "Artifact smoke payload must exceed the PostgreSQL inline ceiling",
    );

  const sha256 = digest(input.bytes);
  const key = `applications/${input.applicationId}/sha256/${sha256}`;
  const request = {
    applicationId: input.applicationId,
    key,
    bytes: input.bytes,
    mediaType: "application/octet-stream",
    sha256,
    sensitivity: "internal" as const,
  };

  await store.put(request);
  const first = await store.get({
    applicationId: input.applicationId,
    key,
    maxBytes: input.bytes.byteLength,
    sha256,
  });
  assertExactBytes(first, input.bytes, sha256, "first round trip");

  await store.put(request);
  const second = await store.get({
    applicationId: input.applicationId,
    key,
    maxBytes: input.bytes.byteLength,
    sha256,
  });
  assertExactBytes(second, input.bytes, sha256, "idempotent rewrite");

  const missingKey = `applications/${input.applicationId}/sha256/${"0".repeat(64)}`;
  await expectExpectedFailure(
    () =>
      store.get({
        applicationId: input.applicationId,
        key: missingKey,
        maxBytes: input.bytes.byteLength,
        sha256: "0".repeat(64),
      }),
    isMissingObjectError,
    "Missing artifact object did not fail with a not-found response",
  );

  const otherApplicationId =
    input.applicationId === "00000000-0000-4000-8000-000000000001"
      ? "00000000-0000-4000-8000-000000000002"
      : "00000000-0000-4000-8000-000000000001";
  await expectExpectedFailure(
    () =>
      store.get({
        applicationId: otherApplicationId,
        key,
        maxBytes: input.bytes.byteLength,
        sha256,
      }),
    (error) =>
      error instanceof ArtifactBlobStoreError &&
      error.message === "Artifact object key is outside its application scope",
    "Cross-application artifact read was not refused by application scope",
  );

  return {
    backend: "s3",
    bucket: store.bucket,
    prefix: store.prefix,
    applicationId: input.applicationId,
    objectKey: key,
    byteSize: input.bytes.byteLength,
    sha256,
    checks: {
      roundTripDigest: true,
      idempotentRewrite: true,
      missingObjectFailedClosed: true,
      crossApplicationRefused: true,
    },
  };
}

export function deterministicArtifactSmokeBytes(byteSize: number): Uint8Array {
  if (!Number.isSafeInteger(byteSize) || byteSize <= 0)
    throw new ArtifactBlobStoreError(
      "Artifact smoke byte size must be a positive safe integer",
    );
  const bytes = new Uint8Array(byteSize);
  for (let index = 0; index < bytes.length; index += 1)
    bytes[index] = (index * 31 + 17) % 251;
  return bytes;
}

function assertExactBytes(
  actual: Uint8Array,
  expected: Uint8Array,
  expectedSha256: string,
  phase: string,
): void {
  if (actual.byteLength !== expected.byteLength)
    throw new ArtifactBlobStoreError(
      `Artifact ${phase} returned a different byte length`,
    );
  if (digest(actual) !== expectedSha256)
    throw new ArtifactBlobStoreError(
      `Artifact ${phase} returned a different SHA-256 digest`,
    );
  if (!actual.every((value, index) => value === expected[index]))
    throw new ArtifactBlobStoreError(
      `Artifact ${phase} returned different bytes`,
    );
}

async function expectExpectedFailure(
  operation: () => Promise<unknown>,
  expected: (error: unknown) => boolean,
  message: string,
): Promise<void> {
  try {
    await operation();
  } catch (error) {
    if (expected(error)) return;
    throw new ArtifactBlobStoreError(message, { cause: error });
  }
  throw new ArtifactBlobStoreError(message);
}

function isMissingObjectError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const metadata = (
    error as Error & {
      $metadata?: { httpStatusCode?: number };
    }
  ).$metadata;
  return (
    metadata?.httpStatusCode === 404 ||
    error.name === "NoSuchKey" ||
    error.name === "NotFound"
  );
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}
