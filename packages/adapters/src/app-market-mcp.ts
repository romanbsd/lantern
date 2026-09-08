import { Buffer } from "node:buffer";
import {
  Client,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/client";
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from "@modelcontextprotocol/client/stdio";
import {
  AppMarketResultSchema,
  appMarketAdapterRevision,
  type AppMarketOperation,
  type AppMarketResult,
} from "@lantern/contracts";
import type { JsonValue } from "@lantern/company-model";
import type { LanternLogger } from "@lantern/observability";
import { normalizeError } from "@lantern/observability";
import { z } from "zod";

export const MAX_APP_MARKET_MCP_RESULT_BYTES = 512 * 1_024;
export const appMarketMcpToolNames = [
  "app_profile",
  "market_map",
  "keyword_matrix",
  "share_of_search",
  "studio_releases",
] as const;

const LeaderboardAppSchema = z
  .object({
    rank: z.number().int().positive(),
    id: z.string(),
    name: z.string(),
    studio: z.string(),
    rating: z.number().nullable(),
    ratings_count: z.number().int().nonnegative().nullable(),
    focus: z.boolean().optional(),
    rival: z.boolean().optional(),
  })
  .loose();
const StudioSchema = z
  .object({
    studio: z.string(),
    studio_id: z.string().nullable(),
    apps_in_top: z.number().int().nonnegative(),
    best_rank: z.number().int().positive(),
    total_ratings: z.number().int().nonnegative(),
    examples: z.array(z.string()),
  })
  .loose();
const ProfileSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    studio: z.string(),
    studio_id: z.string().nullable(),
    bundle_id: z.string(),
    price: z.number().nullable(),
    currency: z.string().nullable(),
    free: z.boolean(),
    rating: z.number().nullable(),
    ratings_count: z.number().int().nonnegative().nullable(),
    genre: z.string().nullable(),
    genres: z.array(z.string()),
    released: z.string().nullable(),
    updated: z.string().nullable(),
    version: z.string().nullable(),
    url: z.string().nullable(),
    description: z.string(),
    min_os: z.string().nullable(),
    content_rating: z.string().nullable(),
    size_mb: z.number().nullable(),
    languages: z.number().int().nonnegative().nullable(),
    screenshots: z.number().int().nonnegative().nullable(),
  })
  .loose();
const MarketMapSchema = z
  .object({
    keyword: z.string(),
    country: z.string(),
    result_count: z.number().int().nonnegative().max(200),
    top_apps: z.array(LeaderboardAppSchema).max(15),
    studios: z.array(StudioSchema).max(10),
    stats: z.record(z.string(), z.json()),
  })
  .loose();
const KeywordMatrixSchema = z
  .object({
    country: z.string(),
    apps: z.record(z.string(), z.string()),
    rows: z
      .array(
        z.object({
          keyword: z.string(),
          result_count: z.number().int().nonnegative().max(200),
          ranks: z.record(z.string(), z.number().int().positive().nullable()),
        }),
      )
      .max(10),
    summary: z.array(z.record(z.string(), z.json())).max(10),
  })
  .loose();
const ShareOfSearchSchema = z
  .object({
    keyword: z.string(),
    country: z.string(),
    result_count: z.number().int().nonnegative().max(200),
    leaderboard: z.array(LeaderboardAppSchema).max(50),
    focus_summary: z.record(z.string(), z.json()).nullable().optional(),
    studio_concentration: z.array(StudioSchema).max(5),
  })
  .loose();
const ReleaseAppSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    released: z.string().nullable(),
    updated: z.string().nullable(),
    version: z.string().nullable(),
    rating: z.number().nullable(),
    ratings_count: z.number().int().nonnegative().nullable(),
  })
  .loose();
