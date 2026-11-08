import { describe, expect, it, vi } from "vitest";
import type { IntegrationConnection } from "@lantern/company-model";
import { MarketScoutingSourcePolicySchema } from "@lantern/contracts";
import type { SocialListeningStore } from "@lantern/db";
import type { ApplicationExecutionState } from "../src/application-execution-state.js";
import {
  createPublicForumMarketScoutingSourceAuthority,
  createPublicForumMarketScoutingSourceExecutor,
} from "../src/market-scouting-public-forum.js";

const applicationId = "22222222-2222-4222-8222-222222222222";
const companyId = "33333333-3333-4333-8333-333333333333";
const runId = "44444444-4444-4444-8444-444444444444";
const source = MarketScoutingSourcePolicySchema.parse({
  sourceId: "permies-fungi",
  channel: "forums",
  provider: "public-forum",
  connectionId: "55555555-5555-4555-8555-555555555555",
  allowedHosts: ["permies.com"],
  discoveryUrls: ["https://permies.com/f/39/fungi"],
  queries: ["mushroom cultivation"],
  maxSearches: 0,
  maxPageReads: 2,
  maxCandidates: 5,
});

function setup(
  options: {
    html?: string;
    topicStatus?: number;
    knownLifecycle?: "active" | "deleted" | null;
    topicTransportFailure?: boolean;
  } = {},
) {
  const html =
    options.html ??
    '<html><body><a href="/t/255615/Show-fungus">Mushroom cultivation Sensitive Phrase</a></body></html>';
  const connection = {
    id: source.connectionId,
    applicationId,
    companyId,
    scope: "application",
    provider: "public-forum",
    manifestRevision: "permies-public-read-2026-11-08-v1",
    secretRef: null,
    accountIdentity: "https://permies.com",
    enabled: true,
    health: { status: "healthy" },
    capabilities: ["marketing.scout"],
    grantedScopes: ["public_forum.read"],
  } as unknown as IntegrationConnection;
  const app = {
    id: applicationId,
    companyId,
    status: "active",
    controls: {
      modelActionsEnabled: true,
      externalActionsEnabled: true,
      publishingEnabled: false,
    },
    configuration: {
      contentReviewPolicy: { claimSensitivePhrases: ["Sensitive Phrase"] },
    },
  } as unknown as ApplicationExecutionState;
  let currentLifecycle = options.knownLifecycle ?? null;
  const recordMention = vi.fn(async (rawState: unknown) => {
    const state = rawState as { lifecycle: "active" | "deleted" };
    expect(state).toBeDefined();
    currentLifecycle = state.lifecycle;
    return "created" as "created" | "unchanged";
  });
  const get = vi.fn(async () => connection);
  const lookup = vi.fn(async () => [{ address: "8.8.8.8", family: 4 }]);
  const request = vi.fn(async (url: URL) => {
    if (url.pathname.startsWith("/t/") && options.topicTransportFailure)
      throw new Error("fixture transport failure");
    return {
      statusCode:
        url.pathname.startsWith("/t/") && options.topicStatus
          ? options.topicStatus
          : 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: (async function* () {
        if (!url.pathname.startsWith("/t/")) yield Buffer.from(html);
      })(),
      close: vi.fn(async () => undefined),
    };
  });
  const authorityDependencies = {
    connections: { get },
    applicationCompanyId: async () => companyId,
  };
  const logger = { warn: vi.fn() } as never;
  const executor = createPublicForumMarketScoutingSourceExecutor({
    authority: authorityDependencies,
    socialListening: {
      getMentionEvidenceState: vi.fn(async () =>
        currentLifecycle ? ({ lifecycle: currentLifecycle } as never) : null,
      ),
      recordMention,
    } as unknown as Pick<
      SocialListeningStore,
      "getMentionEvidenceState" | "recordMention"
    >,
    loadApplication: async () => app,
    isStopped: async () => false,
    logger,
    now: () => new Date("2026-11-08T12:00:00.000Z"),
    readerDependencies: { lookup, request },
  });
  return {
    executor,
    recordMention,
    get,
    lookup,
    request,
    authorityDependencies,
    getCurrentLifecycle: () => currentLifecycle,
  };
}

