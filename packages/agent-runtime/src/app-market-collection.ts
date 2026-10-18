import { AppMarketMcpError, withStdioAppMarketMcp } from "@lantern/adapters";
import {
  parseCompanyDefinition,
  type Evidence,
  type IntegrationConnection,
  type JsonValue,
} from "@lantern/company-model";
import {
  AppMarketCollectionInputSchema,
  AppMarketEvidenceContentSchema,
  AppMarketRankCheckpointSchema,
  AppMarketResultSchema,
  ApplicationConfigurationSchema,
  ObservationSchema,
  OpportunitySchema,
  appMarketAccountIdentity,
  appMarketAdapterRevision,
  appMarketCollectionCapability,
  appMarketProvider,
  appMarketReadScope,
  type AppMarketRankCheckpoint,
  type AppMarketResult,
  type Observation,
  type Opportunity,
  type StoreListingSnapshot,
} from "@lantern/contracts";
import {
  PostgresEvidenceStore,
  PostgresAppMarketRankStore,
  PostgresIntegrationConnectionStore,
  PostgresLifecycleStore,
  PostgresStoreListingStore,
  canonicalSha256,
  type DatabaseClient,
  type IntegrationConnectionStore,
  type LifecycleSnapshot,
  type AppMarketRankStore,
  type EnsuredOpportunity,
} from "@lantern/db";
import type { LanternLogger } from "@lantern/observability";
import {
  loadAppMarketListingBaseline,
  type AppMarketListingBaseline,
  type AppMarketListingContextStores,
} from "./app-market-listing-context.js";
import { deterministicUuid } from "./deterministic-id.js";
import { NonRetryableAgentError } from "./execution-error.js";
import type {
  AgentCapabilityHandler,
  AgentWorkerRuntime,
} from "./worker-runtime.js";

const SOURCE_URL = "https://itunes.apple.com/";
const CONFIDENCE = 0.65;
const VISIBILITY_THRESHOLD = 10;
const OPPORTUNITY_COOLDOWN_DAYS = 28;
const KEYWORD_VISIBILITY_RULE = "aso.keyword_visibility_gap";
const KEYWORD_VISIBILITY_RULE_VERSION = "1.0.0";
const LISTING_KEYWORD_VISIBILITY_RULE = "aso.listing_keyword_visibility_gap";
type CollectionInput = ReturnType<typeof AppMarketCollectionInputSchema.parse>;

export function listingContainsKeywordPhrase(
  snapshot: StoreListingSnapshot,
  locale: string,
  keyword: string,
): boolean {
  const normalizedKeyword = normalizeListingKeyword(keyword);
  if (!normalizedKeyword) return false;
  const localization = snapshot.content.localizations.find(
    (item) => item.locale === locale,
  );
  if (!localization) return false;
  return [
    localization.name,
    localization.subtitle ?? "",
    ...localization.keywords,
  ].some((field) => normalizeListingKeyword(field).includes(normalizedKeyword));
}

function normalizeListingKeyword(value: string): string {
  return value
    .normalize("NFKC")
    .trim()
    .replace(/\s+/gu, " ")
    .toLocaleLowerCase("en-US");
}

export type AppMarketEvidenceStore = {
  record(evidence: Evidence): Promise<Evidence>;
};
export type AppMarketLifecycleStore = {
  snapshot(applicationId: string): Promise<LifecycleSnapshot>;
  createObservation(observation: Observation): Promise<Observation>;
  ensureOpportunityCandidate(
    opportunity: Opportunity,
  ): Promise<EnsuredOpportunity>;
};

