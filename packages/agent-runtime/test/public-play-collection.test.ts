import { describe, expect, it, vi } from "vitest";
import type { Evidence, Run } from "@lantern/company-model";
import type { collectPublicPlayApp } from "@lantern/adapters";
import { createLogger } from "@lantern/observability";
import type { ApplicationExecutionState } from "../src/application-execution-state.js";
import { createPublicPlayCollectionHandler } from "../src/public-play-collection.js";

const appId = "22222222-2222-4222-8222-222222222222";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const run = {
  id: "44444444-4444-4444-8444-444444444444",
  applicationId: appId,
  companyId,
  traceId: "55555555-5555-4555-8555-555555555555",
  correlationId: null,
} as Run;
function harness() {
  const app = {
    companyId,
    status: "active",
    controls: { externalActionsEnabled: true },
    configuration: { stores: { googlePlayPackage: "com.example.mycologist" } },
  } as ApplicationExecutionState;
  let saved: Evidence | null = null;
  const collect = vi.fn<typeof collectPublicPlayApp>().mockResolvedValue({
    kind: "public_google_play_snapshot",
    epistemicStatus: "source_claim",
    untrusted: true,
    packageName: "com.example.mycologist",
    country: "us",
    language: "en",
    url: "https://play.google.com/store/apps/details?id=com.example.mycologist",
    title: "Mycologist",
    summary: "Journal",
    description: "Grow journal",
    version: "1",
    score: null,
    ratingCount: null,
    publicInstallBand: null,
    screenshots: [],
    reviews: [],
    limitations: ["No private analytics"],
  });
  const record = vi.fn(async (e: Evidence) => {
    saved = e;
    return e;
  });
  const deps = {
    loadApplication: vi.fn(async () => app),
    isStopped: vi.fn(async () => false),
    evidence: { get: vi.fn(async () => saved), record },
    collect,
    logger: createLogger({ service: "public-play-test", level: "silent" }),
  };
  const execute = () =>
    createPublicPlayCollectionHandler(deps)({
      run,
      progress: vi.fn(),
      isCancellationRequested: async () => false,
    });
  return { app, deps, execute, collect, record, saved: () => saved };
}

describe("public Play worker production path", () => {
  it("persists scoped provenance-rich evidence and reuses the saved receipt after restart", async () => {
    const h = harness();
    const receipt = await h.execute();
    expect(await h.execute()).toEqual(receipt);
    expect(h.collect).toHaveBeenCalledTimes(1);
    expect(h.record).toHaveBeenCalledTimes(1);
    expect(h.saved()).toMatchObject({
      applicationId: appId,
      companyId,
      causationId: run.id,
      source: "google-play-public:com.example.mycologist:us:en",
      content: { epistemicStatus: "source_claim", reviews: [] },
      provenance: [{ kind: "tool", source: "google-play-public" }],
    });
  });
  it("refuses disabled reads, foreign scope and global stop before collection", async () => {
    const h = harness();
    h.app.controls.externalActionsEnabled = false;
    await expect(h.execute()).rejects.toThrow("disabled");
    h.app.controls.externalActionsEnabled = true;
    h.app.companyId = appId;
    await expect(h.execute()).rejects.toThrow("disabled");
    h.app.companyId = companyId;
    h.deps.isStopped.mockResolvedValue(true);
    await expect(h.execute()).rejects.toThrow("disabled");
    expect(h.collect).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
  });
  it("records no success evidence and sanitizes a permanent upstream failure", async () => {
    const h = harness();
    h.collect.mockRejectedValue(
      Object.assign(new Error("raw upstream review body"), {
        name: "SpecError",
      }),
    );
    await expect(h.execute()).rejects.toMatchObject({
      name: "NonRetryableAgentError",
    });
    expect(h.record).not.toHaveBeenCalled();
  });
});