describe("public forum scouting intake", () => {
  it("persists only bounded redacted snippet evidence with source provenance", async () => {
    const { executor, recordMention, request } = setup();
    const result = await executor.executeSource({
      applicationId,
      companyId,
      runId,
      cycleKey: "cycle-1",
      policyRevision: 1,
      policyDigest: "a".repeat(64),
      source,
      remaining: {
        searches: 0,
        pageReads: 1,
        candidates: 5,
        maxCostMicros: "500000",
      },
      signal: new AbortController().signal,
    });

    expect(request).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      outcome: "succeeded",
      coverage: "snippet",
      searchCount: 0,
      pageReadCount: 1,
      candidateCount: 1,
      costStatus: "confirmed",
      costMicros: "0",
      latestSourceAt: null,
    });
    expect(result.evidenceIds).toHaveLength(1);
    const stored = recordMention.mock.calls[0]?.[0];
    expect(stored?.provider).toBe("public-forum");
    expect(stored?.evidence.source).toBe("social_listening:public_forum");
    expect(stored?.evidence.content).toMatchObject({
      kind: "public_discussion",
      coverage: "discovered_snippet",
      sourceTime: null,
      lifecycle: "active",
      untrusted: true,
      query: "local match: mushroom cultivation",
    });
    expect(JSON.stringify(stored?.evidence.content)).not.toContain(
      "Sensitive Phrase",
    );
  });

  it("uses the same fail-closed authority resolver for source readiness", async () => {
    const { authorityDependencies } = setup();
    const resolver = createPublicForumMarketScoutingSourceAuthority(
      authorityDependencies,
    );
    await expect(
      resolver.resolve({
        applicationId: "66666666-6666-4666-8666-666666666666",
        source,
      }),
    ).resolves.toMatchObject({ readiness: "access_needed" });
  });

  it("keeps topic identity stable when a source changes its display slug", async () => {
    const { executor, recordMention } = setup({
      html: '<html><body><a href="/t/255615/Old-title">Mushroom cultivation one</a><a href="/t/255615/New-title">Mushroom cultivation one</a></body></html>',
    });
    recordMention
      .mockResolvedValueOnce("created")
      .mockResolvedValueOnce("unchanged");
    const result = await executor.executeSource({
      applicationId,
      companyId,
      runId,
      cycleKey: "cycle-2",
      policyRevision: 1,
      policyDigest: "a".repeat(64),
      source,
      remaining: {
        searches: 0,
        pageReads: 1,
        candidates: 5,
        maxCostMicros: "500000",
      },
      signal: new AbortController().signal,
    });
    const first = recordMention.mock.calls[0]?.[0].externalKeySha256;
    const second = recordMention.mock.calls[1]?.[0].externalKeySha256;
    const firstDigest =
      recordMention.mock.calls[0]?.[0].normalizedContentSha256;
    const secondDigest =
      recordMention.mock.calls[1]?.[0].normalizedContentSha256;
    expect(first).toBeTruthy();
    expect(second).toBe(first);
    expect(secondDigest).toBe(firstDigest);
    expect(result).toMatchObject({ candidateCount: 2, duplicateCount: 1 });
    expect(result.evidenceIds).toHaveLength(1);
  });

  it.each([
    [404, "active", "deleted", 1],
    [404, "deleted", "deleted", 0],
    [404, null, null, 0],
    [410, "active", "deleted", 1],
    [410, "deleted", "deleted", 0],
    [410, null, null, 0],
  ] as const)(
    "suppresses active evidence on %i for %s topics",
    async (topicStatus, knownLifecycle, expectedLifecycle, expectedWrites) => {
      const { executor, recordMention, getCurrentLifecycle } = setup({
        topicStatus,
        knownLifecycle,
      });
      const result = await executor.executeSource({
        applicationId,
        companyId,
        runId,
        cycleKey: `cycle-${String(topicStatus)}-${knownLifecycle ?? "absent"}`,
        policyRevision: 1,
        policyDigest: "a".repeat(64),
        source,
        remaining: {
          searches: 0,
          pageReads: 2,
          candidates: 5,
          maxCostMicros: "500000",
        },
        signal: new AbortController().signal,
      });
      expect(recordMention).toHaveBeenCalledTimes(expectedWrites);
      expect(getCurrentLifecycle()).toBe(expectedLifecycle);
      if (expectedWrites) {
        expect(recordMention.mock.calls[0]?.[0].lifecycle).toBe("deleted");
        expect(recordMention.mock.calls[0]?.[0].evidence.content).toMatchObject(
          {
            lifecycle: "deleted",
            excerpt: null,
            title: null,
          },
        );
      }
      expect(result).toMatchObject({
        outcome: expectedWrites ? "partial" : "failed",
        pageReadCount: 2,
        evidenceIds: [],
      });
    },
  );

  it.each([
    { label: "403", topicStatus: 403 },
    { label: "transport failure", topicTransportFailure: true },
  ] as const)("does not treat %s as deletion", async (failure) => {
    const { executor, recordMention, getCurrentLifecycle } = setup({
      knownLifecycle: "active",
      topicStatus: "topicStatus" in failure ? failure.topicStatus : undefined,
      topicTransportFailure:
        "topicTransportFailure" in failure
          ? failure.topicTransportFailure
          : undefined,
    });
    const result = await executor.executeSource({
      applicationId,
      companyId,
      runId,
      cycleKey: "cycle-nondeletion-failure",
      policyRevision: 1,
      policyDigest: "a".repeat(64),
      source,
      remaining: {
        searches: 0,
        pageReads: 2,
        candidates: 5,
        maxCostMicros: "500000",
      },
      signal: new AbortController().signal,
    });
    expect(recordMention).toHaveBeenCalledOnce();
    expect(recordMention.mock.calls[0]?.[0].lifecycle).toBe("active");
    expect(getCurrentLifecycle()).toBe("active");
    expect(result.evidenceIds).toHaveLength(1);
    expect(result.outcome).toBe("partial");
  });
});
