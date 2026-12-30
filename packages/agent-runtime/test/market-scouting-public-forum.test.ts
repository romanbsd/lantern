import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    topicStatus?: number | undefined;
    knownLifecycle?: "active" | "deleted" | null;
    topicTransportFailure?: boolean | undefined;
    firepandaCommand?: string;
    isCurrentPolicy?: (input: {
      applicationId: string;
      companyId: string;
      policyRevision: number;
      policyDigest: string;
    }) => Promise<boolean>;
    omitCurrentPolicy?: boolean;
    changePolicyAfterThreadRead?: "pause" | "revision";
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
  let currentPolicyActive = true;
  let currentPolicyRevision = 1;
  let currentPolicyDigest = "a".repeat(64);
  const recordMention = vi.fn(
    async (rawState: Parameters<SocialListeningStore["recordMention"]>[0]) => {
      const state = rawState;
      expect(state).toBeDefined();
      currentLifecycle = state.lifecycle;
      return "created" as "created" | "unchanged";
    },
  );
  const get = vi.fn(async () => connection);
  const lookup = vi.fn(async () => [{ address: "8.8.8.8", family: 4 }]);
  const request = vi.fn(async (url: URL) => {
    if (
      url.pathname.startsWith("/t/") &&
      options.changePolicyAfterThreadRead === "pause"
    )
      currentPolicyActive = false;
    if (
      url.pathname.startsWith("/t/") &&
      options.changePolicyAfterThreadRead === "revision"
    ) {
      currentPolicyRevision = 2;
      currentPolicyDigest = "b".repeat(64);
    }
    if (url.pathname.startsWith("/t/") && options.topicTransportFailure)
      throw new Error("fixture transport failure");
    return {
      statusCode:
        url.pathname.startsWith("/t/") && options.topicStatus
          ? options.topicStatus
          : 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: (async function* () {
        if (url.pathname.startsWith("/t/"))
          yield Buffer.from(
            "<html><main><p>This original mushroom cultivation thread contains a detailed discussion of growing fungi, preparing substrate, maintaining humidity, and sharing careful observations with other community members.</p></main></html>",
          );
        else yield Buffer.from(html);
      })(),
      close: vi.fn(async () => undefined),
    };
  });
  const authorityDependencies = {
    connections: { get },
    applicationCompanyId: async () => companyId,
  };
  const logger = { warn: vi.fn() } as never;
  const executorDependencies = {
    authority: authorityDependencies,
    ...(options.firepandaCommand
      ? {
          firepandaCommand: options.firepandaCommand,
          firepandaLightpandaCommand: "/usr/bin/true",
        }
      : {}),
    ...(options.omitCurrentPolicy
      ? {}
      : {
          isCurrentPolicy:
            options.isCurrentPolicy ??
            (async ({
              applicationId: checkedApplicationId,
              companyId: checkedCompanyId,
              policyRevision,
              policyDigest,
            }) =>
              checkedApplicationId === applicationId &&
              checkedCompanyId === companyId &&
              currentPolicyActive &&
              policyRevision === currentPolicyRevision &&
              policyDigest === currentPolicyDigest),
        }),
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
  };
  const executor = createPublicForumMarketScoutingSourceExecutor(
    executorDependencies as Parameters<
      typeof createPublicForumMarketScoutingSourceExecutor
    >[0],
  );
  return {
    executor,
    recordMention,
    get,
    lookup,
    request,
    authorityDependencies,
    logger,
    getCurrentLifecycle: () => currentLifecycle,
  };
}

async function createSearchFixture(
  rows: readonly { title: string; url: string; description: string }[],
) {
  const directory = await mkdtemp(join(tmpdir(), "lantern-forum-search-"));
  const command = join(directory, "firepanda-fixture");
  const calls = join(directory, "calls.jsonl");
  const output = { success: true, data: { web: rows } };
  const source = `#!${process.execPath}
const fs = require("node:fs");
const readline = require("node:readline");
const payload = ${JSON.stringify(output)};
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let request;
  try { request = JSON.parse(line); } catch { return; }
  if (!Object.hasOwn(request, "id")) return;
  let result;
  if (request.method === "initialize") result = {
    protocolVersion: "2025-03-26", capabilities: { tools: {} },
    serverInfo: { name: "fixture", version: "1" },
  };
  else if (request.method === "tools/list") result = { tools: [{
    name: "search", description: "search", inputSchema: { type: "object", properties: {} },
  }] };
  else if (request.method === "tools/call") result = {
    content: [{ type: "text", text: JSON.stringify(payload) }], isError: false,
  };
  if (request.method === "tools/call") fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(request.params.arguments) + "\\n");
  if (result) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\\n");
  });
`;
  await writeFile(command, source, { mode: 0o700 });
  await chmod(command, 0o700);
  return { command, calls, directory };
}