export function createAppMarketCollectionHandler(dependencies: {
  connections: Pick<IntegrationConnectionStore, "get">;
  evidence: AppMarketEvidenceStore;
  lifecycle: AppMarketLifecycleStore;
  rankHistory: Pick<AppMarketRankStore, "record">;
  loadConfiguration(applicationId: string): Promise<unknown>;
  collect(
    connection: IntegrationConnection,
    input: CollectionInput,
  ): Promise<AppMarketResult>;
  listingContext?: AppMarketListingContextStores;
  logger?: LanternLogger;
  now?: () => Date;
}): AgentCapabilityHandler {
  const now = dependencies.now ?? (() => new Date());
  return async ({ run, progress }) => {
    const input = AppMarketCollectionInputSchema.parse(run.input);
    const [connection, rawConfiguration] = await Promise.all([
      dependencies.connections.get(run.applicationId, input.connectionId),
      dependencies.loadConfiguration(run.applicationId),
    ]);
    if (!connection)
      throw new NonRetryableAgentError("Integration connection not found");
    assertAuthorizedConnection(run, connection);
    const parsedConfiguration =
      ApplicationConfigurationSchema.safeParse(rawConfiguration);
    if (!parsedConfiguration.success) {
      throw new NonRetryableAgentError(
        "Application configuration is missing or invalid for market analysis",
      );
    }
    const configuration = parsedConfiguration.data;
    const appleAppId = configuration.stores.appleAppId ?? undefined;
    if (
      input.listingContext &&
      input.operation.kind === "keyword_matrix" &&
      (!appleAppId || !input.operation.appIds.includes(appleAppId))
    ) {
      throw new NonRetryableAgentError(
        "Listing-bound keyword matrix must explicitly include the configured Apple app",
      );
    }
    let listingBaseline: AppMarketListingBaseline | undefined;
    if (input.listingContext) {
      if (!isSupportedBoundRankingOperation(input.operation.kind)) {
        throw new NonRetryableAgentError(
          "Listing-bound collection requires a supported ranked operation",
        );
      }
      listingBaseline = await loadAppMarketListingBaseline({
        stores: dependencies.listingContext,
        applicationId: run.applicationId,
        companyId: run.companyId,
        appleAppId,
        snapshotId: input.listingContext.snapshotId,
        locale: input.listingContext.locale,
        freshnessDays: input.freshnessDays,
        now: now(),
      });
    }

    await progress({
      stage: "app_market_collection_started",
      connectionId: connection.id,
      operation: input.operation.kind,
    });
    let result: AppMarketResult;
    try {
      result = await dependencies.collect(connection, input);
    } catch (error) {
      dependencies.logger?.warn(
        {
          eventType: "app_market.collection_failed",
          applicationId: run.applicationId,
          connectionId: connection.id,
          errorCode:
            error instanceof AppMarketMcpError
              ? `app_market.${error.kind}`
              : "app_market.unavailable",
        },
        "App market collection failed",
      );
      if (error instanceof AppMarketMcpError && !error.retryable) {
        throw new NonRetryableAgentError(error.message, { cause: error });
      }
      throw error;
    }

    if (input.listingContext) {
      result = validateBoundAppMarketResult({
        rawResult: result,
        country: input.country,
        operation: input.operation,
        freshnessDays: input.freshnessDays,
        now: now(),
      });
      const currentBaseline = await loadAppMarketListingBaseline({
        stores: dependencies.listingContext,
        applicationId: run.applicationId,
        companyId: run.companyId,
        appleAppId,
        snapshotId: input.listingContext.snapshotId,
        locale: input.listingContext.locale,
        freshnessDays: input.freshnessDays,
        now: now(),
      });
      if (currentBaseline.fingerprint !== listingBaseline?.fingerprint) {
        throw new NonRetryableAgentError(
          "Apple listing snapshot or evidence changed during market collection",
        );
      }
      listingBaseline = currentBaseline;
    }

    const createdAt = now();
    const marketExpiresAt = new Date(
      Date.parse(result.observedAt) + input.freshnessDays * 86_400_000,
    ).toISOString();
    const expiresAt = listingBaseline
      ? earliestIsoDate([
          marketExpiresAt,
          listingBaseline.freshnessExpiresAt,
          ...listingBaseline.evidence.flatMap((item) =>
            item.expiresAt ? [item.expiresAt] : [],
          ),
        ])
      : marketExpiresAt;
    const content = AppMarketEvidenceContentSchema.parse({
      ...result,
      schemaVersion: "1.0.0",
      epistemicStatus: "source_claim",
      captureMethod: "app_market_mcp",
      untrusted: true,
      confidence: CONFIDENCE,
    });
    const contentSha256 = canonicalSha256(content);
    const evidenceId = deterministicUuid(
      `app-market:${run.id}:${contentSha256}`,
    );
    const evidence = parseCompanyDefinition<Evidence>("Evidence", {
      id: evidenceId,
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId: run.companyId,
      applicationId: run.applicationId,
      createdAt: createdAt.toISOString(),
      createdBy: { kind: "service", id: "app-market-collection" },
      traceId: run.traceId,
      causationId: run.id,
      correlationId: run.correlationId ?? run.id,
      provenance: [
        {
          kind: "tool",
          source: SOURCE_URL,
          observedAt: result.observedAt,
          contentSha256,
          revision: `${appMarketAdapterRevision}:${canonicalSha256(result)}`,
        },
      ],
      source: `aso:app_market:${result.kind}`,
      observedAt: result.observedAt,
      content: content as JsonValue,
      contentSha256,
      confidence: CONFIDENCE,
      sensitivity: "public",
      artifactId: null,
      expiresAt,
    });
    await dependencies.evidence.record(evidence);
    const rankCheckpoints = deriveRankCheckpoints({
      result,
      evidenceId,
      companyId: run.companyId,
      applicationId: run.applicationId,
      runId: run.id,
      createdAt: createdAt.toISOString(),
      ...(appleAppId ? { subjectAppleAppId: appleAppId } : {}),
    });
    await dependencies.rankHistory.record(rankCheckpoints);

    const observation = ObservationSchema.parse({
      id: deterministicUuid(
        listingBaseline
          ? `app-market-observation:${evidenceId}:${listingBaseline.snapshot.id}:${listingBaseline.snapshot.revisionSha256}:${listingBaseline.locale}`
          : `app-market-observation:${evidenceId}`,
      ),
      applicationId: run.applicationId,
      observedAt: result.observedAt,
      sourceType: "web",
      statement: observationStatement(result, listingBaseline),
      evidenceIds: [
        evidenceId,
        ...new Set(listingBaseline?.snapshot.evidenceIds ?? []),
      ],
      confidence: CONFIDENCE,
      expiresAt,
    });
    const snapshot = await dependencies.lifecycle.snapshot(run.applicationId);
    const existing = snapshot.observations.find(
      (item) => item.id === observation.id,
    );
    if (
      existing &&
      canonicalSha256(existing) !== canonicalSha256(observation)
    ) {
      throw new NonRetryableAgentError(
        `Observation ${observation.id} already exists with different content`,
      );
    }
    if (!existing) await dependencies.lifecycle.createObservation(observation);
    const opportunityResults = appleAppId
      ? await Promise.all(
          deriveAppMarketOpportunities({
            result,
            observation,
            rankCheckpoints,
            subjectAppleAppId: appleAppId,
            ...(listingBaseline ? { listingBaseline } : {}),
          }).map((opportunity) =>
            dependencies.lifecycle.ensureOpportunityCandidate(opportunity),
          ),
        )
      : [];
    const opportunityIds = opportunityResults.map(
      ({ opportunity }) => opportunity.id,
    );

    await progress({
      stage: "app_market_collection_recorded",
      evidenceId,
      observationId: observation.id,
      evidenceKind: result.kind,
      opportunityIds,
      createdOpportunityCount: opportunityResults.filter(
        ({ created }) => created,
      ).length,
    });
    return {
      evidenceId,
      observationIds: [observation.id],
      expiresAt,
      evidenceKind: result.kind,
      opportunityIds,
    } satisfies JsonValue;
  };
}