const StudioReleasesSchema = z
  .object({
    studio: z.record(z.string(), z.json()),
    country: z.string(),
    months: z.number().int().min(1).max(36),
    since: z.string(),
    portfolio_apps: z.number().int().nonnegative(),
    new_apps: z.array(ReleaseAppSchema).max(25),
    updated_apps: z.array(ReleaseAppSchema).max(25),
  })
  .loose();

export class AppMarketMcpError extends Error {
  override readonly name = "AppMarketMcpError";

  constructor(
    message: string,
    readonly kind:
      "configuration" | "contract" | "provider" | "timeout" | "unavailable",
    readonly retryable: boolean,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export type AppMarketMcpInvoker = {
  listTools: () => Promise<Tool[]>;
  callTool: (
    name: string,
    arguments_: Record<string, unknown>,
  ) => Promise<unknown>;
};

export class AppMarketMcpClient {
  constructor(
    private readonly invoker: AppMarketMcpInvoker,
    private readonly logger?: LanternLogger,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async verify(): Promise<void> {
    const available = new Set(
      (await this.invoker.listTools()).map((tool) => tool.name),
    );
    const missing = appMarketMcpToolNames.filter(
      (name) => !available.has(name),
    );
    if (missing.length > 0) {
      throw new AppMarketMcpError(
        `app-market-mcp is missing required tools: ${missing.join(", ")}`,
        "configuration",
        false,
      );
    }
  }

  async collect(
    country: string,
    operation: AppMarketOperation,
  ): Promise<AppMarketResult> {
    const startedAt = Date.now();
    const { tool, args, kind, coverageLimit } = toolRequest(country, operation);
    if (!(appMarketMcpToolNames as readonly string[]).includes(tool)) {
      throw new AppMarketMcpError(
        "app-market-mcp tool is not allowed",
        "configuration",
        false,
      );
    }
    try {
      const raw = await this.invoker.callTool(tool, args);
      const result = AppMarketResultSchema.parse({
        provider: "app-market-mcp",
        adapterRevision: appMarketAdapterRevision,
        observedAt: this.now().toISOString(),
        country,
        kind,
        coverageLimit,
        query: operation,
        data: normalizeResult(operation, raw),
      });
      this.logger?.info(
        {
          eventType: "adapter.app_market_mcp.completed",
          tool,
          kind,
          durationMs: Date.now() - startedAt,
        },
        "app-market-mcp collection completed",
      );
      return result;
    } catch (error) {
      if (error instanceof AppMarketMcpError) throw error;
      if (error instanceof z.ZodError) {
        throw new AppMarketMcpError(
          "app-market-mcp returned an invalid result",
          "contract",
          false,
          { cause: error },
        );
      }
      throw normalizeAppMarketMcpError(error);
    }
  }
}

export type StdioAppMarketMcpOptions = {
  command: string;
  args?: string[];
  timeoutMs: number;
  logger?: LanternLogger;
};

export async function withStdioAppMarketMcp<T>(
  options: StdioAppMarketMcpOptions,
  execute: (client: AppMarketMcpClient) => Promise<T>,
): Promise<T> {
  let client: Client | undefined;
  try {
    const transport = new StdioClientTransport({
      command: options.command,
      ...(options.args ? { args: options.args } : {}),
      env: { ...getDefaultEnvironment(), NODE_ENV: "production" },
      stderr: "pipe",
    });
    transport.stderr?.on("data", (chunk: Buffer) => {
      const output = chunk.toString("utf8").trim();
      if (output)
        options.logger?.debug(
          {
            eventType: "adapter.app_market_mcp.stderr",
            byteLength: Buffer.byteLength(output),
          },
          "app-market-mcp stderr",
        );
    });
    client = new Client({ name: "lantern-worker", version: "1.0.0" });
    await client.connect(transport, {
      timeout: options.timeoutMs,
      maxTotalTimeout: options.timeoutMs,
    });
    const connectedClient = client;
    const invoker: AppMarketMcpInvoker = {
      listTools: async () =>
        (
          await connectedClient.listTools(undefined, {
            timeout: options.timeoutMs,
            maxTotalTimeout: options.timeoutMs,
          })
        ).tools,
      callTool: async (name, arguments_) =>
        extractAppMarketMcpToolResult(
          await connectedClient.callTool(
            { name, arguments: arguments_ },
            {
              timeout: options.timeoutMs,
              maxTotalTimeout: options.timeoutMs,
            },
          ),
        ),
    };
    return await execute(new AppMarketMcpClient(invoker, options.logger));
  } catch (error) {
    throw normalizeAppMarketMcpError(error);
  } finally {
    if (client) {
      try {
        await client.close();
      } catch (error) {
        options.logger?.error(
          {
            err: normalizeError(error),
            eventType: "adapter.app_market_mcp.client_close_failed",
          },
          "app-market-mcp client close failed",
        );
      }
    }
  }
}

export function extractAppMarketMcpToolResult(result: CallToolResult): unknown {
  if (result.isError)
    throw new AppMarketMcpError(toolErrorMessage(result), "provider", false);
  const serialized = JSON.stringify(result.structuredContent ?? result.content);
  if (Buffer.byteLength(serialized, "utf8") > MAX_APP_MARKET_MCP_RESULT_BYTES) {
    throw new AppMarketMcpError(
      "app-market-mcp result exceeds byte limit",
      "contract",
      false,
    );
  }
  if (result.structuredContent !== undefined) return result.structuredContent;
  const blocks = result.content.filter(
    (
      block,
    ): block is Extract<(typeof result.content)[number], { type: "text" }> =>
      block.type === "text",
  );
  if (blocks.length !== 1)
    throw new AppMarketMcpError(
      "app-market-mcp result must contain one JSON result",
      "contract",
      false,
    );
  const [block] = blocks;
  if (!block)
    throw new AppMarketMcpError(
      "app-market-mcp result is missing its JSON result",
      "contract",
      false,
    );
  try {
    return JSON.parse(block.text) as unknown;
  } catch (error) {
    throw new AppMarketMcpError(
      "app-market-mcp result is not valid JSON",
      "contract",
      false,
      { cause: error },
    );
  }
}

function toolRequest(
  country: string,
  operation: AppMarketOperation,
): {
  tool: string;
  args: Record<string, unknown>;
  kind: AppMarketResult["kind"];
  coverageLimit: number;
} {
  switch (operation.kind) {
    case "public_profile":
      return {
        tool: "app_profile",
        args: {
          country,
          ...(operation.appId
            ? { id: operation.appId }
            : { bundle_id: operation.bundleId }),
        },
        kind: "app_store_public_profile" as const,
        coverageLimit: 1,
      };
    case "market_map":
      return {
        tool: "market_map",
        args: { country, keyword: operation.keyword },
        kind: "app_store_market_map" as const,
        coverageLimit: 200,
      };
    case "keyword_matrix":
      return {
        tool: "keyword_matrix",
        args: {
          country,
          keywords: operation.keywords,
          app_ids: operation.appIds,
        },
        kind: "app_store_keyword_matrix" as const,
        coverageLimit: 200,
      };
    case "share_of_search":
      return {
        tool: "share_of_search",
        args: {
          country,
          keyword: operation.keyword,
          ...(operation.focusAppId
            ? { focus_app_id: operation.focusAppId }
            : {}),
          competitor_ids: operation.competitorIds,
        },
        kind: "app_store_share_of_search" as const,
        coverageLimit: 200,
      };
    case "studio_activity":
      return {
        tool: "studio_releases",
        args: {
          country,
          studio_id: operation.studioId,
          months: operation.months,
        },
        kind: "app_store_studio_activity" as const,
        coverageLimit: 200,
      };
  }
  throw new AppMarketMcpError(
    "Unsupported app-market-mcp operation",
    "configuration",
    false,
  );
}

function normalizeResult(
  operation: AppMarketOperation,
  raw: unknown,
): Record<string, JsonValue> {
  switch (operation.kind) {
    case "public_profile": {
      const value = ProfileSchema.parse(raw);
      return {
        appId: value.id,
        bundleId: value.bundle_id,
        name: value.name,
        studio: value.studio,
        studioId: value.studio_id,
        price: value.price,
        currency: value.currency,
        free: value.free,
        rating: value.rating,
        ratingsCount: value.ratings_count,
        genre: value.genre,
        genres: value.genres,
        released: value.released,
        updated: value.updated,
        version: value.version,
        url: value.url,
        description: value.description,
        minimumOs: value.min_os,
        contentRating: value.content_rating,
        sizeMb: value.size_mb,
        languageCount: value.languages,
        screenshotCount: value.screenshots,
      };
    }
    case "market_map": {
      const value = MarketMapSchema.parse(raw);
      return {
        keyword: value.keyword,
        resultCount: value.result_count,
        topApps: value.top_apps.map(normalizeApp),
        studios: value.studios.map(normalizeStudio),
        stats: value.stats,
      };
    }
    case "keyword_matrix": {
      const value = KeywordMatrixSchema.parse(raw);
      return {
        apps: value.apps,
        rows: value.rows.map((row) => ({
          keyword: row.keyword,
          resultCount: row.result_count,
          ranks: row.ranks,
        })),
        summary: value.summary,
      };
    }
    case "share_of_search": {
      const value = ShareOfSearchSchema.parse(raw);
      return {
        keyword: value.keyword,
        resultCount: value.result_count,
        leaderboard: value.leaderboard.map(normalizeApp),
        focusSummary: value.focus_summary ?? null,
        studioConcentration: value.studio_concentration.map(normalizeStudio),
      };
    }
    case "studio_activity": {
      const value = StudioReleasesSchema.parse(raw);
      return {
        studio: value.studio,
        months: value.months,
        since: value.since,
        portfolioApps: value.portfolio_apps,
        newApps: value.new_apps.map(normalizeRelease),
        updatedApps: value.updated_apps.map(normalizeRelease),
      };
    }
  }
  throw new AppMarketMcpError(
    "Unsupported app-market-mcp operation",
    "configuration",
    false,
  );
}

function normalizeApp(value: z.infer<typeof LeaderboardAppSchema>) {
  return {
    rank: value.rank,
    appId: value.id,
    name: value.name,
    studio: value.studio,
    rating: value.rating,
    ratingsCount: value.ratings_count,
    ...(value.focus === undefined ? {} : { focus: value.focus }),
    ...(value.rival === undefined ? {} : { rival: value.rival }),
  };
}
function normalizeStudio(value: z.infer<typeof StudioSchema>) {
  return {
    studio: value.studio,
    studioId: value.studio_id,
    appsInTop: value.apps_in_top,
    bestRank: value.best_rank,
    totalRatings: value.total_ratings,
    examples: value.examples,
  };
}
function normalizeRelease(value: z.infer<typeof ReleaseAppSchema>) {
  return {
    appId: value.id,
    name: value.name,
    released: value.released,
    updated: value.updated,
    version: value.version,
    rating: value.rating,
    ratingsCount: value.ratings_count,
  };
}
function toolErrorMessage(result: CallToolResult): string {
  const text = result.content.find((block) => block.type === "text");
  return text?.type === "text"
    ? text.text.slice(0, 1_000)
    : "app-market-mcp tool failed";
}
function normalizeAppMarketMcpError(error: unknown): AppMarketMcpError {
  if (error instanceof AppMarketMcpError) return error;
  if (error instanceof Error && /timeout|timed out/i.test(error.message))
    return new AppMarketMcpError(
      "app-market-mcp request timed out",
      "timeout",
      true,
      { cause: error },
    );
  return new AppMarketMcpError(
    "app-market-mcp is unavailable",
    "unavailable",
    true,
    { cause: error },
  );
}
