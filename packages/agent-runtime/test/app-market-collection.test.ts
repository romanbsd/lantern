import type {
  Evidence,
  IntegrationConnection,
  JsonValue,
  Run,
} from "@lantern/company-model";
import {
  appMarketAccountIdentity,
  appMarketAdapterRevision,
  appMarketCollectionCapability,
  appMarketReadScope,
  AppMarketCollectionInputSchema,
  ObservationSchema,
  StoreListingSnapshotSchema,
  type AppMarketResult,
  type Observation,
  type Opportunity,
  type StoreListingSnapshot,
} from "@lantern/contracts";
import { canonicalSha256, type LifecycleSnapshot } from "@lantern/db";
import { describe, expect, it, vi } from "vitest";
import {
  createAppMarketCollectionHandler,
  deriveAppMarketOpportunities,
  deriveRankCheckpoints,
  listingContainsKeywordPhrase,
  type AppMarketEvidenceStore,
  type AppMarketLifecycleStore,
} from "../src/app-market-collection.js";
import { isNonRetryableAgentError } from "../src/execution-error.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const connectionId = "55555555-5555-4555-8555-555555555555";
const input = {
  connectionId,
  idempotencyKey: "market-2026-09-08",
  country: "US",
  freshnessDays: 14,
  operation: { kind: "market_map", keyword: "mushroom growing" },
} as const;
const connection: IntegrationConnection = {
  id: connectionId,
  type: "integration_connection",
  schemaVersion: "1.0.0",
  companyId,
  applicationId,
  createdAt: "2026-09-08T10:00:00Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "44444444-4444-4444-8444-444444444444",
  causationId: null,
  correlationId: null,
  provenance: [],
  scope: "application",
  provider: "app-market-mcp",
  displayName: "Apple public market",
  capabilities: [appMarketCollectionCapability],
  secretRef: null,
  grantedScopes: [appMarketReadScope],
  accountIdentity: appMarketAccountIdentity,
  manifestRevision: appMarketAdapterRevision,
  enabled: true,
  health: { status: "healthy", code: null, message: null, retryAt: null },
  lastCheckedAt: "2026-09-08T10:00:00Z",
  updatedAt: "2026-09-08T10:00:00Z",
};
const run: Run = {
  type: "run",
  schemaVersion: "1.0.0",
  id: "22222222-2222-4222-8222-222222222222",
  companyId,
  applicationId,
  createdAt: "2026-09-08T10:00:00Z",
  createdBy: { kind: "human", id: "operator" },
  traceId: "44444444-4444-4444-8444-444444444444",
  causationId: null,
  correlationId: null,
  provenance: [],
  role: "aso-release-manager",
  capability: appMarketCollectionCapability,
  status: "running",
  input: input as JsonValue,
  output: null,
  error: null,
  parentRunId: null,
  startedAt: "2026-09-08T10:00:00Z",
  completedAt: null,
};
const result: AppMarketResult = {
  provider: "app-market-mcp",
  adapterRevision: appMarketAdapterRevision,
  observedAt: "2026-09-08T10:01:00.000Z",
  country: "US",
  kind: "app_store_market_map",
  coverageLimit: 200,
  query: { kind: "market_map", keyword: "mushroom growing" },
  data: {
    keyword: "mushroom growing",
    resultCount: 73,
    topApps: [{ rank: 1, appId: "456", name: "Grow App" }],
  },
};