export function registerAppMarketCollectionCapability(
  runtime: AgentWorkerRuntime,
  database: DatabaseClient,
  options: { command?: string; args?: string[]; timeoutMs: number },
  logger: LanternLogger,
): void {
  const connections = new PostgresIntegrationConnectionStore(database.sql);
  runtime.register(
    appMarketCollectionCapability,
    createAppMarketCollectionHandler({
      connections,
      evidence: new PostgresEvidenceStore(database.sql),
      listingContext: {
        listings: new PostgresStoreListingStore(database.sql),
        evidence: new PostgresEvidenceStore(database.sql),
      },
      lifecycle: new PostgresLifecycleStore(database.sql),
      rankHistory: new PostgresAppMarketRankStore(database.sql),
      logger,
      loadConfiguration: async (applicationId) => {
        const rows = await database.sql<Array<{ configuration: unknown }>>`
          SELECT configuration
          FROM application_configurations
          WHERE application_id = ${applicationId}
        `;
        return rows[0]?.configuration;
      },
      collect: async (_connection, input) => {
        if (!options.command)
          throw new AppMarketMcpError(
            "app-market-mcp command is not configured",
            "configuration",
            false,
          );
        return withStdioAppMarketMcp(
          {
            command: options.command,
            ...(options.args ? { args: options.args } : {}),
            timeoutMs: options.timeoutMs,
            logger,
          },
          async (client) => {
            await client.verify();
            return client.collect(input.country, input.operation);
          },
        );
      },
    }),
  );
}

