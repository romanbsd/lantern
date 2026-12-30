import type { IntegrationConnection } from "@lantern/company-model";
import { describe, expect, it, vi } from "vitest";

import {
  createMastodonIntegrationHealthChecker,
  IntegrationHealthCheckError,
} from "../src/integration-health.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const connection: IntegrationConnection = {
  id: "55555555-5555-4555-8555-555555555555",
  type: "integration_connection",
  schemaVersion: "1.0.0",
  companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  applicationId,
  createdAt: "2026-09-08T10:00:00Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "44444444-4444-4444-8444-444444444444",
  causationId: null,
  correlationId: null,
  provenance: [],
  scope: "application",
  provider: "mastodon",
  displayName: "Lantern Mastodon canary",
  capabilities: ["social.publication.publish.mastodon"],
  secretRef: "LANTERN_MASTODON_CANARY_TOKEN",
  grantedScopes: ["read:accounts", "read:statuses", "write:statuses"],
  accountIdentity: "mastodon://mastodon.example/accounts/42",
  manifestRevision: "mastodon@1.0.0",
  enabled: true,
  health: { status: "unchecked", code: null, message: null, retryAt: null },
  lastCheckedAt: null,
  updatedAt: "2026-09-08T10:00:00Z",
};

// A stand-in for node:dns/promises' lookup() that never touches the
// network, so tests don't depend on real DNS resolution for
// "mastodon.example" succeeding in the test environment.
const safeDnsLookup = async () => [{ address: "93.184.216.34", family: 4 }];

function checker(
  fetchImplementation: typeof fetch,
  environment: NodeJS.ProcessEnv = {
    LANTERN_MASTODON_CANARY_TOKEN: "secret-token",
  },
) {
  return createMastodonIntegrationHealthChecker({
    environment,
    mastodonTimeoutMs: 1_000,
    fetchImplementation,
    dnsLookup: safeDnsLookup,
  });
}

describe("Mastodon integration health", () => {
  it("verifies credentials and matches the pinned account id", async () => {
    const providerFetch = vi.fn(async (url: URL | RequestInfo) => {
      expect(new URL(String(url)).pathname).toBe(
        "/api/v1/accounts/verify_credentials",
      );
      return Response.json({
        id: "42",
        username: "lantern-canary",
        acct: "lantern-canary",
        url: "https://mastodon.example/@lantern-canary",
      });
    });
    await expect(
      checker(providerFetch)(connection, applicationId),
    ).resolves.toBeUndefined();
    expect(providerFetch).toHaveBeenCalledTimes(1);
  });

  it("rejects when the verified account id does not match the pinned identity", async () => {
    const providerFetch = vi.fn(async () =>
      Response.json({
        id: "99",
        username: "someone-else",
        acct: "someone-else",
        url: "https://mastodon.example/@someone-else",
      }),
    );
    const error = await checker(providerFetch)(connection, applicationId).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(IntegrationHealthCheckError);
    expect((error as IntegrationHealthCheckError).kind).toBe("configuration");
  });

  it.each([
    [401, "authentication"],
    [403, "authorization_scope"],
    [429, "rate_limit"],
    [503, "outage"],
  ] as const)(
    "maps provider HTTP %i to health kind %s",
    async (status, kind) => {
      const error = await checker(
        async () => new Response("failure", { status }),
      )(connection, applicationId).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(IntegrationHealthCheckError);
      expect((error as IntegrationHealthCheckError).kind).toBe(kind);
    },
  );

  it("preserves the provider's Retry-After as retryAt on a rate limit", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-08T12:00:00.000Z"));
    try {
      const error = await checker(
        async () =>
          new Response("rate limited", {
            status: 429,
            headers: { "Retry-After": "30" },
          }),
      )(connection, applicationId).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(IntegrationHealthCheckError);
      expect((error as IntegrationHealthCheckError).kind).toBe("rate_limit");
      expect((error as IntegrationHealthCheckError).retryAt).toEqual(
        new Date("2026-09-08T12:00:30.000Z"),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves retryAt null when the provider omits Retry-After", async () => {
    const error = await checker(
      async () => new Response("rate limited", { status: 429 }),
    )(connection, applicationId).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(IntegrationHealthCheckError);
    expect((error as IntegrationHealthCheckError).retryAt).toBeNull();
  });

  it.each([
    { provider: "other" },
    { scope: "portfolio" },
    { applicationId: "99999999-9999-4999-8999-999999999999" },
    { secretRef: null },
    { accountIdentity: "unstructured" },
    { capabilities: [] },
  ])("rejects malformed connection before provider access", async (patch) => {
    const providerFetch = vi.fn();
    const error = await checker(providerFetch)(
      { ...connection, ...patch } as IntegrationConnection,
      applicationId,
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(IntegrationHealthCheckError);
    expect((error as IntegrationHealthCheckError).kind).toBe("configuration");
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("rejects missing scopes before provider access", async () => {
    const providerFetch = vi.fn();
    const error = await checker(providerFetch)(
      { ...connection, grantedScopes: ["read:accounts"] },
      applicationId,
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(IntegrationHealthCheckError);
    expect((error as IntegrationHealthCheckError).kind).toBe(
      "authorization_scope",
    );
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("rejects unresolved secrets before provider access", async () => {
    const providerFetch = vi.fn();
    const missingSecret = await checker(providerFetch, {})(
      connection,
      applicationId,
    ).catch((caught: unknown) => caught);
    expect(missingSecret).toBeInstanceOf(IntegrationHealthCheckError);
    expect((missingSecret as IntegrationHealthCheckError).kind).toBe(
      "authentication",
    );
    expect(providerFetch).not.toHaveBeenCalled();
  });
});
