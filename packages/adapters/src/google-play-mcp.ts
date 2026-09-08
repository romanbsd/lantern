import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  StoreListingContentSchema,
  googlePlayMcpReadSessionMethods,
  type StoreListingContent,
} from "@lantern/contracts";
import type { LanternLogger } from "@lantern/observability";
import { normalizeError } from "@lantern/observability";
import { z } from "zod";

export const googlePlayMcpAdapterRevision =
  "mcp-factory-google-play@30a8a05a0d9b025da35152beee3ebfdc3d927779";
export const MAX_GOOGLE_PLAY_MCP_RESULT_BYTES = 512 * 1_024;

const InsertResultSchema = z
  .object({ id: z.string().trim().min(1).max(500) })
  .loose();
const DetailsResultSchema = z
  .object({ defaultLanguage: z.string().trim().min(2).max(35) })
  .loose();
const ListingSchema = z
  .object({
    language: z.string().trim().min(2).max(35),
    title: z.string().trim().min(1).max(200),
    shortDescription: z.string().max(500).optional(),
    fullDescription: z.string().max(10_000).optional(),
    video: z.string().max(2_000).optional(),
  })
  .loose();
const ListingsResultSchema = z
  .object({ listings: ListingSchema.array().min(1).max(200) })
  .loose();

export type GooglePlayMcpListing = {
  content: StoreListingContent;
  providerResultSha256Input: unknown;
};

export type GooglePlayMcpInvoker = {
  listTools: () => Promise<readonly Pick<Tool, "name">[]>;
  callTool: (
    name: string,
    arguments_: Readonly<Record<string, unknown>>,
  ) => Promise<unknown>;
};

export class GooglePlayMcpError extends Error {
  override readonly name = "GooglePlayMcpError";

  constructor(
    message: string,
    readonly kind:
      | "configuration"
      | "contract"
      | "provider"
      | "timeout"
      | "unavailable"
      | "cleanup_failed",
    readonly retryable: boolean,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export class GooglePlayMcpListingCollector {
  constructor(
    private readonly invoker: GooglePlayMcpInvoker,
    private readonly logger?: LanternLogger,
  ) {}

  async collect(packageName: string): Promise<GooglePlayMcpListing> {
    const startedAt = Date.now();
    await this.assertRequiredMethods();
    let editId: string | undefined;
    let operation:
      | { readonly ok: true; readonly value: GooglePlayMcpListing }
      | { readonly ok: false; readonly error: unknown };
    try {
      const inserted = InsertResultSchema.parse(
        await this.invoker.callTool("edits_insert", {
          packageName,
          body: {},
        }),
      );
      editId = inserted.id;
      // Keep one bounded session strictly ordered so deletion cannot race a
      // still-running sibling read after Promise.all rejects early.
      const detailsRaw = await this.invoker.callTool("edits_details_get", {
        packageName,
        editId,
      });
      const listingsRaw = await this.invoker.callTool("edits_listings_list", {
        packageName,
        editId,
      });
      const details = DetailsResultSchema.parse(detailsRaw);
      const listings = ListingsResultSchema.parse(listingsRaw);
      const content = normalizeListing(
        details.defaultLanguage,
        listings.listings,
      );
      operation = {
        ok: true,
        value: {
          content,
          providerResultSha256Input: {
            details: detailsRaw,
            listings: listingsRaw,
          },
        },
      };
    } catch (error) {
      operation = { ok: false, error };
    }

    let cleanupError: unknown;
    if (editId) {
      try {
        await this.invoker.callTool("edits_delete", { packageName, editId });
      } catch (error) {
        cleanupError = error;
      }
    }
    if (cleanupError) {
      const error = new GooglePlayMcpError(
        "Google Play MCP read-session edit could not be deleted",
        "cleanup_failed",
        false,
        { cause: cleanupError },
      );
      this.logger?.error(
        {
          err: normalizeError(error),
          eventType: "adapter.google_play_mcp.cleanup_failed",
          packageName,
        },
        error.message,
      );
      throw error;
    }
    if (!operation.ok) {
      throw normalizeMcpError(operation.error);
    }
    this.logger?.info(
      {
        eventType: "adapter.google_play_mcp.completed",
        packageName,
        durationMs: Date.now() - startedAt,
        localizationCount: operation.value.content.localizations.length,
      },
      "Google Play MCP listing collection completed",
    );
    return operation.value;
  }

  private async assertRequiredMethods(): Promise<void> {
    const available = new Set(
      (await this.invoker.listTools()).map((tool) => tool.name),
    );
    const missing = googlePlayMcpReadSessionMethods.filter(
      (method) => !available.has(method),
    );
    if (missing.length > 0) {
      throw new GooglePlayMcpError(
        `Google Play MCP is missing required methods: ${missing.join(", ")}`,
        "configuration",
        false,
      );
    }
  }
}

export type StdioGooglePlayMcpOptions = {
  command: string;
  args?: readonly string[];
  serviceAccountJson: string;
  timeoutMs: number;
  configPath?: string;
  logger?: LanternLogger;
};

export async function withStdioGooglePlayMcp<T>(
  options: StdioGooglePlayMcpOptions,
  execute: (collector: GooglePlayMcpListingCollector) => Promise<T>,
): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "lantern-google-play-mcp-"));
  const credentialsPath = join(directory, "service-account.json");
  let client: Client | undefined;
  try {
    await writeFile(credentialsPath, options.serviceAccountJson, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    const environment = {
      ...getDefaultEnvironment(),
      GOOGLE_APPLICATION_CREDENTIALS: credentialsPath,
      ...(options.configPath ? { MCP_FACTORY_CONFIG: options.configPath } : {}),
    };
    const transport = new StdioClientTransport({
      command: options.command,
      ...(options.args ? { args: [...options.args] } : {}),
      env: environment,
      stderr: "pipe",
      maxBufferSize: MAX_GOOGLE_PLAY_MCP_RESULT_BYTES,
    });
    transport.stderr?.on("data", (chunk: Buffer | string) => {
      const output = String(chunk);
      options.logger?.debug(
        {
          eventType: "adapter.google_play_mcp.stderr",
          outputBytes: Buffer.byteLength(output, "utf8"),
          outputSha256: createHash("sha256").update(output).digest("hex"),
        },
        "Google Play MCP emitted a diagnostic",
      );
    });
    client = new Client(
      { name: "lantern-worker", version: "0.1.0" },
      { enforceStrictCapabilities: true },
    );
    await client.connect(transport, {
      timeout: options.timeoutMs,
      maxTotalTimeout: options.timeoutMs,
    });
    const connectedClient = client;
    const invoker: GooglePlayMcpInvoker = {
      listTools: async () =>
        (await connectedClient.listTools(undefined, requestOptions(options)))
          .tools,
      callTool: async (name, arguments_) =>
        extractGooglePlayMcpToolResult(
          await connectedClient.callTool(
            { name, arguments: { ...arguments_ } },
            requestOptions(options),
          ),
        ),
    };
    return await execute(
      new GooglePlayMcpListingCollector(invoker, options.logger),
    );
  } catch (error) {
    throw normalizeMcpError(error);
  } finally {
    if (client) {
      try {
        await client.close();
      } catch (error) {
        options.logger?.error(
          {
            err: normalizeError(error),
            eventType: "adapter.google_play_mcp.client_close_failed",
          },
          "Google Play MCP client close failed",
        );
      }
    }
    await rm(directory, { recursive: true, force: true });
  }
}