export function deriveRankCheckpoints(input: {
  result: AppMarketResult;
  evidenceId: string;
  companyId: string;
  applicationId: string;
  runId: string;
  createdAt: string;
  subjectAppleAppId?: string;
}): AppMarketRankCheckpoint[] {
  const { result } = input;
  const ranked: Array<{
    keyword: string;
    appleAppId: string;
    rank: number | null;
  }> = [];
  if (result.kind === "app_store_keyword_matrix") {
    const rows = Array.isArray(result.data.rows) ? result.data.rows : [];
    for (const rawRow of rows) {
      if (!rawRow || typeof rawRow !== "object") continue;
      const row = rawRow as Record<string, unknown>;
      if (
        typeof row.keyword !== "string" ||
        !row.ranks ||
        typeof row.ranks !== "object"
      )
        continue;
      for (const [appleAppId, rank] of Object.entries(row.ranks)) {
        if (!/^\d{1,20}$/.test(appleAppId)) continue;
        if (
          rank !== null &&
          (!Number.isInteger(rank) ||
            Number(rank) < 1 ||
            Number(rank) > result.coverageLimit)
        )
          continue;
        ranked.push({
          keyword: row.keyword,
          appleAppId,
          rank: rank as number | null,
        });
      }
    }
  } else if (
    result.kind === "app_store_market_map" ||
    result.kind === "app_store_share_of_search"
  ) {
    const keyword =
      typeof result.data.keyword === "string" ? result.data.keyword : null;
    const source =
      result.kind === "app_store_market_map"
        ? result.data.topApps
        : result.data.leaderboard;
    if (keyword && Array.isArray(source)) {
      for (const rawApp of source) {
        if (!rawApp || typeof rawApp !== "object") continue;
        const app = rawApp as Record<string, unknown>;
        if (typeof app.appId !== "string" || !/^\d{1,20}$/.test(app.appId))
          continue;
        if (
          !Number.isInteger(app.rank) ||
          Number(app.rank) < 1 ||
          Number(app.rank) > result.coverageLimit
        )
          continue;
        ranked.push({ keyword, appleAppId: app.appId, rank: Number(app.rank) });
      }
    }
  }
  const keywords = new Set(ranked.map((item) => item.keyword));
  if (
    (result.kind === "app_store_market_map" ||
      result.kind === "app_store_share_of_search") &&
    typeof result.data.keyword === "string" &&
    result.data.keyword.trim()
  ) {
    keywords.add(result.data.keyword);
  }
  if (
    result.kind === "app_store_keyword_matrix" &&
    Array.isArray(result.data.rows)
  ) {
    for (const rawRow of result.data.rows) {
      if (!rawRow || typeof rawRow !== "object") continue;
      const keyword = (rawRow as Record<string, unknown>).keyword;
      if (typeof keyword === "string") keywords.add(keyword);
    }
  }
  if (
    input.subjectAppleAppId &&
    result.kind !== "app_store_public_profile" &&
    result.kind !== "app_store_studio_activity"
  ) {
    for (const keyword of keywords) {
      if (
        !ranked.some(
          (item) =>
            item.keyword === keyword &&
            item.appleAppId === input.subjectAppleAppId,
        )
      ) {
        ranked.push({
          keyword,
          appleAppId: input.subjectAppleAppId,
          rank: null,
        });
      }
    }
  }
  return ranked.map((item) =>
    AppMarketRankCheckpointSchema.parse({
      id: deterministicUuid(
        `app-market-rank:${input.evidenceId}:${item.keyword}:${item.appleAppId}`,
      ),
      companyId: input.companyId,
      applicationId: input.applicationId,
      evidenceId: input.evidenceId,
      runId: input.runId,
      storefront: result.country,
      keyword: item.keyword,
      appleAppId: item.appleAppId,
      status: item.rank === null ? "not_observed" : "observed",
      rank: item.rank,
      coverageLimit: result.coverageLimit,
      observedAt: result.observedAt,
      createdAt: input.createdAt,
    }),
  );
}