function snapshot(
  observations: Observation[],
  opportunities: Opportunity[],
): LifecycleSnapshot {
  return { observations, opportunities, hypotheses: [], experiments: [] };
}
function harness(
  patch: Partial<IntegrationConnection> = {},
  configuration: unknown = {
    productSummary: "A mushroom cultivation application.",
    stores: { appleAppId: "123", googlePlayPackage: null },
  },
  listingContext?: {
    listings: {
      requireSnapshot: (
        applicationId: string,
        snapshotId: string,
      ) => Promise<StoreListingSnapshot>;
      latestSnapshot: (
        applicationId: string,
        platform: "apple_app_store",
        externalAppId: string,
      ) => Promise<StoreListingSnapshot | null>;
    };
    evidence: {
      getManyForModel: (
        applicationId: string,
        evidenceIds: readonly string[],
      ) => Promise<readonly Evidence[]>;
    };
  },
  collectedResult: AppMarketResult = result,
) {
  const evidence: Evidence[] = [];
  const observations: Observation[] = [];
  const opportunities: Opportunity[] = [];
  const rankCheckpoints: unknown[] = [];
  const record = vi.fn<AppMarketEvidenceStore["record"]>(async (value) => {
    const old = evidence.find((item) => item.id === value.id);
    if (old) return old;
    evidence.push(value);
    return value;
  });
  const createObservation = vi.fn<AppMarketLifecycleStore["createObservation"]>(
    async (value) => {
      observations.push(value);
      return value;
    },
  );
  const ensureOpportunityCandidate = vi.fn<
    AppMarketLifecycleStore["ensureOpportunityCandidate"]
  >(async (value) => {
    const existing = opportunities.find(
      (item) =>
        item.derivation?.deduplicationKey ===
          value.derivation?.deduplicationKey &&
        Date.parse(value.observedAt) <
          Date.parse(item.derivation?.cooldownUntil ?? ""),
    );
    if (existing) return { opportunity: existing, created: false };
    opportunities.push(value);
    return { opportunity: value, created: true };
  });
  const collect = vi.fn(async () => collectedResult);
  const recordRanks = vi.fn(async (values: readonly unknown[]) => {
    for (const value of values) {
      if (
        !rankCheckpoints.some(
          (item) =>
            (item as { id: string }).id === (value as { id: string }).id,
        )
      )
        rankCheckpoints.push(value);
    }
  });
  return {
    evidence,
    observations,
    opportunities,
    rankCheckpoints,
    record,
    createObservation,
    collect,
    recordRanks,
    handler: createAppMarketCollectionHandler({
      connections: { get: async () => ({ ...connection, ...patch }) },
      evidence: { record },
      lifecycle: {
        snapshot: async () => snapshot(observations, opportunities),
        createObservation,
        ensureOpportunityCandidate,
      },
      rankHistory: {
        record: recordRanks,
      },
      loadConfiguration: async () => configuration,
      collect,
      ...(listingContext ? { listingContext } : {}),
      now: () => new Date("2026-09-08T10:02:00Z"),
    }),
  };
}
async function execute(
  handler: ReturnType<typeof createAppMarketCollectionHandler>,
  requestInput: JsonValue = input as JsonValue,
) {
  const progress: unknown[] = [];
  const output = await handler({
    run: { ...run, input: requestInput },
    progress: async (value) => void progress.push(value),
    isCancellationRequested: async () => false,
  });
  return { output, progress };
}

const listingSnapshot = StoreListingSnapshotSchema.parse({
  id: "77777777-7777-4777-8777-777777777777",
  applicationId,
  platform: "apple_app_store",
  externalAppId: "123",
  version: 3,
  sourceRevision: "apple:current:3",
  revisionSha256: "a".repeat(64),
  sourceUpdatedAt: null,
  collectedAt: "2026-09-08T09:55:00.000Z",
  evidenceIds: ["88888888-8888-4888-8888-888888888888"],
  content: {
    defaultLocale: "en-US",
    localizations: [
      {
        locale: "en-US",
        name: "Mycologist",
        subtitle: null,
        shortDescription: null,
        fullDescription: null,
        promotionalText: null,
        keywords: [],
        releaseNotes: null,
      },
    ],
    screenshots: [],
    rating: null,
    reviews: [],
  },
  createdBy: "operator",
  createdAt: "2026-09-08T09:55:00.000Z",
});

function listingEvidence(overrides: Partial<Evidence> = {}): Evidence {
  return {
    id: listingSnapshot.evidenceIds[0]!,
    type: "evidence",
    schemaVersion: "1.0.0",
    companyId,
    applicationId,
    createdAt: "2026-09-08T09:54:00.000Z",
    createdBy: { kind: "human", id: "operator" },
    traceId: run.traceId,
    causationId: null,
    correlationId: null,
    provenance: [],
    source: "aso:apple_store_listing",
    observedAt: "2026-09-08T09:54:00.000Z",
    content: {},
    contentSha256: "b".repeat(64),
    confidence: 1,
    sensitivity: "public",
    artifactId: null,
    expiresAt: "2026-09-22T09:54:00.000Z",
    ...overrides,
  };
}

