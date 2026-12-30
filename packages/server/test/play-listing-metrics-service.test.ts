import { randomUUID } from "node:crypto";
import type { RawArtifact, CollectionCursor } from "@lantern/company-model";
import { ApplicationConfigurationSchema } from "@lantern/contracts";
import type { MeasurementIngestion } from "@lantern/db";
import { createLogger } from "@lantern/observability";
import { describe, expect, it, vi } from "vitest";
import { PlayListingMetricsService } from "../src/play-listing-metrics-service.js";
const applicationId = "22222222-2222-4222-8222-222222222222";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const csv =
  'Date,"Unique user install clicks (Per interval, Daily): All countries / regions",Notes\n2026-10-30,1,\n';
function fixture() {
  const app = {
    id: applicationId,
    companyId,
    name: "Mycologist",
    status: "active",
    configuration: ApplicationConfigurationSchema.parse({
      productSummary: "Grow journal",
      stores: { googlePlayPackage: "com.example.mycologist" },
    }),
  };
  const artifacts = new Map<string, RawArtifact>();
  let cursor: CollectionCursor | null = null;
  const audit = vi.fn(async () => {});
  const ingest = vi.fn(
    async (
      input: MeasurementIngestion,
      callback?: (transaction: never) => Promise<void>,
    ) => {
      await callback?.({} as never);
      artifacts.set(input.artifact.id, input.artifact);
      cursor = input.cursor;
      return {
        artifact: input.artifact,
        series: input.series,
        observations: input.observations,
        cursor: input.cursor,
      };
    },
  );
  const service = new PlayListingMetricsService({
    loadApplication: async (id) => (id === app.id ? app : null),
    measurements: {
      getArtifact: async (id, key) =>
        artifacts.get(key)?.applicationId === id ? artifacts.get(key)! : null,
      getCursor: async () => cursor,
      ingest,
    },
    audit,
    logger: createLogger({ service: "test", level: "silent" }),
    now: () => new Date("2026-11-04T12:00:00Z"),
  });
  const request = async () => {
    const preview = await service.preview(applicationId, { csv });
    return {
      csv,
      requestId: randomUUID(),
      previewSha256: preview.previewSha256,
      expectedPackageName: preview.packageName,
      scopeConfirmed: true,
    };
  };
  return { app, service, audit, ingest, artifacts, request };
}
describe("Play listing metrics service", () => {
  it("previews without writes, ingests new distinct metrics and replays one immutable artifact", async () => {
    const f = fixture();
    const input = await f.request();
    expect(f.ingest).not.toHaveBeenCalled();
    const first = await f.service.import(applicationId, input, "operator-a");
    const replay = await f.service.import(applicationId, input, "operator-a");
    expect(replay).toEqual({ ...first, replayed: true });
    expect(f.ingest).toHaveBeenCalledTimes(1);
    expect(f.audit).toHaveBeenCalledTimes(1);
    const saved = f.ingest.mock.calls[0]![0];
    expect(saved.observations[0]).toMatchObject({
      value: "1",
      identityCoverage: 0,
      attributionConfidence: 0,
    });
    expect(saved.series[0]?.metric).toBe(
      "store_listing_unique_user_install_clicks",
    );
    expect(saved.artifact.content).toBe(csv);
  });
  it("rejects cross-app, inactive, missing package, changed configuration and reused scope", async () => {
    const f = fixture();
    const input = await f.request();
    await expect(
      f.service.import(randomUUID(), input, "operator-a"),
    ).rejects.toThrow("active scoped");
    await f.service.import(applicationId, input, "operator-a");
    await expect(
      f.service.import(applicationId, input, "operator-b"),
    ).rejects.toThrow("different content or scope");
    f.app.configuration.productSummary = "Changed scope";
    await expect(
      f.service.import(applicationId, input, "operator-a"),
    ).rejects.toThrow("preview again");
    f.app.status = "draft";
    await expect(f.service.preview(applicationId, { csv })).rejects.toThrow(
      "active scoped",
    );
    f.app.status = "active";
    f.app.configuration.stores.googlePlayPackage = null;
    await expect(f.service.preview(applicationId, { csv })).rejects.toThrow(
      "Google Play package",
    );
  });
  it("refuses changed CSV and confirmation before persistence", async () => {
    const f = fixture();
    const input = await f.request();
    await expect(
      f.service.import(
        applicationId,
        { ...input, csv: csv.replace(",1,", ",2,") },
        "operator",
      ),
    ).rejects.toThrow("preview again");
    await expect(
      f.service.import(
        applicationId,
        { ...input, scopeConfirmed: false },
        "operator",
      ),
    ).rejects.toThrow();
    await expect(f.service.import(applicationId, input, "")).rejects.toThrow(
      "identity",
    );
    expect(f.ingest).not.toHaveBeenCalled();
  });
  it("does not return a receipt or retain an artifact when transactional audit fails", async () => {
    const f = fixture();
    f.audit.mockRejectedValue(new Error("audit unavailable"));
    await expect(
      f.service.import(applicationId, await f.request(), "operator"),
    ).rejects.toThrow("audit unavailable");
    expect(f.artifacts.size).toBe(0);
  });
  it("reconciles only the exact request after a committed outcome is lost", async () => {
    const f = fixture();
    const normal = f.ingest.getMockImplementation()!;
    f.ingest.mockImplementationOnce(async (...args) => {
      await normal(...args);
      throw new Error("lost response");
    });
    const result = await f.service.import(
      applicationId,
      await f.request(),
      "operator",
    );
    expect(result.replayed).toBe(true);
    expect(f.artifacts.size).toBe(1);
  });
});