export function deriveAppMarketOpportunities(input: {
  result: AppMarketResult;
  observation: Observation;
  rankCheckpoints: readonly AppMarketRankCheckpoint[];
  subjectAppleAppId: string;
  listingBaseline?: AppMarketListingBaseline;
}): Opportunity[] {
  const byKeyword = new Map<string, AppMarketRankCheckpoint[]>();
  for (const checkpoint of input.rankCheckpoints) {
    const group = byKeyword.get(checkpoint.keyword) ?? [];
    group.push(checkpoint);
    byKeyword.set(checkpoint.keyword, group);
  }
  const observedAt = new Date(input.result.observedAt);
  const cooldownUntil = new Date(
    observedAt.getTime() + OPPORTUNITY_COOLDOWN_DAYS * 86_400_000,
  ).toISOString();
  const opportunities: Opportunity[] = [];
  for (const [keyword, checkpoints] of [...byKeyword].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    const normalizedKeyword = input.listingBaseline
      ? normalizeListingKeyword(keyword)
      : keyword.toLocaleLowerCase("en-US");
    if (
      input.listingBaseline &&
      listingContainsKeywordPhrase(
        input.listingBaseline.snapshot,
        input.listingBaseline.locale,
        keyword,
      )
    ) {
      continue;
    }
    const subject = checkpoints.find(
      (checkpoint) => checkpoint.appleAppId === input.subjectAppleAppId,
    );
    const competitorRanks = checkpoints
      .filter(
        (checkpoint) =>
          checkpoint.appleAppId !== input.subjectAppleAppId &&
          checkpoint.status === "observed",
      )
      .map((checkpoint) => checkpoint.rank)
      .filter((rank): rank is number => rank !== null);
    const bestCompetitorRank = Math.min(...competitorRanks);
    if (
      !subject ||
      bestCompetitorRank > VISIBILITY_THRESHOLD ||
      (subject.status === "observed" &&
        subject.rank !== null &&
        subject.rank <= VISIBILITY_THRESHOLD)
    ) {
      continue;
    }
    const ruleId = input.listingBaseline
      ? LISTING_KEYWORD_VISIBILITY_RULE
      : KEYWORD_VISIBILITY_RULE;
    const deduplicationKey = input.listingBaseline
      ? [
          ruleId,
          input.result.country,
          input.subjectAppleAppId,
          input.listingBaseline.locale,
          normalizedKeyword,
        ].join(":")
      : [
          ruleId,
          input.result.country,
          input.subjectAppleAppId,
          normalizedKeyword,
        ].join(":");
    const currentRank =
      subject.status === "observed" ? String(subject.rank) : "not observed";
    const listingStatement = input.listingBaseline
      ? ` Listing baseline ${input.listingBaseline.snapshot.id} revision ${input.listingBaseline.snapshot.revisionSha256} locale ${input.listingBaseline.locale}; the locale is an operator assumption for ${input.result.country}.`
      : "";
    const productConnection = input.listingBaseline
      ? `Apple App Store listing ${input.subjectAppleAppId} in ${input.result.country}; snapshot ${input.listingBaseline.snapshot.id}, revision ${input.listingBaseline.snapshot.revisionSha256}, locale ${input.listingBaseline.locale} (operator assumption).`
      : `Apple App Store listing ${input.subjectAppleAppId} in ${input.result.country}`;
    opportunities.push(
      OpportunitySchema.parse({
        id: deterministicUuid(
          `app-market-opportunity:${input.observation.id}:${deduplicationKey}`,
        ),
        applicationId: input.observation.applicationId,
        observedAt: input.result.observedAt,
        observationIds: [input.observation.id],
        audience: `Apple App Store searchers in ${input.result.country}`,
        topic: `Improve visibility for “${keyword}”`,
        whyNow: `The configured app ranked ${currentRank} for “${keyword}” while a competitor ranked #${String(bestCompetitorRank)}; the source covers the top ${String(input.result.coverageLimit)} results. This correlation does not attribute rank to a listing change.${listingStatement}`,
        productConnection,
        suggestedHypothesis: `If listing relevance for “${keyword}” improves, the configured app will reach the top ${String(VISIBILITY_THRESHOLD)} within ${String(OPPORTUNITY_COOLDOWN_DAYS)} days; falsify this if two post-change checkpoints show no improvement or the app remains unobserved.`,
        estimatedHalfLifeDays: OPPORTUNITY_COOLDOWN_DAYS,
        confidence: CONFIDENCE,
        risk: "low",
        derivation: {
          method: "deterministic",
          ruleId,
          ruleVersion: KEYWORD_VISIBILITY_RULE_VERSION,
          deduplicationKey,
          cooldownUntil,
        },
      }),
    );
  }
  return opportunities;
}

