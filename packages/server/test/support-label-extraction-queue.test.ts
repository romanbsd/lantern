import { describe, expect, it, vi } from "vitest";
import type { Run } from "@lantern/company-model";
import {
  chatwootWebhookReadScope,
  chatwootWebhookSigningCapability,
  supportProductSignalExtractLabelsCapability,
} from "@lantern/contracts";
import type {
  ApplicationStore,
  IntegrationConnectionStore,
  SupportEventStore,
} from "@lantern/db";
import type { RunControl } from "../src/routes/runs.js";
import { CollectionQueueService } from "../src/collection-queue-service.js";

const applicationId = "51515151-5151-4151-8151-515151515151";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const endpointId = "61616161-6161-4161-8161-616161616161";
const requestId = "71717171-7171-4171-8171-717171717171";
const connectionId = "81818181-8181-4181-8181-818181818181";
const endpoint = {
  id: endpointId,
  companyId,
  applicationId,
  connectionId,
  provider: "chatwoot",
  endpointKind: "support_inbox",
  externalAccountId: "42",
  externalEndpointId: "7",
  authenticationScheme: "chatwoot-hmac-sha256-v1",
  authenticationSecretRef: "DO_NOT_LOG_THIS",
  revision: 1,
  enabled: true,
};
const connection = {
  id: connectionId,
  companyId,
  applicationId,
  scope: "application",
  provider: "chatwoot",
  enabled: true,
  health: { status: "healthy" },
  capabilities: [chatwootWebhookSigningCapability],
  grantedScopes: [chatwootWebhookReadScope],
  accountIdentity: "https://chatwoot.example.test/api/v1/accounts/42",
};

function fixture(
  options: {
    endpoint?: typeof endpoint | null;
    live?: typeof connection | null;
  } = {},
) {
  const run = { id: "91919191-9191-4191-8191-919191919191" } as Run;
  const creates: Array<Record<string, unknown>> = [];
  const create = vi.fn(async (input: Record<string, unknown>) => {
    creates.push(input);
    return run;
  });
  const audit = vi
    .fn<(input: Record<string, unknown>) => Promise<void>>()
    .mockResolvedValue(undefined);
  let liveConnection = options.live === undefined ? connection : options.live;
  const applications = {
    list: async () => [{ id: applicationId, companyId }],
    companyId: async () => companyId,
  } as unknown as ApplicationStore;
  const connections = {
    get: async () => liveConnection,
  } as unknown as IntegrationConnectionStore;
  const supportEndpoints = {
    resolveEndpoint: async () =>
      options.endpoint === undefined ? endpoint : options.endpoint,
  } as unknown as Pick<SupportEventStore, "resolveEndpoint">;
  const service = new CollectionQueueService(
    applications,
    connections,
    { create } as unknown as RunControl,
    audit,
    undefined,
    supportEndpoints,
  );
  return {
    service,
    create,
    creates,
    audit,
    run,
    setLiveConnection: (value: typeof connection | null) => {
      liveConnection = value;
    },
  };
}

describe("support label extraction queue", () => {
  it("queues a bounded worker run with actor-bound intent and secret-free audit", async () => {
    const { service, create, audit, run } = fixture();
    await expect(
      service.queueSupportProductSignalExtraction(
        applicationId,
        { endpointId, limit: 5 },
        "payload-user:9",
        requestId,
      ),
    ).resolves.toBe(run);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationId,
        companyId,
        role: "support-label-extractor",
        capability: supportProductSignalExtractLabelsCapability,
        input: { endpointId, limit: 5 },
        recipient: "worker",
        requestedBy: { kind: "human", id: "payload-user:9" },
      }),
    );
    expect(audit).toHaveBeenCalledOnce();
    expect(JSON.stringify(audit.mock.calls)).not.toContain("DO_NOT_LOG_THIS");
    expect(audit.mock.calls[0]?.[0]).toMatchObject({
      eventType: "support_product_signal.extraction.queued",
      companyId,
      applicationId,
      runId: run.id,
      metadata: { endpointId, limit: 5 },
    });
  });

  it("refuses missing, foreign, disabled, unhealthy, and account-drifted authority before run or audit", async () => {
    const cases = [
      fixture({ endpoint: null }),
      fixture({
        endpoint: {
          ...endpoint,
          applicationId: "31313131-3131-4131-8131-313131313131",
        },
      }),
      fixture({
        endpoint: {
          ...endpoint,
          companyId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        },
      }),
      fixture({ endpoint: { ...endpoint, enabled: false } }),
      fixture({
        live: {
          ...connection,
          companyId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        },
      }),
      fixture({ live: { ...connection, health: { status: "unavailable" } } }),
      fixture({ live: null }),
      fixture({ live: { ...connection, grantedScopes: [] } }),
      fixture({ live: { ...connection, capabilities: [] } }),
      fixture({
        live: {
          ...connection,
          accountIdentity: "https://chatwoot.example.test/api/v1/accounts/43",
        },
      }),
    ];
    for (const current of cases) {
      await expect(
        current.service.queueSupportProductSignalExtraction(
          applicationId,
          { endpointId, limit: 25 },
          "payload-user:9",
          requestId,
        ),
      ).rejects.toThrow();
      expect(current.create).not.toHaveBeenCalled();
      expect(current.audit).not.toHaveBeenCalled();
    }
  });

  it("rechecks current grants on replay before returning an existing run", async () => {
    const current = fixture();
    await current.service.queueSupportProductSignalExtraction(
      applicationId,
      { endpointId, limit: 25 },
      "payload-user:9",
      requestId,
    );
    expect(current.create).toHaveBeenCalledOnce();
    expect(current.audit).toHaveBeenCalledOnce();

    current.setLiveConnection({ ...connection, grantedScopes: [] });
    await expect(
      current.service.queueSupportProductSignalExtraction(
        applicationId,
        { endpointId, limit: 25 },
        "payload-user:9",
        requestId,
      ),
    ).rejects.toThrow();
    expect(current.create).toHaveBeenCalledOnce();
    expect(current.audit).toHaveBeenCalledOnce();

    current.setLiveConnection({ ...connection, capabilities: [] });
    await expect(
      current.service.queueSupportProductSignalExtraction(
        applicationId,
        { endpointId, limit: 25 },
        "payload-user:9",
        requestId,
      ),
    ).rejects.toThrow();
    expect(current.create).toHaveBeenCalledOnce();
    expect(current.audit).toHaveBeenCalledOnce();
  });

  it("fails closed when production endpoint authorization is not injected", async () => {
    const { create, audit } = fixture();
    const missing = new CollectionQueueService(
      {
        list: async () => [{ id: applicationId, companyId }],
        companyId: async () => companyId,
      } as unknown as ApplicationStore,
      { get: async () => connection } as unknown as IntegrationConnectionStore,
      { create } as unknown as RunControl,
      audit,
    );
    await expect(
      missing.queueSupportProductSignalExtraction(
        applicationId,
        { endpointId, limit: 25 },
        "payload-user:9",
        requestId,
      ),
    ).rejects.toThrow("Support endpoint authorization is unavailable");
    expect(create).not.toHaveBeenCalled();
  });
});
