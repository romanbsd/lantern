/* eslint-disable @typescript-eslint/unbound-method */
import { describe, expect, it, vi } from "vitest";
import type { ExternalAction } from "@lantern/company-model";
import { createLogger } from "@lantern/observability";
import { digestSupportActionState } from "@lantern/adapters";
import { canonicalSha256 } from "@lantern/db";
import { SupportHumanAssistActionRequestSchema } from "@lantern/contracts";
import {
  ExternalActionAdapterRegistry,
  ExternalActionRuntime,
  createChatwootSupportActionAdapter,
  registerChatwootSupportActionAdapter,
  type ExternalActionExecutionStore,
} from "../src/index.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const connectionId = "22222222-2222-4222-8222-222222222222";
const endpointId = "33333333-3333-4333-8333-333333333333";
const providerState = {
  inboxId: "7",
  status: "open" as const,
  labels: ["billing"],
  assigneeId: null,
  teamId: null,
};

function action(
  requestOverrides: Record<string, unknown> = {},
): ExternalAction {
  const request = SupportHumanAssistActionRequestSchema.parse({
    provider: "chatwoot",
    apiRevision: "4.17.1",
    operation: "private_note",
    applicationId,
    connectionId,
    endpointId,
    accountIdentity: "https://chatwoot.example.com/api/v1/accounts/42",
    externalAccountId: "42",
    externalInboxId: "7",
    externalConversationId: "555",
    idempotencyKey: "human-assist-key-01",
    evidenceIds: [],
    providerState,
    providerStateSha256: digestSupportActionState(providerState),
    action: { operation: "private_note", content: "Investigated the crash" },
    ...requestOverrides,
  });
  return {
    id: "55555555-5555-4555-8555-555555555555",
    type: "external_action",
    schemaVersion: "1.0.0",
    companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    applicationId,
    createdAt: "2026-09-24T00:00:00.000Z",
    createdBy: { kind: "human", id: "operator-1" },
    traceId: "66666666-6666-4666-8666-666666666666",
    causationId: null,
    correlationId: null,
    provenance: [],
    runId: null,
    capability: "support.chatwoot.human_assist",
    riskClass: 2,
    status: "approved",
    request,
    requestSha256: canonicalSha256(request),
    idempotencyKey: "support-human-assist:human-assist-key-01",
    approvalId: "77777777-7777-4777-8777-777777777777",
    providerReference: null,
  };
}

function runtimeFor(
  executeFetch: typeof fetch,
  options?: { attempt?: number; claim?: ExternalAction | null },
) {
  const claim = {
    action: options?.claim ?? action(),
    leaseId: "88888888-8888-4888-8888-888888888888",
    attempt: options?.attempt ?? 1,
  };
  let available = options?.claim !== null;
  const store: ExternalActionExecutionStore = {
    claimNextApproved: vi.fn(async () => {
      if (!available) return null;
      available = false;
      return claim;
    }),
    succeed: vi.fn(async () => claim.action),
    retry: vi.fn(async () => claim.action),
    reconcile: vi.fn(async () => claim.action),
    failExecution: vi.fn(async () => claim.action),
    recoverExpiredLeases: vi.fn(async () => 0),
  };
  const registry = new ExternalActionAdapterRegistry();
  registry.register(
    "support.chatwoot.human_assist",
    createChatwootSupportActionAdapter({
      connections: {
        get: vi.fn(async () => ({
          provider: "chatwoot",
          scope: "application",
          enabled: true,
          health: { status: "healthy" },
          accountIdentity: "https://chatwoot.example.com/api/v1/accounts/42",
          secretRef: "CHATWOOT_API_TOKEN",
          capabilities: ["support.chatwoot.human_assist"],
          grantedScopes: ["chatwoot.conversations.human_assist"],
        })),
      } as never,
      endpoints: {
        listEndpoints: vi.fn(async () => [
          {
            id: endpointId,
            enabled: true,
            provider: "chatwoot",
            externalAccountId: "42",
            externalEndpointId: "7",
          },
        ]),
      } as never,
      evidence: { get: vi.fn(async () => null) },
      loadApplication: vi.fn(async () => ({
        status: "active",
        externalActionsEnabled: true,
      })),
      loadSecret: () => "token",
      allowedHosts: ["chatwoot.example.com"],
      timeoutMs: 1_000,
      fetchImplementation: executeFetch,
    }),
    { policyAdmission: "approval_only" },
  );
  const runtime = new ExternalActionRuntime(
    store,
    registry,
    createLogger({ service: "test", level: "silent" }),
    {
      pollIntervalMs: 60_000,
      leaseDurationMs: 60_000,
      executionTimeoutMs: 10_000,
      maxAttempts: 3,
    },
  );
  return { registry, runtime, store };
}