function assertAuthorizedConnection(
  run: { applicationId: string; companyId: string },
  connection: IntegrationConnection,
): void {
  if (
    connection.scope !== "application" ||
    connection.applicationId !== run.applicationId ||
    connection.companyId !== run.companyId
  )
    throw new NonRetryableAgentError(
      "app-market-mcp connection is outside the run scope",
    );
  if (connection.provider !== appMarketProvider)
    throw new NonRetryableAgentError(
      "Integration connection is not app-market-mcp",
    );
  if (!connection.enabled || connection.health.status !== "healthy")
    throw new NonRetryableAgentError(
      "app-market-mcp connection is not healthy and enabled",
    );
  if (connection.secretRef)
    throw new NonRetryableAgentError("app-market-mcp must not use credentials");
  if (connection.accountIdentity !== appMarketAccountIdentity)
    throw new NonRetryableAgentError(
      "app-market-mcp account identity is invalid",
    );
  if (connection.manifestRevision !== appMarketAdapterRevision)
    throw new NonRetryableAgentError("app-market-mcp revision is not pinned");
  if (!connection.capabilities.includes(appMarketCollectionCapability))
    throw new NonRetryableAgentError(
      "app-market-mcp capability is not granted",
    );
  if (!connection.grantedScopes.includes(appMarketReadScope))
    throw new NonRetryableAgentError(
      "app-market-mcp read scope is not granted",
    );
}

function observationStatement(
  result: AppMarketResult,
  listingBaseline?: AppMarketListingBaseline,
): string {
  const label = result.kind.replace(/^app_store_/, "").replaceAll("_", " ");
  const subject =
    typeof result.query.keyword === "string"
      ? ` for “${result.query.keyword}”`
      : "";
  const listingStatement = listingBaseline
    ? ` Bound to Apple listing snapshot ${listingBaseline.snapshot.id}, revision ${listingBaseline.snapshot.revisionSha256}, locale ${listingBaseline.locale}; that locale is an operator assumption for ${result.country}.`
    : "";
  return `app-market-mcp source claim: Apple ${label}${subject} in ${result.country}; coverage is bounded to ${String(result.coverageLimit)} results.${listingStatement}`;
}

function validateBoundAppMarketResult(input: {
  rawResult: AppMarketResult;
  country: string;
  operation: CollectionInput["operation"];
  freshnessDays: number;
  now: Date;
}): AppMarketResult {
  const parsed = AppMarketResultSchema.safeParse(input.rawResult);
  if (!parsed.success) {
    throw new NonRetryableAgentError("App-market result is invalid", {
      cause: parsed.error,
    });
  }
  const result = parsed.data;
  const observedAt = Date.parse(result.observedAt);
  const nowMs = input.now.getTime();
  const expectedKind = expectedBoundResultKind(input.operation.kind);
  if (
    expectedKind === undefined ||
    result.country !== input.country ||
    result.kind !== expectedKind ||
    canonicalSha256(result.query) !== canonicalSha256(input.operation) ||
    !matchesBoundResultPayload(result, input.operation) ||
    !Number.isFinite(observedAt) ||
    observedAt > nowMs ||
    observedAt + input.freshnessDays * 86_400_000 <= nowMs
  ) {
    throw new NonRetryableAgentError(
      "App-market result does not match the fresh ranked request",
    );
  }
  return result;
}

function matchesBoundResultPayload(
  result: AppMarketResult,
  operation: CollectionInput["operation"],
): boolean {
  if (operation.kind === "market_map" || operation.kind === "share_of_search") {
    return (
      typeof result.data.keyword === "string" &&
      normalizeListingKeyword(result.data.keyword) ===
        normalizeListingKeyword(operation.keyword)
    );
  }
  if (operation.kind === "keyword_matrix") {
    if (!Array.isArray(result.data.rows)) return false;
    const requested = new Set(operation.keywords.map(normalizeListingKeyword));
    const seen = new Set<string>();
    for (const rawRow of result.data.rows) {
      if (!rawRow || typeof rawRow !== "object") return false;
      const keyword = (rawRow as Record<string, unknown>).keyword;
      if (typeof keyword !== "string") return false;
      const normalized = normalizeListingKeyword(keyword);
      if (!requested.has(normalized) || seen.has(normalized)) return false;
      seen.add(normalized);
    }
    return true;
  }
  return false;
}

function isSupportedBoundRankingOperation(kind: string): boolean {
  return expectedBoundResultKind(kind) !== undefined;
}

function expectedBoundResultKind(
  kind: string,
): AppMarketResult["kind"] | undefined {
  switch (kind) {
    case "market_map":
      return "app_store_market_map";
    case "keyword_matrix":
      return "app_store_keyword_matrix";
    case "share_of_search":
      return "app_store_share_of_search";
    default:
      return undefined;
  }
}

function earliestIsoDate(values: readonly string[]): string {
  return values.reduce((earliest, candidate) =>
    Date.parse(candidate) < Date.parse(earliest) ? candidate : earliest,
  );
}
