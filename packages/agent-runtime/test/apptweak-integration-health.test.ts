import type { IntegrationConnection } from "@lantern/company-model";
import { describe, expect, it, vi } from "vitest";

import {
  createAppTweakIntegrationHealthChecker,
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
  provider: "apptweak",
  displayName: "Lantern AppTweak",
  capabilities: ["aso.keyword_metrics.collect.apptweak"],
  secretRef: "LANTERN_APPTWEAK_API_KEY",
  grantedScopes: ["apptweak.keyword_metrics.read"],
  accountIdentity: "accounts/lantern",
  manifestRevision: "apptweak-keyword-metrics-v1",
  enabled: true,
  health: { status: "unchecked", code: null, message: null, retryAt: null },
  lastCheckedAt: null,
  updatedAt: "2026-09-08T10:00:00Z",
};

function checker(
  fetchImplementation: typeof fetch,
  environment: NodeJS.ProcessEnv = {
    LANTERN_APPTWEAK_API_KEY: "secret-key",
  },
) {
  return createAppTweakIntegrationHealthChecker({
    environment,
    appTweakTimeoutMs: 1_000,
    fetchImplementation,
  });
}

describe("AppTweak integration health", () => {
  it("verifies credentials with the zero-credit balance endpoint", async () => {
    const providerFetch = vi.fn(async (url: URL | RequestInfo) => {
      expect(new URL(String(url)).pathname).toBe(
        "/api/public/apptweak/usage/credits",
      );
      return Response.json({
        result: { remaining: 1000 },
        metadata: {
          request: { cost: 0, max_credit_cost: 0, status: 200 },
        },
      });
    });
    await expect(
      checker(providerFetch)(connection, applicationId),
    ).resolves.toBeUndefined();
    expect(providerFetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    [401, "authentication"],
    [429, "rate_limit"],
    [503, "outage"],
    [422, "configuration"],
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

  it("rejects missing scope and unresolved secrets before provider access", async () => {
    const providerFetch = vi.fn();
    const underScoped = await checker(providerFetch)(
      { ...connection, grantedScopes: [] },
      applicationId,
    ).catch((caught: unknown) => caught);
    expect((underScoped as IntegrationHealthCheckError).kind).toBe(
      "authorization_scope",
    );

    const missingSecret = await checker(providerFetch, {})(
      connection,
      applicationId,
    ).catch((caught: unknown) => caught);
    expect((missingSecret as IntegrationHealthCheckError).kind).toBe(
      "authentication",
    );
    expect(providerFetch).not.toHaveBeenCalled();
  });
});