function listingStores(
  options: {
    snapshot?: StoreListingSnapshot;
    latestSnapshot?: StoreListingSnapshot | null;
    evidence?: readonly Evidence[];
  } = {},
) {
  const selected = options.snapshot ?? listingSnapshot;
  const evidence = options.evidence ?? [listingEvidence()];
  const requireSnapshot = vi.fn(async () => selected);
  const latestSnapshot = vi.fn(async () =>
    options.latestSnapshot === undefined ? selected : options.latestSnapshot,
  );
  const getManyForModel = vi.fn(async () => evidence);
  return {
    bundle: {
      listings: { requireSnapshot, latestSnapshot },
      evidence: { getManyForModel },
    },
    requireSnapshot,
    latestSnapshot,
    getManyForModel,
  };
}

const boundInput = {
  ...input,
  listingContext: {
    snapshotId: listingSnapshot.id,
    locale: "en-US",
  },
} as const;

describe("app-market collection capability", () => {
  it("accepts only a strict explicit snapshot and locale context", () => {
    expect(
      AppMarketCollectionInputSchema.parse({
        ...input,
        listingContext: {
          snapshotId: listingSnapshot.id,
          locale: "en-US",
        },
      }).listingContext,
    ).toEqual({ snapshotId: listingSnapshot.id, locale: "en-US" });
    expect(() =>
      AppMarketCollectionInputSchema.parse({
        ...input,
        listingContext: { snapshotId: "bad", locale: "en-US" },
      }),
    ).toThrow();
    expect(() =>
      AppMarketCollectionInputSchema.parse({
        ...input,
        listingContext: {
          snapshotId: listingSnapshot.id,
          locale: "en-US",
          inferFromCountry: true,
        },
      }),
    ).toThrow();
  });

  it.each([
    ["name", { name: "MUSHROOM\u00a0GROWING journal" }],
    ["subtitle", { subtitle: "Mushroom growing for every garden" }],
    ["individual keyword", { keywords: ["mushroom growing"] }],
  ])(
    "normalizes a full keyword phrase within the %s field",
    (_field, patch) => {
      const selected = StoreListingSnapshotSchema.parse({
        ...listingSnapshot,
        content: {
          ...listingSnapshot.content,
          localizations: listingSnapshot.content.localizations.map((item) => ({
            ...item,
            ...patch,
          })),
        },
      });
      expect(
        listingContainsKeywordPhrase(
          selected,
          "en-US",
          "  mushroom  growing  ",
        ),
      ).toBe(true);
    },
  );

  it("does not concatenate localized fields to satisfy a keyword phrase", () => {
    const selected = StoreListingSnapshotSchema.parse({
      ...listingSnapshot,
      content: {
        ...listingSnapshot.content,
        localizations: listingSnapshot.content.localizations.map((item) => ({
          ...item,
          name: "mushroom",
          subtitle: "growing",
          keywords: [],
        })),
      },
    });
    expect(
      listingContainsKeywordPhrase(selected, "en-US", "mushroom growing"),
    ).toBe(false);
  });

  it("does no listing or listing-evidence reads for the legacy unbound request", async () => {
    const stores = listingStores();
    const state = harness({}, undefined, stores.bundle);
    const { output } = await execute(state.handler);
    expect(stores.requireSnapshot).not.toHaveBeenCalled();
    expect(stores.latestSnapshot).not.toHaveBeenCalled();
    expect(stores.getManyForModel).not.toHaveBeenCalled();
    expect(output).toMatchObject({
      observationIds: [state.observations[0]?.id],
      opportunityIds: [state.opportunities[0]?.id],
    });
    expect(state.observations[0]?.evidenceIds).toEqual([state.evidence[0]?.id]);
    expect(state.opportunities[0]?.derivation?.ruleId).toBe(
      "aso.keyword_visibility_gap",
    );
  });

  it("emits a deterministic listing-bound candidate with both source lineages", async () => {
    const stores = listingStores();
    const state = harness({}, undefined, stores.bundle);
    const { output } = await execute(state.handler, boundInput as JsonValue);
    expect(stores.requireSnapshot).toHaveBeenCalledTimes(2);
    expect(stores.latestSnapshot).toHaveBeenCalledTimes(2);
    expect(stores.getManyForModel).toHaveBeenCalledTimes(2);
    expect(stores.getManyForModel).toHaveBeenCalledWith(applicationId, [
      listingSnapshot.evidenceIds[0],
    ]);
    expect(state.observations[0]).toMatchObject({
      evidenceIds: [state.evidence[0]?.id, listingSnapshot.evidenceIds[0]],
      statement: expect.stringContaining(listingSnapshot.id),
    });
    expect(state.observations[0]?.statement).toContain(
      listingSnapshot.revisionSha256,
    );
    expect(state.observations[0]?.statement).toContain("en-US");
    expect(state.opportunities).toHaveLength(1);
    expect(state.opportunities[0]).toMatchObject({
      observationIds: [state.observations[0]?.id],
      confidence: 0.65,
      whyNow: expect.stringContaining(listingSnapshot.id),
      productConnection: expect.stringContaining(
        listingSnapshot.revisionSha256,
      ),
      derivation: {
        method: "deterministic",
        ruleId: "aso.listing_keyword_visibility_gap",
        ruleVersion: "1.0.0",
        deduplicationKey: expect.stringContaining("en-US:mushroom growing"),
      },
    });
    expect(state.opportunities[0]?.whyNow).toContain("operator assumption");
    expect(state.opportunities[0]?.suggestedHypothesis).toContain(
      "two post-change checkpoints",
    );
    expect(state.opportunities[0]?.suggestedHypothesis).not.toMatch(
      /conversion|attribution/i,
    );
    expect(output).toMatchObject({
      opportunityIds: [state.opportunities[0]?.id],
    });

    await execute(state.handler, boundInput as JsonValue);
    expect(state.evidence).toHaveLength(1);
    expect(state.observations).toHaveLength(1);
    expect(state.opportunities).toHaveLength(1);
  });

  it.each([
    [
      "no competitor in the bounded result",
      [{ rank: 14, appId: "123", name: "Mycologist" }],
    ],
    [
      "subject already in the top ten",
      [{ rank: 1, appId: "123", name: "Mycologist" }],
    ],
  ])("does not emit a listing candidate with %s", async (_name, topApps) => {
    const stores = listingStores();
    const state = harness({}, undefined, stores.bundle, {
      ...result,
      data: { ...result.data, resultCount: topApps.length, topApps },
    });
    await execute(state.handler, boundInput as JsonValue);
    expect(state.collect).toHaveBeenCalledOnce();
    expect(state.evidence).toHaveLength(1);
    expect(state.observations).toHaveLength(1);
    expect(state.opportunities).toEqual([]);
  });

  it.each([
    ["name", { name: "  MUSHROOM\u00a0GROWING journal " }],
    ["subtitle", { subtitle: "Mushroom growing for every garden" }],
    ["individual keyword", { keywords: ["mushroom growing"] }],
  ])(
    "suppresses a bound candidate when the phrase appears in the %s",
    async (_field, patch) => {
      const localizations = listingSnapshot.content.localizations.map(
        (item) => ({
          ...item,
          ...patch,
        }),
      );
      const selected = StoreListingSnapshotSchema.parse({
        ...listingSnapshot,
        content: { ...listingSnapshot.content, localizations },
      });
      const stores = listingStores({ snapshot: selected });
      const state = harness({}, undefined, stores.bundle);
      await execute(state.handler, boundInput as JsonValue);
      expect(state.opportunities).toEqual([]);
    },
  );

  it("does not join listing fields when matching a complete keyword phrase", async () => {
    const selected = StoreListingSnapshotSchema.parse({
      ...listingSnapshot,
      content: {
        ...listingSnapshot.content,
        localizations: listingSnapshot.content.localizations.map((item) => ({
          ...item,
          name: "mushroom",
          subtitle: "growing",
          keywords: [],
        })),
      },
    });
    const state = harness(
      {},
      undefined,
      listingStores({ snapshot: selected }).bundle,
    );
    await execute(state.handler, boundInput as JsonValue);
    expect(state.opportunities).toHaveLength(1);
  });

  it.each([
    ["missing bundle", undefined],
    ["unavailable listing evidence", listingStores({ evidence: [] }).bundle],
    [
      "foreign company evidence",
      listingStores({
        evidence: [
          listingEvidence({
            companyId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          }),
        ],
      }).bundle,
    ],
    [
      "future evidence",
      listingStores({
        evidence: [listingEvidence({ observedAt: "2026-09-08T10:03:00.000Z" })],
      }).bundle,
    ],
    [
      "private evidence",
      listingStores({
        evidence: [listingEvidence({ sensitivity: "confidential" })],
      }).bundle,
    ],
    [
      "foreign application snapshot",
      listingStores({
        snapshot: StoreListingSnapshotSchema.parse({
          ...listingSnapshot,
          applicationId: "99999999-9999-4999-8999-999999999999",
        }),
      }).bundle,
    ],
    [
      "wrong platform",
      listingStores({
        snapshot: StoreListingSnapshotSchema.parse({
          ...listingSnapshot,
          platform: "google_play",
        }),
      }).bundle,
    ],
    [
      "wrong configured app",
      listingStores({
        snapshot: StoreListingSnapshotSchema.parse({
          ...listingSnapshot,
          externalAppId: "456",
        }),
      }).bundle,
    ],
    [
      "wrong locale",
      listingStores({
        snapshot: StoreListingSnapshotSchema.parse({
          ...listingSnapshot,
          content: {
            ...listingSnapshot.content,
            defaultLocale: "fr-FR",
            localizations: listingSnapshot.content.localizations.map(
              (item) => ({ ...item, locale: "fr-FR" }),
            ),
          },
        }),
      }).bundle,
    ],
    [
      "stale listing snapshot",
      listingStores({
        snapshot: StoreListingSnapshotSchema.parse({
          ...listingSnapshot,
          collectedAt: "2026-08-20T09:55:00.000Z",
        }),
      }).bundle,
    ],
    [
      "future listing snapshot",
      listingStores({
        snapshot: StoreListingSnapshotSchema.parse({
          ...listingSnapshot,
          collectedAt: "2026-09-08T10:03:00.000Z",
        }),
      }).bundle,
    ],
  ])(
    "refuses bound context with %s before provider dispatch and writes",
    async (_name, stores) => {
      const state = harness({}, undefined, stores);
      await expect(
        execute(state.handler, boundInput as JsonValue),
      ).rejects.toSatisfy(isNonRetryableAgentError);
      expect(state.collect).not.toHaveBeenCalled();
      expect(state.record).not.toHaveBeenCalled();
      expect(state.recordRanks).not.toHaveBeenCalled();
      expect(state.createObservation).not.toHaveBeenCalled();
      expect(state.opportunities).toEqual([]);
    },
  );

  it("refuses a selected snapshot when a higher version exists, before dispatch", async () => {
    const newer = StoreListingSnapshotSchema.parse({
      ...listingSnapshot,
      id: "79797979-7979-4797-8797-797979797979",
      version: listingSnapshot.version + 1,
      revisionSha256: "c".repeat(64),
    });
    const stores = listingStores({ latestSnapshot: newer });
    const state = harness({}, undefined, stores.bundle);
    await expect(
      execute(state.handler, boundInput as JsonValue),
    ).rejects.toSatisfy(isNonRetryableAgentError);
    expect(state.collect).not.toHaveBeenCalled();
    expect(state.record).not.toHaveBeenCalled();
  });

  it("refuses a keyword matrix that omits the configured app before dispatch", async () => {
    const stores = listingStores();
    const state = harness({}, undefined, stores.bundle);
    const request = {
      ...boundInput,
      operation: {
        kind: "keyword_matrix",
        keywords: ["mushroom growing"],
        appIds: ["456"],
      },
    } as JsonValue;
    await expect(execute(state.handler, request)).rejects.toSatisfy(
      isNonRetryableAgentError,
    );
    expect(state.collect).not.toHaveBeenCalled();
    expect(stores.requireSnapshot).not.toHaveBeenCalled();
    expect(state.record).not.toHaveBeenCalled();
  });

  it("refuses an unsupported bound operation before dispatch", async () => {
    const stores = listingStores();
    const state = harness({}, undefined, stores.bundle);
    const request = {
      ...boundInput,
      operation: { kind: "public_profile", appId: "123" },
    } as JsonValue;
    await expect(execute(state.handler, request)).rejects.toSatisfy(
      isNonRetryableAgentError,
    );
    expect(state.collect).not.toHaveBeenCalled();
    expect(stores.requireSnapshot).not.toHaveBeenCalled();
    expect(state.record).not.toHaveBeenCalled();
  });

  it("refuses snapshots over the evidence batch limit without truncating", async () => {
    const ids = Array.from(
      { length: 201 },
      (_, index) =>
        `${(index + 1).toString(16).padStart(8, "0")}-1111-4111-8111-111111111111`,
    );
    const selected = StoreListingSnapshotSchema.parse({
      ...listingSnapshot,
      evidenceIds: ids,
    });
    const stores = listingStores({ snapshot: selected, evidence: [] });
    const state = harness({}, undefined, stores.bundle);
    await expect(
      execute(state.handler, boundInput as JsonValue),
    ).rejects.toSatisfy(isNonRetryableAgentError);
    expect(stores.getManyForModel).not.toHaveBeenCalled();
    expect(state.collect).not.toHaveBeenCalled();
  });

  it.each([
    ["country", { country: "CA" }],
    ["kind", { kind: "app_store_public_profile" as const }],
    [
      "requested operation kind",
      { kind: "app_store_keyword_matrix" as const, data: { rows: [] } },
    ],
    [
      "requested operation query",
      { query: { kind: "market_map" as const, keyword: "different phrase" } },
    ],
    [
      "payload keyword",
      { data: { ...result.data, keyword: "different phrase" } },
    ],
    ["stale observation time", { observedAt: "2026-08-20T10:01:00.000Z" }],
    ["future observation time", { observedAt: "2026-09-08T10:03:00.000Z" }],
  ])(
    "persists nothing when the bound provider result has an invalid %s",
    async (_name, patch) => {
      const stores = listingStores();
      const state = harness({}, undefined, stores.bundle, {
        ...result,
        ...patch,
      });
      await expect(
        execute(state.handler, boundInput as JsonValue),
      ).rejects.toSatisfy(isNonRetryableAgentError);
      expect(state.collect).toHaveBeenCalledOnce();
      expect(state.record).not.toHaveBeenCalled();
      expect(state.evidence).toEqual([]);
      expect(state.recordRanks).not.toHaveBeenCalled();
      expect(state.createObservation).not.toHaveBeenCalled();
      expect(state.opportunities).toEqual([]);
    },
  );

  it.each([
    ["unrequested row", [{ keyword: "other phrase", ranks: {} }]],
    [
      "duplicate normalized rows",
      [
        { keyword: "mushroom growing", ranks: {} },
        { keyword: " MUSHROOM\u00a0GROWING ", ranks: {} },
      ],
    ],
  ])("does not persist a matrix result with %s", async (_name, rows) => {
    const stores = listingStores();
    const operation = {
      kind: "keyword_matrix" as const,
      keywords: ["mushroom growing"],
      appIds: ["123", "456"],
    };
    const state = harness({}, undefined, stores.bundle, {
      ...result,
      kind: "app_store_keyword_matrix",
      query: operation,
      data: { rows },
    });
    const request = { ...boundInput, operation } as JsonValue;
    await expect(execute(state.handler, request)).rejects.toSatisfy(
      isNonRetryableAgentError,
    );
    expect(state.collect).toHaveBeenCalledOnce();
    expect(state.evidence).toEqual([]);
    expect(state.record).not.toHaveBeenCalled();
    expect(state.recordRanks).not.toHaveBeenCalled();
    expect(state.createObservation).not.toHaveBeenCalled();
    expect(state.opportunities).toEqual([]);
  });

  it("persists an empty valid ranked source without inventing a candidate", async () => {
    const state = harness({}, undefined, listingStores().bundle, {
      ...result,
      data: { ...result.data, resultCount: 0, topApps: [] },
    });
    await execute(state.handler, boundInput as JsonValue);
    expect(state.collect).toHaveBeenCalledOnce();
    expect(state.evidence).toHaveLength(1);
    expect(state.observations).toHaveLength(1);
    expect(state.rankCheckpoints).toMatchObject([
      { status: "not_observed", rank: null, appleAppId: "123" },
    ]);
    expect(state.opportunities).toEqual([]);
  });

  it("does not persist when the listing revision drifts during collection", async () => {
    const newer = StoreListingSnapshotSchema.parse({
      ...listingSnapshot,
      id: "79797979-7979-4797-8797-797979797979",
      version: listingSnapshot.version + 1,
      revisionSha256: "c".repeat(64),
    });
    const stores = listingStores();
    stores.latestSnapshot.mockImplementation(async () =>
      stores.latestSnapshot.mock.calls.length === 1 ? listingSnapshot : newer,
    );
    const state = harness({}, undefined, stores.bundle);
    await expect(
      execute(state.handler, boundInput as JsonValue),
    ).rejects.toSatisfy(isNonRetryableAgentError);
    expect(state.collect).toHaveBeenCalledOnce();
    expect(state.record).not.toHaveBeenCalled();
    expect(state.recordRanks).not.toHaveBeenCalled();
    expect(state.createObservation).not.toHaveBeenCalled();
    expect(state.opportunities).toEqual([]);
  });

  it("records one immutable source claim and linked bounded observation", async () => {
    const state = harness();
    const { output, progress } = await execute(state.handler);
    expect(state.evidence).toHaveLength(1);
    expect(state.evidence[0]).toMatchObject({
      companyId,
      applicationId,
      source: "aso:app_market:app_store_market_map",
      confidence: 0.65,
      expiresAt: "2026-09-22T10:01:00.000Z",
      content: {
        epistemicStatus: "source_claim",
        untrusted: true,
        coverageLimit: 200,
        data: { resultCount: 73 },
      },
    });
    expect(state.evidence[0]?.contentSha256).toBe(
      canonicalSha256(state.evidence[0]?.content),
    );
    expect(state.observations[0]).toMatchObject({
      applicationId,
      evidenceIds: [state.evidence[0]?.id],
      statement: expect.stringContaining("bounded to 200"),
    });
    expect(output).toMatchObject({
      evidenceId: state.evidence[0]?.id,
      observationIds: [state.observations[0]?.id],
      opportunityIds: [state.opportunities[0]?.id],
    });
    expect(progress).toHaveLength(2);
    await execute(state.handler);
    expect(state.evidence).toHaveLength(1);
    expect(state.observations).toHaveLength(1);
    expect(state.opportunities).toEqual([
      expect.objectContaining({
        applicationId,
        observationIds: [state.observations[0]?.id],
        topic: "Improve visibility for “mushroom growing”",
        suggestedHypothesis: expect.stringContaining("top 10 within 28 days"),
        derivation: expect.objectContaining({
          method: "deterministic",
          ruleId: "aso.keyword_visibility_gap",
        }),
      }),
    ]);
    expect(state.rankCheckpoints).toEqual([
      expect.objectContaining({
        storefront: "US",
        keyword: "mushroom growing",
        appleAppId: "456",
        status: "observed",
        rank: 1,
        coverageLimit: 200,
      }),
      expect.objectContaining({
        storefront: "US",
        keyword: "mushroom growing",
        appleAppId: "123",
        status: "not_observed",
        rank: null,
        coverageLimit: 200,
      }),
    ]);
  });

  it.each([
    [
      "cross application",
      { applicationId: "99999999-9999-4999-8999-999999999999" },
    ],
    ["secret-bearing", { secretRef: "SHOULD_NOT_EXIST" }],
    ["wrong provider", { provider: "other-provider" }],
    ["wrong account", { accountIdentity: "other-account" }],
    ["missing capability", { capabilities: [] }],
    ["disabled", { enabled: false }],
    ["wrong revision", { manifestRevision: "latest" }],
    ["missing scope", { grantedScopes: [] }],
    [
      "unhealthy",
      { health: { ...connection.health, status: "unchecked" as const } },
    ],
  ])("refuses %s connection before provider access", async (_name, patch) => {
    const state = harness(patch as Partial<IntegrationConnection>);
    await expect(execute(state.handler)).rejects.toSatisfy(
      isNonRetryableAgentError,
    );
    expect(state.collect).not.toHaveBeenCalled();
    expect(state.record).not.toHaveBeenCalled();
  });

  it("records a public market map without inventing an Apple app id or opportunity", async () => {
    const state = harness({}, { productSummary: "An unconfigured app." });
    const { output } = await execute(state.handler);
    expect(state.collect).toHaveBeenCalledOnce();
    expect(state.evidence).toHaveLength(1);
    expect(state.observations).toHaveLength(1);
    expect(state.opportunities).toHaveLength(0);
    expect(output).toMatchObject({ opportunityIds: [] });
  });

  it("does not invent an opportunity when the subject is already visible", () => {
    const observation = ObservationSchema.parse({
      id: "33333333-3333-4333-8333-333333333333",
      applicationId,
      observedAt: result.observedAt,
      sourceType: "web",
      statement: "A bounded rank observation.",
      evidenceIds: ["44444444-4444-4444-8444-444444444444"],
      confidence: 0.65,
    });
    const rankCheckpoints = deriveRankCheckpoints({
      result: {
        ...result,
        data: {
          ...result.data,
          topApps: [
            { rank: 1, appId: "123", name: "Mycologist" },
            { rank: 2, appId: "456", name: "Grow App" },
          ],
        },
      },
      evidenceId: observation.evidenceIds[0]!,
      companyId,
      applicationId,
      runId: run.id,
      createdAt: result.observedAt,
      subjectAppleAppId: "123",
    });
    expect(
      deriveAppMarketOpportunities({
        result,
        observation,
        rankCheckpoints,
        subjectAppleAppId: "123",
      }),
    ).toEqual([]);
  });

  it("projects matrix nulls as not_observed instead of a synthetic rank", () => {
    const checkpoints = deriveRankCheckpoints({
      result: {
        ...result,
        kind: "app_store_keyword_matrix",
        query: {
          kind: "keyword_matrix",
          keywords: ["mushroom growing"],
          appIds: ["123", "456"],
        },
        data: {
          rows: [
            {
              keyword: "mushroom growing",
              ranks: { "123": 14, "456": null },
            },
          ],
        },
      },
      evidenceId: "33333333-3333-4333-8333-333333333333",
      companyId,
      applicationId,
      runId: run.id,
      createdAt: "2026-09-08T10:02:00.000Z",
    });
    expect(
      checkpoints.map(({ appleAppId, status, rank }) => ({
        appleAppId,
        status,
        rank,
      })),
    ).toEqual([
      { appleAppId: "123", status: "observed", rank: 14 },
      { appleAppId: "456", status: "not_observed", rank: null },
    ]);
  });

  it("does not project non-ranking operations or malformed provider rows", () => {
    const common = {
      evidenceId: "33333333-3333-4333-8333-333333333333",
      companyId,
      applicationId,
      runId: run.id,
      createdAt: "2026-09-08T10:02:00.000Z",
    };
    expect(
      deriveRankCheckpoints({
        ...common,
        result: { ...result, kind: "app_store_public_profile", data: {} },
      }),
    ).toEqual([]);
    expect(
      deriveRankCheckpoints({
        ...common,
        result: {
          ...result,
          kind: "app_store_keyword_matrix",
          data: {
            rows: [
              null,
              { keyword: 42, ranks: {} },
              {
                keyword: "mushroom growing",
                ranks: { invalid: 1, "123": 0, "456": 201 },
              },
            ],
          },
        },
      }),
    ).toEqual([]);
  });

  it("projects valid share-of-search rows and ignores malformed leaderboard entries", () => {
    const checkpoints = deriveRankCheckpoints({
      result: {
        ...result,
        kind: "app_store_share_of_search",
        data: {
          keyword: "microdosing",
          leaderboard: [
            null,
            { appId: 42, rank: 1 },
            { appId: "invalid", rank: 1 },
            { appId: "123", rank: null },
            { appId: "456", rank: 8 },
          ],
        },
      },
      evidenceId: "33333333-3333-4333-8333-333333333333",
      companyId,
      applicationId,
      runId: run.id,
      createdAt: "2026-09-08T10:02:00.000Z",
    });
    expect(checkpoints).toEqual([
      expect.objectContaining({
        keyword: "microdosing",
        appleAppId: "456",
        rank: 8,
      }),
    ]);
  });

  it("requires a valid keyword and bounded leaderboard before projection", () => {
    const common = {
      ...result,
      kind: "app_store_market_map" as const,
    };
    const input = {
      evidenceId: "33333333-3333-4333-8333-333333333333",
      companyId,
      applicationId,
      runId: run.id,
      createdAt: "2026-09-08T10:02:00.000Z",
    };
    expect(
      deriveRankCheckpoints({
        ...input,
        result: { ...common, data: { keyword: 42, topApps: [] } },
      }),
    ).toEqual([]);
    expect(
      deriveRankCheckpoints({
        ...input,
        result: {
          ...common,
          data: {
            keyword: "mushroom growing",
            topApps: [
              { appId: "123", rank: 0 },
              { appId: "456", rank: 201 },
            ],
          },
        },
      }),
    ).toEqual([]);
  });
});