function okFetch(postStatus = 200): typeof fetch {
  return (async (_url: string | URL, init?: RequestInit) => {
    if (init?.method === "POST") {
      return new Response(
        JSON.stringify({ id: 12, private: true, conversation_id: 555 }),
        { status: postStatus },
      );
    }
    return new Response(
      JSON.stringify({
        id: 555,
        inbox_id: 7,
        status: "open",
        labels: ["billing"],
        meta: {},
      }),
      { status: 200 },
    );
  }) as typeof fetch;
}

describe("Chatwoot human-assist runtime", () => {
  it("executes an approved action once and stores the provider reference", async () => {
    const fetchImplementation = vi.fn(okFetch());
    const { runtime, store } = runtimeFor(fetchImplementation as typeof fetch);
    await expect(runtime.drainAvailable()).resolves.toBe(1);
    await expect(runtime.drainAvailable()).resolves.toBe(0);
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
    expect(store.succeed).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        providerReference: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    );
  });

  it("does not execute a request whose digest does not match the approval", async () => {
    const fetchImplementation = vi.fn(okFetch());
    const mismatched = action();
    mismatched.requestSha256 = "b".repeat(64);
    const { runtime, store } = runtimeFor(fetchImplementation as typeof fetch, {
      claim: mismatched,
    });
    await runtime.drainOnce();
    expect(fetchImplementation).not.toHaveBeenCalled();
    expect(store.failExecution).toHaveBeenCalled();
    expect(store.succeed).not.toHaveBeenCalled();
  });

  it("does not execute when no approved action is claimed", async () => {
    const fetchImplementation = vi.fn(okFetch());
    const { runtime } = runtimeFor(fetchImplementation as typeof fetch, {
      claim: null,
    });
    await expect(runtime.drainAvailable()).resolves.toBe(0);
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it("retries a pre-dispatch outage and reconciles an ambiguous write", async () => {
    const preDispatch = runtimeFor(
      (async () => new Response("no", { status: 503 })) as typeof fetch,
    );
    await preDispatch.runtime.drainOnce();
    expect(preDispatch.store.retry).toHaveBeenCalled();
    expect(preDispatch.store.reconcile).not.toHaveBeenCalled();

    let calls = 0;
    const ambiguous = runtimeFor((async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(
          JSON.stringify({
            id: 555,
            inbox_id: 7,
            status: "open",
            labels: ["billing"],
            meta: {},
          }),
          { status: 200 },
        );
      }
      throw Object.assign(new Error("aborted"), { name: "AbortError" });
    }) as typeof fetch);
    await ambiguous.runtime.drainOnce();
    expect(ambiguous.store.reconcile).toHaveBeenCalledWith(
      expect.anything(),
      "outage",
    );
    expect(ambiguous.store.retry).not.toHaveBeenCalled();
  });

  it("does not mark the capability safe to replay after an expired lease", () => {
    const registry = new ExternalActionAdapterRegistry();
    registerChatwootSupportActionAdapter(
      registry,
      { sql: {} } as never,
      {},
      { timeoutMs: 1_000, allowedHosts: ["chatwoot.example.com"] },
      createLogger({ service: "test", level: "silent" }),
    );
    expect(registry.capabilities()).toEqual(["support.chatwoot.human_assist"]);
    expect(registry.retryAfterExpiredLeaseCapabilities()).toEqual([]);
  });
});