describe("public forum scouting intake", () => {
  it("uses Firepanda search, validates the topic, reads the original, then records evidence", async () => {
    const search = await createSearchFixture([
      {
        title: "Mushroom cultivation journal",
        url: "https://permies.com/t/255615/Show-fungus",
        description:
          "A discussion about mushroom cultivation and grow journal practice.",
      },
      {
        title: "Mushroom cultivation journal alias",
        url: "https://permies.com/t/255615/Another-title",
        description:
          "A discussion about mushroom cultivation and grow journal practice.",
      },
    ]);
    try {
      const { executor, request, recordMention } = setup({
        firepandaCommand: search.command,
      });
      const result = await executor.executeSource({
        applicationId,
        companyId,
        runId,
        cycleKey: "search-cycle",
        policyRevision: 1,
        policyDigest: "a".repeat(64),
        source: MarketScoutingSourcePolicySchema.parse({
          ...source,
          queries: ["mushroom cultivation", "grow journal"],
          maxSearches: 2,
        }),
        remaining: {
          searches: 2,
          pageReads: 2,
          candidates: 5,
          maxCostMicros: "500000",
        },
        signal: new AbortController().signal,
      });
      expect(request).toHaveBeenCalledTimes(1);
      expect(request.mock.calls[0]?.[0].href).toBe(
        "https://permies.com/t/255615/Show-fungus",
      );
      expect(result, JSON.stringify(result)).toMatchObject({
        outcome: "succeeded",
        searchCount: 2,
        pageReadCount: 1,
        candidateCount: 1,
        duplicateCount: 3,
        coverage: "full",
      });
      const queries = (await readFile(search.calls, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { query: string });
      expect(queries).toEqual([
        {
          query: 'site:permies.com "mushroom cultivation"',
          limit: 5,
          timeout: 15_000,
        },
        { query: 'site:permies.com "grow journal"', limit: 5, timeout: 15_000 },
      ]);
      expect(recordMention).toHaveBeenCalledTimes(1);
      const stored = recordMention.mock.calls[0]?.[0];
      expect(stored?.evidence.content).toMatchObject({
        coverage: "original_thread",
        query: "Firepanda search: mushroom cultivation",
        sourceUrl: "https://permies.com/t/255615/Show-fungus",
      });
    } finally {
      await rm(search.directory, { recursive: true, force: true });
    }
  });

  it("retains an exact 300-character configured query in search evidence", async () => {
    const query = `mushroom grow journal${"x".repeat(279)}`;
    expect(query).toHaveLength(300);
    const search = await createSearchFixture([
      {
        title: "How to keep a mushroom grow journal",
        url: "https://permies.com/t/255616/grow-journal",
        description: `${query} discussion and growing notes.`,
      },
    ]);
    try {
      const { executor, recordMention } = setup({
        firepandaCommand: search.command,
      });
      await executor.executeSource({
        applicationId,
        companyId,
        runId,
        cycleKey: "long-search-cycle",
        policyRevision: 1,
        policyDigest: "a".repeat(64),
        source: MarketScoutingSourcePolicySchema.parse({
          ...source,
          queries: [query],
          maxSearches: 1,
        }),
        remaining: {
          searches: 1,
          pageReads: 2,
          candidates: 5,
          maxCostMicros: "500000",
        },
        signal: new AbortController().signal,
      });
      const stored = recordMention.mock.calls[0]?.[0];
      expect(stored?.evidence.content).toMatchObject({ query });
    } finally {
      await rm(search.directory, { recursive: true, force: true });
    }
  });

  it("fails closed in category mode when the current-policy guard is missing", async () => {
    const { executor, request, recordMention } = setup({
      omitCurrentPolicy: true,
    });
    const result = await executor.executeSource({
      applicationId,
      companyId,
      runId,
      cycleKey: "category-without-policy-guard",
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
    expect(result).toMatchObject({
      outcome: "blocked",
      errorCode: "policy_recheck_unavailable",
    });
    expect(request).not.toHaveBeenCalled();
    expect(recordMention).not.toHaveBeenCalled();
  });
  it.each(["pause", "revision"] as const)(
    "blocks category evidence when the current policy %s after the thread read",
    async (changePolicyAfterThreadRead) => {
      const { executor, request, recordMention } = setup({
        changePolicyAfterThreadRead,
      });
      const result = await executor.executeSource({
        applicationId,
        companyId,
        runId,
        cycleKey: `category-policy-${changePolicyAfterThreadRead}`,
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
      expect(result).toMatchObject({
        outcome: "failed",
        searchCount: 0,
        pageReadCount: 2,
        errorCode: "source_controls_changed",
      });
      expect(request).toHaveBeenCalledTimes(2);
      expect(recordMention).not.toHaveBeenCalled();
    },
  );
  it("counts failed searches and does not substitute category discovery", async () => {
    const { executor, request } = setup({
      firepandaCommand: join(tmpdir(), "missing-firepanda-runtime"),
    });
    const result = await executor.executeSource({
      applicationId,
      companyId,
      runId,
      cycleKey: "failed-search-cycle",
      policyRevision: 1,
      policyDigest: "a".repeat(64),
      source: MarketScoutingSourcePolicySchema.parse({
        ...source,
        maxSearches: 1,
      }),
      remaining: {
        searches: 1,
        pageReads: 2,
        candidates: 5,
        maxCostMicros: "500000",
      },
      signal: new AbortController().signal,
    });
    expect(result, JSON.stringify(result)).toMatchObject({
      outcome: "failed",
      searchCount: 1,
      pageReadCount: 0,
    });
    expect(request).not.toHaveBeenCalled();
  });

  it("drops off-host search results and stops before read or persistence if policy changes", async () => {
    const malicious = await createSearchFixture([
      {
        title: "Mushroom cultivation",
        url: "https://permies.com.evil.example/t/255615/Show-fungus",
        description: "A discussion about mushroom cultivation.",
      },
    ]);
    try {
      const { executor, request, recordMention } = setup({
        firepandaCommand: malicious.command,
      });
      const result = await executor.executeSource({
        applicationId,
        companyId,
        runId,
        cycleKey: "malicious-search-cycle",
        policyRevision: 1,
        policyDigest: "a".repeat(64),
        source: MarketScoutingSourcePolicySchema.parse({
          ...source,
          maxSearches: 1,
        }),
        remaining: {
          searches: 1,
          pageReads: 2,
          candidates: 5,
          maxCostMicros: "500000",
        },
        signal: new AbortController().signal,
      });
      expect(result, JSON.stringify(result)).toMatchObject({
        outcome: "empty",
        searchCount: 1,
        candidateCount: 0,
      });
      expect(request).not.toHaveBeenCalled();
      expect(recordMention).not.toHaveBeenCalled();
    } finally {
      await rm(malicious.directory, { recursive: true, force: true });
    }

    const search = await createSearchFixture([
      {
        title: "Mushroom cultivation journal",
        url: "https://permies.com/t/255615/Show-fungus",
        description: "A discussion about mushroom cultivation.",
      },
    ]);
    try {
      let policyChecks = 0;
      const { executor, request, recordMention } = setup({
        firepandaCommand: search.command,
        isCurrentPolicy: async () => ++policyChecks < 2,
      });
      const result = await executor.executeSource({
        applicationId,
        companyId,
        runId,
        cycleKey: "changed-policy-cycle",
        policyRevision: 1,
        policyDigest: "a".repeat(64),
        source: MarketScoutingSourcePolicySchema.parse({
          ...source,
          maxSearches: 1,
        }),
        remaining: {
          searches: 1,
          pageReads: 2,
          candidates: 5,
          maxCostMicros: "500000",
        },
        signal: new AbortController().signal,
      });
      expect(result, JSON.stringify(result)).toMatchObject({
        outcome: "failed",
        searchCount: 1,
        candidateCount: 0,
      });
      expect(request).not.toHaveBeenCalled();
      expect(recordMention).not.toHaveBeenCalled();
    } finally {
      await rm(search.directory, { recursive: true, force: true });
    }
  });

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
          : false,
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