function requestOptions(options: StdioGooglePlayMcpOptions) {
  return {
    timeout: options.timeoutMs,
    maxTotalTimeout: options.timeoutMs,
  } as const;
}

export function extractGooglePlayMcpToolResult(
  result: CallToolResult,
): unknown {
  if (result.isError) {
    throw new GooglePlayMcpError(toolErrorMessage(result), "provider", false);
  }
  const serialized = JSON.stringify(result.structuredContent ?? result.content);
  if (
    Buffer.byteLength(serialized, "utf8") > MAX_GOOGLE_PLAY_MCP_RESULT_BYTES
  ) {
    throw new GooglePlayMcpError(
      "Google Play MCP result exceeds the configured byte limit",
      "contract",
      false,
    );
  }
  if (result.structuredContent !== undefined) return result.structuredContent;
  const textBlocks = result.content.filter(
    (
      block,
    ): block is Extract<(typeof result.content)[number], { type: "text" }> =>
      block.type === "text",
  );
  const [textBlock] = textBlocks;
  if (!textBlock || textBlocks.length !== 1) {
    throw new GooglePlayMcpError(
      "Google Play MCP result must contain structured content or one JSON text block",
      "contract",
      false,
    );
  }
  try {
    return JSON.parse(textBlock.text) as unknown;
  } catch (error) {
    throw new GooglePlayMcpError(
      "Google Play MCP returned invalid JSON",
      "contract",
      false,
      { cause: error },
    );
  }
}

function toolErrorMessage(result: CallToolResult): string {
  return result.content.length > 0
    ? "Google Play MCP tool reported a failure result"
    : "Google Play MCP tool failed without diagnostic content";
}

function normalizeListing(
  defaultLanguage: string,
  listings: readonly z.infer<typeof ListingSchema>[],
): StoreListingContent {
  const localizations = [...listings]
    .sort((left, right) => left.language.localeCompare(right.language))
    .map((listing) => ({
      locale: listing.language,
      name: listing.title,
      subtitle: null,
      shortDescription: listing.shortDescription ?? null,
      fullDescription: listing.fullDescription ?? null,
      promotionalText: null,
      keywords: [],
      releaseNotes: null,
    }));
  return StoreListingContentSchema.parse({
    defaultLocale: defaultLanguage,
    localizations,
    screenshots: [],
    rating: null,
    reviews: [],
  });
}

function normalizeMcpError(error: unknown): GooglePlayMcpError {
  if (error instanceof GooglePlayMcpError) return error;
  if (error instanceof z.ZodError) {
    return new GooglePlayMcpError(
      "Google Play MCP response failed contract validation",
      "contract",
      false,
      { cause: error },
    );
  }
  if (error instanceof Error && /timeout|timed out/i.test(error.message)) {
    return new GooglePlayMcpError(
      "Google Play MCP request timed out",
      "timeout",
      true,
      { cause: error },
    );
  }
  return new GooglePlayMcpError(
    "Google Play MCP is unavailable",
    "unavailable",
    true,
    { cause: error },
  );
}
