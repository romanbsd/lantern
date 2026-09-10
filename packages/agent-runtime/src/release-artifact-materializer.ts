import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

export class ReleaseArtifactMaterializationError extends Error {
  override readonly name = "ReleaseArtifactMaterializationError";

  constructor(
    message: string,
    readonly code:
      | "host_not_allowed"
      | "invalid_response"
      | "size_mismatch"
      | "digest_mismatch"
      | "download_failed"
      | "cleanup_failed",
    readonly retryable: boolean,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export type MaterializedReleaseArtifact = {
  mediaRoot: string;
  mediaFile: string;
  absolutePath: string;
  sha256: string;
  byteSize: number;
};

export async function withVerifiedReleaseArtifact<T>(
  input: {
    downloadUrl: string;
    expectedSha256: string;
    expectedByteSize: number;
    allowedDownloadHosts: readonly string[];
    signal: AbortSignal;
    fetch?: typeof globalThis.fetch;
    onCleanupError?: (error: unknown) => void;
  },
  consume: (artifact: MaterializedReleaseArtifact) => Promise<T>,
): Promise<T> {
  const url = new URL(input.downloadUrl);
  const allowedHosts = new Set(
    input.allowedDownloadHosts.map((host) => host.toLowerCase()),
  );
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    !allowedHosts.has(url.hostname.toLowerCase())
  ) {
    throw new ReleaseArtifactMaterializationError(
      "Release artifact download host is not authorized",
      "host_not_allowed",
      false,
    );
  }

  const directory = await mkdtemp(join(tmpdir(), "lantern-release-artifact-"));
  const mediaFile = "bundle.aab";
  const absolutePath = join(directory, mediaFile);
  try {
    let response: Response;
    try {
      response = await (input.fetch ?? globalThis.fetch)(url, {
        method: "GET",
        redirect: "manual",
        signal: input.signal,
        headers: { "accept-encoding": "identity" },
      });
    } catch (error) {
      throw new ReleaseArtifactMaterializationError(
        "Release artifact download failed",
        "download_failed",
        true,
        { cause: error },
      );
    }
    if (!response.ok || !response.body || response.status >= 300) {
      throw new ReleaseArtifactMaterializationError(
        "Release artifact endpoint returned an invalid response",
        "invalid_response",
        response.status >= 500,
      );
    }
    const declaredLength = response.headers.get("content-length");
    if (
      declaredLength !== null &&
      (!/^\d+$/.test(declaredLength) ||
        Number(declaredLength) !== input.expectedByteSize)
    ) {
      throw new ReleaseArtifactMaterializationError(
        "Release artifact Content-Length does not match the approved size",
        "size_mismatch",
        false,
      );
    }

    const hash = createHash("sha256");
    let byteSize = 0;
    const verifier = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        byteSize += chunk.length;
        if (byteSize > input.expectedByteSize) {
          callback(
            new ReleaseArtifactMaterializationError(
              "Release artifact exceeds the approved size",
              "size_mismatch",
              false,
            ),
          );
          return;
        }
        hash.update(chunk);
        callback(null, chunk);
      },
    });
    try {
      await pipeline(
        Readable.fromWeb(response.body),
        verifier,
        createWriteStream(absolutePath, { flags: "wx", mode: 0o600 }),
      );
    } catch (error) {
      if (error instanceof ReleaseArtifactMaterializationError) throw error;
      throw new ReleaseArtifactMaterializationError(
        "Release artifact download stream failed",
        "download_failed",
        true,
        { cause: error },
      );
    }
    if (byteSize !== input.expectedByteSize) {
      throw new ReleaseArtifactMaterializationError(
        "Release artifact size does not match the approved artifact",
        "size_mismatch",
        false,
      );
    }
    const sha256 = hash.digest("hex");
    if (sha256 !== input.expectedSha256) {
      throw new ReleaseArtifactMaterializationError(
        "Release artifact digest does not match the approved artifact",
        "digest_mismatch",
        false,
      );
    }
    const result = await consume({
      mediaRoot: directory,
      mediaFile,
      absolutePath,
      sha256,
      byteSize,
    });
    try {
      await rm(directory, { recursive: true, force: true });
    } catch (error) {
      input.onCleanupError?.(error);
      throw new ReleaseArtifactMaterializationError(
        "Release artifact temporary directory could not be removed",
        "cleanup_failed",
        false,
        { cause: error },
      );
    }
    return result;
  } catch (error) {
    try {
      await rm(directory, { recursive: true, force: true });
    } catch (cleanupError) {
      input.onCleanupError?.(cleanupError);
    }
    throw error;
  }
}
