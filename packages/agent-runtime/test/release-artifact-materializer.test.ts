import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { withVerifiedReleaseArtifact } from "../src/release-artifact-materializer.js";
import type { ReleaseArtifactMaterializationError } from "../src/release-artifact-materializer.js";

const body = Buffer.from("verified-aab-bytes");
const sha256 = createHash("sha256").update(body).digest("hex");

describe("withVerifiedReleaseArtifact", () => {
  it("streams exact approved bytes into an isolated root and removes it", async () => {
    let absolutePath = "";
    const fetch = vi.fn(
      async () =>
        new Response(body, {
          status: 200,
          headers: { "content-length": String(body.length) },
        }),
    );

    await expect(
      withVerifiedReleaseArtifact(
        {
          downloadUrl: "https://ci.example/releases/app.aab",
          expectedSha256: sha256,
          expectedByteSize: body.length,
          allowedDownloadHosts: ["ci.example"],
          signal: new AbortController().signal,
          fetch,
        },
        async (artifact) => {
          absolutePath = artifact.absolutePath;
          expect(artifact).toMatchObject({
            mediaFile: "bundle.aab",
            sha256,
            byteSize: body.length,
          });
          await expect(stat(artifact.absolutePath)).resolves.toMatchObject({
            size: body.length,
          });
          return "submitted";
        },
      ),
    ).resolves.toBe("submitted");
    await expect(stat(absolutePath)).rejects.toThrow();
    expect(fetch).toHaveBeenCalledWith(
      new URL("https://ci.example/releases/app.aab"),
      expect.objectContaining({ redirect: "manual" }),
    );
  });

  it("refuses unapproved hosts before network I/O", async () => {
    const fetch = vi.fn();
    await expect(
      withVerifiedReleaseArtifact(
        {
          downloadUrl: "https://attacker.example/app.aab",
          expectedSha256: sha256,
          expectedByteSize: body.length,
          allowedDownloadHosts: ["ci.example"],
          signal: new AbortController().signal,
          fetch,
        },
        async () => undefined,
      ),
    ).rejects.toMatchObject<Partial<ReleaseArtifactMaterializationError>>({
      code: "host_not_allowed",
      retryable: false,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    "http://ci.example/app.aab",
    "https://user:password@ci.example/app.aab",
  ])("refuses unsafe artifact URL %s", async (downloadUrl) => {
    const fetch = vi.fn();
    await expect(
      withVerifiedReleaseArtifact(
        {
          downloadUrl,
          expectedSha256: sha256,
          expectedByteSize: body.length,
          allowedDownloadHosts: ["ci.example"],
          signal: new AbortController().signal,
          fetch,
        },
        async () => undefined,
      ),
    ).rejects.toMatchObject({ code: "host_not_allowed" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "redirect",
      response: new Response(null, {
        status: 302,
        headers: { location: "https://elsewhere.example/app.aab" },
      }),
      expectedCode: "invalid_response",
    },
    {
      name: "size mismatch",
      response: new Response(body, {
        status: 200,
        headers: { "content-length": String(body.length + 1) },
      }),
      expectedCode: "size_mismatch",
    },
    {
      name: "digest mismatch",
      response: new Response(body, {
        status: 200,
        headers: { "content-length": String(body.length) },
      }),
      expectedCode: "digest_mismatch",
    },
  ])(
    "rejects $name without invoking the provider",
    async ({ response, expectedCode }) => {
      const consume = vi.fn();
      await expect(
        withVerifiedReleaseArtifact(
          {
            downloadUrl: "https://ci.example/app.aab",
            expectedSha256:
              expectedCode === "digest_mismatch" ? "f".repeat(64) : sha256,
            expectedByteSize: body.length,
            allowedDownloadHosts: ["ci.example"],
            signal: new AbortController().signal,
            fetch: vi.fn(async () => response),
          },
          consume,
        ),
      ).rejects.toMatchObject({ code: expectedCode, retryable: false });
      expect(consume).not.toHaveBeenCalled();
    },
  );

  it("classifies transport and provider outages as retryable", async () => {
    const base = {
      downloadUrl: "https://ci.example/app.aab",
      expectedSha256: sha256,
      expectedByteSize: body.length,
      allowedDownloadHosts: ["ci.example"],
      signal: new AbortController().signal,
    };
    await expect(
      withVerifiedReleaseArtifact(
        {
          ...base,
          fetch: vi.fn(async () => {
            throw new Error("socket closed");
          }),
        },
        async () => undefined,
      ),
    ).rejects.toMatchObject({ code: "download_failed", retryable: true });
    await expect(
      withVerifiedReleaseArtifact(
        {
          ...base,
          fetch: vi.fn(async () => new Response(null, { status: 503 })),
        },
        async () => undefined,
      ),
    ).rejects.toMatchObject({ code: "invalid_response", retryable: true });
    await expect(
      withVerifiedReleaseArtifact(
        {
          ...base,
          fetch: vi.fn(async () => new Response(null, { status: 200 })),
        },
        async () => undefined,
      ),
    ).rejects.toMatchObject({ code: "invalid_response", retryable: false });
  });

  it("rejects malformed lengths and broken response streams", async () => {
    const base = {
      downloadUrl: "https://ci.example/app.aab",
      expectedSha256: sha256,
      expectedByteSize: body.length,
      allowedDownloadHosts: ["ci.example"],
      signal: new AbortController().signal,
    };
    await expect(
      withVerifiedReleaseArtifact(
        {
          ...base,
          fetch: vi.fn(
            async () =>
              new Response(body, {
                status: 200,
                headers: { "content-length": "not-a-number" },
              }),
          ),
        },
        async () => undefined,
      ),
    ).rejects.toMatchObject({ code: "size_mismatch", retryable: false });

    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error("stream failed"));
      },
    });
    await expect(
      withVerifiedReleaseArtifact(
        {
          ...base,
          fetch: vi.fn(async () => new Response(broken, { status: 200 })),
        },
        async () => undefined,
      ),
    ).rejects.toMatchObject({ code: "download_failed", retryable: true });
  });

  it("preserves a consumer failure after cleaning staged bytes", async () => {
    await expect(
      withVerifiedReleaseArtifact(
        {
          downloadUrl: "https://ci.example/app.aab",
          expectedSha256: sha256,
          expectedByteSize: body.length,
          allowedDownloadHosts: ["ci.example"],
          signal: new AbortController().signal,
          fetch: vi.fn(
            async () =>
              new Response(body, {
                status: 200,
                headers: { "content-length": String(body.length) },
              }),
          ),
        },
        async () => {
          throw new Error("provider failed");
        },
      ),
    ).rejects.toThrow("provider failed");
  });

  it("enforces the approved size when Content-Length is absent", async () => {
    for (const streamed of [
      Buffer.from("short"),
      Buffer.concat([body, body]),
    ]) {
      await expect(
        withVerifiedReleaseArtifact(
          {
            downloadUrl: "https://ci.example/app.aab",
            expectedSha256: sha256,
            expectedByteSize: body.length,
            allowedDownloadHosts: ["ci.example"],
            signal: new AbortController().signal,
            fetch: vi.fn(
              async () =>
                new Response(streamed, {
                  status: 200,
                  headers: { "content-type": "application/octet-stream" },
                }),
            ),
          },
          async () => undefined,
        ),
      ).rejects.toMatchObject({ code: "size_mismatch", retryable: false });
    }
  });
});