it("classifies a competing cursor update as a retryable logical conflict", async () => {
  const { CollectionCursorConflictError } = await import("@lantern/db");
  const { classifyHttpError } = await import("../src/http-errors.js");
  const f = fixture();
  f.ingest.mockRejectedValueOnce(
    new CollectionCursorConflictError("cursor changed"),
  );
  const input = await f.request();
  let caught: unknown;
  try {
    await f.service.import(applicationId, input, "operator");
  } catch (error) {
    caught = error;
  }
  expect(classifyHttpError(caught)?.status).toBe(409);
  expect(f.artifacts.size).toBe(0);
  expect(
    (await f.service.import(applicationId, input, "operator")).replayed,
  ).toBe(false);
});

it("retains committed evidence if its operational success mirror fails", async () => {
  const f = fixture();
  // A provider output is not involved: the import transaction commits first.
  const logger = createLogger({ service: "test", level: "silent" });
  vi.spyOn(logger, "info").mockImplementationOnce(() => {
    throw new Error("log mirror failed");
  });
  const service = new PlayListingMetricsService({
    loadApplication: async () => f.app,
    measurements: {
      getArtifact: async (_id, key) => f.artifacts.get(key) ?? null,
      getCursor: async () => null,
      ingest: f.ingest,
    },
    audit: f.audit,
    logger,
    now: () => new Date("2026-11-04T12:00:00Z"),
  });
  const input = await f.request();
  const result = await service.import(applicationId, input, "operator");
  expect(result.replayed).toBe(true);
  expect(f.artifacts.size).toBe(1);
  expect(f.audit).toHaveBeenCalledTimes(1);
});

it("exposes an unsupported runtime as an actionable unavailable response", async () => {
  const { classifyHttpError } = await import("../src/http-errors.js");
  const { PlayListingCsvRuntimeError } = await import("@lantern/adapters");
  expect(
    classifyHttpError(
      new PlayListingCsvRuntimeError("Node 26 Temporal support is required"),
    ),
  ).toMatchObject({
    status: 503,
    body: { message: "Node 26 Temporal support is required" },
  });
});
