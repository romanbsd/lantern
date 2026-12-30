import type { IntegrationConnection } from "@lantern/company-model";
import { describe, expect, it, vi } from "vitest";
import {
  createPublicForumIntegrationHealthChecker,
  IntegrationHealthCheckError,
} from "../src/integration-health.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const connection: IntegrationConnection = {
  id: "55555555-5555-4555-8555-555555555555",
  type: "integration_connection",
  schemaVersion: "1.0.0",
  companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  applicationId,
  createdAt: "2026-11-08T09:00:00Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "44444444-4444-4444-8444-444444444444",
  causationId: null,
  correlationId: null,
  provenance: [],
  scope: "application",
  provider: "public-forum",
  displayName: "Permies public forum",
  capabilities: ["marketing.scout"],
  secretRef: null,
  grantedScopes: ["public_forum.read"],
  accountIdentity: "https://permies.com",
  manifestRevision: "permies-public-read-2026-11-08-v1",
  enabled: true,
  health: { status: "unchecked", code: null, message: null, retryAt: null },
  lastCheckedAt: null,
  updatedAt: "2026-11-08T09:00:00Z",
};

function readerDependencies(
  options: { statusCode?: number; html?: string } = {},
) {
  const request = vi
    .fn<
      (input: URL) => Promise<{
        statusCode: number;
        headers: Record<string, string>;
        body: AsyncIterable<Buffer>;
        close: () => Promise<void>;
      }>
    >()
    .mockResolvedValue({
      statusCode: options.statusCode ?? 200,
      headers: { "content-type": "text/html; charset=UTF-8" },
      body: (async function* () {
        yield Buffer.from(
          options.html ??
            '<html><body><a href="/t/123/topic">Mushroom topic</a></body></html>',
        );
      })(),
      close: vi.fn(async () => undefined),
    });
  return {
    lookup: vi.fn(async () => [{ address: "8.8.8.8", family: 4 }]),
    request,
  };
}

describe("public forum integration health", () => {
  it("performs one bounded public category read with no credentials or persistence", async () => {
    const dependencies = readerDependencies();
    const checker = createPublicForumIntegrationHealthChecker({
      readerDependencies: dependencies,
    });
    await expect(checker(connection, applicationId)).resolves.toBeUndefined();
    expect(dependencies.request).toHaveBeenCalledTimes(1);
    expect(dependencies.request.mock.calls[0]?.[0].href).toBe(
      "https://permies.com/f/39/fungi",
    );
  });

  it.each([
    [{ secretRef: "unexpected-token" }, "configuration"],
    [{ accountIdentity: "https://permies.com/private" }, "configuration"],
    [{ grantedScopes: [] }, "configuration"],
  ] as const)(
    "refuses a connection outside the reviewed authority %#",
    async (patch, kind) => {
      const checker = createPublicForumIntegrationHealthChecker({
        readerDependencies: readerDependencies(),
      });
      const error = await checker(
        { ...connection, ...patch } as IntegrationConnection,
        applicationId,
      ).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(IntegrationHealthCheckError);
      expect((error as IntegrationHealthCheckError).kind).toBe(kind);
    },
  );

  it("marks a public HTTP refusal unhealthy without retaining its body", async () => {
    const dependencies = readerDependencies({
      statusCode: 403,
      html: "private",
    });
    const checker = createPublicForumIntegrationHealthChecker({
      readerDependencies: dependencies,
    });
    const error = await checker(connection, applicationId).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(IntegrationHealthCheckError);
    expect((error as IntegrationHealthCheckError).kind).toBe("configuration");
    expect((error as Error).message).not.toContain("private");
  });
});
