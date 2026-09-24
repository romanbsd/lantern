import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createSupportProductClustersRouter,
  createSupportProductSignalsRouter,
} from "../src/routes/support-product-signals.js";
import type { SupportProductSignalService } from "../src/support-product-signal-service.js";

const applicationId = "51515151-5151-4151-8151-515151515151";
const signalId = "11111111-1111-4111-8111-111111111111";
const clusterId = "33333333-3333-4333-8333-333333333333";

function signals(): SupportProductSignalService {
  return {
    listSignals: vi.fn(async () => [
      { id: signalId, statement: null, recallBlocked: true },
    ]),
    getSignal: vi.fn(async () => ({
      id: signalId,
      statement: null,
      recallBlocked: true,
    })),
    signalHistory: vi.fn(async () => [{ id: signalId, kind: "proposed" }]),
    listClusters: vi.fn(async () => [
      { id: clusterId, summary: null, recallBlocked: true },
    ]),
    getCluster: vi.fn(async () => ({
      id: clusterId,
      summary: null,
      recallBlocked: true,
    })),
    clusterHistory: vi.fn(async () => [{ id: clusterId, kind: "proposed" }]),
    materialization: vi.fn(async () => null),
  } as unknown as SupportProductSignalService;
}

describe("support product signal read routes", () => {
  const service = signals();
  let server: Server;
  let base: string;

  beforeAll(async () => {
    const local = express();
    local.use(
      `/api/applications/:applicationId/support-product-signals`,
      createSupportProductSignalsRouter(service),
    );
    local.use(
      `/api/applications/:applicationId/support-product-clusters`,
      createSupportProductClustersRouter(service),
    );
    server = createServer(local);
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address() as AddressInfo;
    base = `http://127.0.0.1:${String(address.port)}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  });

  it("returns scoped summaries and withholds recalled text", async () => {
    const paths = [
      `/api/applications/${applicationId}/support-product-signals`,
      `/api/applications/${applicationId}/support-product-signals/${signalId}`,
      `/api/applications/${applicationId}/support-product-signals/${signalId}/history`,
      `/api/applications/${applicationId}/support-product-clusters`,
      `/api/applications/${applicationId}/support-product-clusters/${clusterId}`,
      `/api/applications/${applicationId}/support-product-clusters/${clusterId}/history`,
      `/api/applications/${applicationId}/support-product-clusters/${clusterId}/materialization`,
    ];
    for (const path of paths) {
      const response = await fetch(`${base}${path}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const body = await response.text();
      expect(body).not.toContain("555");
      expect(body).not.toContain("Calendar export");
    }
  });
});
