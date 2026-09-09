import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StdioClientTransport,
  getDefaultEnvironment,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  AsoConnectCurrentMetadataResultSchema,
  AsoConnectValidationResultSchema,
  asoConnectAdapterRevision,
  type AsoConnectResult,
} from "@lantern/contracts";
import type { StoreListingProposal } from "@lantern/contracts";
import type { LanternLogger } from "@lantern/observability";
import { normalizeError } from "@lantern/observability";
import { z } from "zod";
import { parseAppleApiCredentials } from "./apple-app-store-connect.js";

export const MAX_ASO_CONNECT_RESULT_BYTES = 512 * 1_024;
export const asoConnectAllowedToolNames = [
  "validate_metadata",
  "asc_get_current_metadata",
] as const;

const ValidationResponseSchema = z
  .object({
    valid: z.boolean(),
    errors: z.array(z.string().max(500)).max(20),
    warnings: z.array(z.string().max(500)).max(20),
    charCounts: z
      .object({
        title: z.string(),
        subtitle: z.string(),
        keywords: z.string(),
        keywordsRemaining: z.number().int(),
      })
      .loose(),
    keywordCount: z.number().int().nonnegative(),
  })
  .loose();

const MetadataTextSchema = z.string().max(10_000).nullish();
const MetadataFieldsSchema = z
  .object({
    name: MetadataTextSchema,
    subtitle: MetadataTextSchema,
    keywords: MetadataTextSchema,
    description: MetadataTextSchema,
    whatsNew: MetadataTextSchema,
    promotionalText: MetadataTextSchema,
    supportUrl: MetadataTextSchema,
    marketingUrl: MetadataTextSchema,
  })
  .loose();
const CurrentMetadataResponseSchema = z
  .object({
    app: z
      .object({ bundleId: z.string(), primaryLocale: z.string().nullish() })
      .loose(),
    requestedLocale: z.string(),
    localeStatus: z
      .object({
        versionLocaleExists: z.boolean(),
        editableLocaleExists: z.boolean(),
        appInfoLocaleExists: z.boolean(),
        existingVersionLocales: z.array(z.string()).max(200),
        existingEditableLocales: z.array(z.string()).max(200),
        existingAppInfoLocales: z.array(z.string()).max(200),
      })
      .loose(),
    current: MetadataFieldsSchema,
    editable: MetadataFieldsSchema.nullable(),
  })
  .loose();

export class AsoConnectError extends Error {
  override readonly name = "AsoConnectError";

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

export type AsoConnectInvoker = {
  listTools: () => Promise<readonly Pick<Tool, "name">[]>;
  callTool: (
    name: string,
    arguments_: Readonly<Record<string, unknown>>,
  ) => Promise<unknown>;
};

export class AsoConnectClient {
  constructor(
    private readonly invoker: AsoConnectInvoker,
    private readonly logger?: LanternLogger,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async verify(): Promise<void> {
    const available = new Set(
      (await this.invoker.listTools()).map(({ name }) => name),
    );
    const missing = asoConnectAllowedToolNames.filter(
      (name) => !available.has(name),
    );
    if (missing.length > 0) {
      throw new AsoConnectError(
        `ASO Connect is missing required tools: ${missing.join(", ")}`,
        "configuration",
        false,
      );
    }
  }

  async validateProposal(
    proposal: StoreListingProposal,
  ): Promise<AsoConnectResult> {
    const startedAt = Date.now();
    const localizations = [];
    for (const localization of proposal.targetContent.localizations) {
      const raw = await this.callAllowed("validate_metadata", {
        title: localization.name,
        subtitle: localization.subtitle ?? "",
        keywords: localization.keywords.join(","),
      });
      const parsed = parseProviderResult(ValidationResponseSchema, raw);
      localizations.push({
        locale: localization.locale,
        valid: parsed.valid,
        errors: parsed.errors,
        warnings: parsed.warnings,
        characterCounts: {
          title: countPrefix(parsed.charCounts.title),
          subtitle: countPrefix(parsed.charCounts.subtitle),
          keywords: countPrefix(parsed.charCounts.keywords),
          keywordsRemaining: parsed.charCounts.keywordsRemaining,
        },
        keywordCount: parsed.keywordCount,
      });
    }
    const result = AsoConnectValidationResultSchema.parse({
      provider: "aso-connect",
      adapterRevision: asoConnectAdapterRevision,
      observedAt: this.now().toISOString(),
      kind: "metadata_validation",
      proposalId: proposal.id,
      proposalContentSha256: proposal.targetContentSha256,
      valid: localizations.every(({ valid }) => valid),
      localizations,
    });
    this.logger?.info(
      {
        eventType: "adapter.aso_connect.validation_completed",
        proposalId: proposal.id,
        localizationCount: localizations.length,
        valid: result.valid,
        durationMs: Date.now() - startedAt,
      },
      "ASO Connect metadata validation completed",
    );
    return result;
  }

  async getCurrentMetadata(
    bundleId: string,
    locale: string,
  ): Promise<AsoConnectResult> {
    const startedAt = Date.now();
    const raw = parseProviderResult(
      CurrentMetadataResponseSchema,
      await this.callAllowed("asc_get_current_metadata", { bundleId, locale }),
    );
    if (raw.app.bundleId !== bundleId || raw.requestedLocale !== locale) {
      throw new AsoConnectError(
        "ASO Connect returned metadata outside the requested scope",
        "contract",
        false,
      );
    }
    const status = raw.localeStatus;
    const current =
      status.versionLocaleExists || status.appInfoLocaleExists
        ? normalizeCurrent(
            raw.current,
            status.versionLocaleExists,
            status.appInfoLocaleExists,
          )
        : null;
    const editable =
      status.editableLocaleExists && raw.editable
        ? normalizeEditable(raw.editable)
        : null;
    const result = AsoConnectCurrentMetadataResultSchema.parse({
      provider: "aso-connect",
      adapterRevision: asoConnectAdapterRevision,
      observedAt: this.now().toISOString(),
      kind: "current_metadata",
      bundleId,
      requestedLocale: locale,
      primaryLocale: raw.app.primaryLocale ?? null,
      localeStatus: {
        versionLocaleExists: status.versionLocaleExists,
        editableLocaleExists: status.editableLocaleExists,
        appInfoLocaleExists: status.appInfoLocaleExists,
        existingVersionLocales: status.existingVersionLocales,
        existingEditableLocales: status.existingEditableLocales,
        existingAppInfoLocales: status.existingAppInfoLocales,
      },
      current,
      editable,
    });
    this.logger?.info(
      {
        eventType: "adapter.aso_connect.metadata_read_completed",
        bundleId,
        locale,
        exactLocale: current !== null,
        durationMs: Date.now() - startedAt,
      },
      "ASO Connect metadata read completed",
    );
    return result;
  }

  private async callAllowed(
    name: (typeof asoConnectAllowedToolNames)[number],
    args: Readonly<Record<string, unknown>>,
  ): Promise<unknown> {
    if (!(asoConnectAllowedToolNames as readonly string[]).includes(name)) {
      throw new AsoConnectError(
        "ASO Connect tool is not allowed",
        "configuration",
        false,
      );
    }
    try {
      return await this.invoker.callTool(name, args);
    } catch (error) {
      if (error instanceof AsoConnectError) throw error;
      if (error instanceof z.ZodError) {
        throw new AsoConnectError(
          "ASO Connect returned an invalid result",
          "contract",
          false,
          { cause: error },
        );
      }
      throw normalizeAsoConnectError(error);
    }
  }
}

export type StdioAsoConnectOptions = {
  command: string;
  args?: readonly string[];
  timeoutMs: number;
  secretJson?: string;
  nodeCommand?: string;
  logger?: LanternLogger;
};

export async function withStdioAsoConnect<T>(
  options: StdioAsoConnectOptions,
  execute: (client: AsoConnectClient) => Promise<T>,
): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "lantern-aso-connect-"));
  let client: Client | undefined;
  try {
    const environment = { ...getDefaultEnvironment() };
    if (options.secretJson) {
      const credentials = parseAppleApiCredentials(options.secretJson);
      const keyPath = join(directory, "AuthKey.p8");
      await writeFile(keyPath, credentials.privateKey.replaceAll("\\n", "\n"), {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      });
      Object.assign(environment, {
        ASC_KEY_ID: credentials.keyId,
        ASC_ISSUER_ID: credentials.issuerId,
        ASC_PRIVATE_KEY_PATH: keyPath,
      });
    }
    if (options.nodeCommand) {
      environment.LANTERN_ASO_CONNECT_NODE_COMMAND = options.nodeCommand;
    }
    const transport = new StdioClientTransport({
      command: options.command,
      ...(options.args ? { args: [...options.args] } : {}),
      env: environment,
      stderr: "pipe",
    });
    transport.stderr?.on("data", (chunk: Buffer) => {
      const output = chunk.toString("utf8").trim();
      if (output)
        options.logger?.debug(
          {
            eventType: "adapter.aso_connect.stderr",
            bytes: Buffer.byteLength(output),
          },
          "ASO Connect stderr",
        );
    });
    client = new Client({ name: "lantern-worker", version: "1.0.0" });
    await client.connect(transport, {
      timeout: options.timeoutMs,
      maxTotalTimeout: options.timeoutMs,
    });
    const connectedClient = client;
    const invoker: AsoConnectInvoker = {
      listTools: async () =>
        (
          await connectedClient.listTools(undefined, {
            timeout: options.timeoutMs,
            maxTotalTimeout: options.timeoutMs,
          })
        ).tools,
      callTool: async (name, arguments_) =>
        extractAsoConnectToolResult(
          (await connectedClient.callTool(
            { name, arguments: arguments_ },
            undefined,
            { timeout: options.timeoutMs, maxTotalTimeout: options.timeoutMs },
          )) as CallToolResult,
        ),
    };
    const adapter = new AsoConnectClient(invoker, options.logger);
    await adapter.verify();
    return await execute(adapter);
  } catch (error) {
    if (error instanceof AsoConnectError) throw error;
    throw normalizeAsoConnectError(error);
  } finally {
    if (client) {
      try {
        await client.close();
      } catch (error) {
        options.logger?.error(
          {
            err: normalizeError(error),
            eventType: "adapter.aso_connect.client_close_failed",
          },
          "ASO Connect client close failed",
        );
      }
    }
    try {
      await rm(directory, { recursive: true, force: true });
    } catch (error) {
      options.logger?.error(
        {
          err: normalizeError(error),
          eventType: "adapter.aso_connect.cleanup_failed",
        },
        "ASO Connect temporary credential cleanup failed",
      );
    }
  }
}

export function extractAsoConnectToolResult(result: CallToolResult): unknown {
  if (result.isError)
    throw new AsoConnectError(toolErrorMessage(result), "provider", false);
  const serialized = JSON.stringify(result.structuredContent ?? result.content);
  if (Buffer.byteLength(serialized, "utf8") > MAX_ASO_CONNECT_RESULT_BYTES) {
    throw new AsoConnectError(
      "ASO Connect result exceeds byte limit",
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
  if (textBlocks.length !== 1 || !textBlocks[0]) {
    throw new AsoConnectError(
      "ASO Connect result must contain one JSON text block",
      "contract",
      false,
    );
  }
  try {
    return JSON.parse(textBlocks[0].text) as unknown;
  } catch (error) {
    throw new AsoConnectError(
      "ASO Connect returned invalid JSON",
      "contract",
      false,
      { cause: error },
    );
  }
}

function countPrefix(value: string): number {
  const match = /^(\d+)\//.exec(value);
  if (!match)
    throw new AsoConnectError(
      "ASO Connect returned an invalid character count",
      "contract",
      false,
    );
  return Number(match[1]);
}

function keywords(value: string | null | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function nullable(value: string | null | undefined): string | null {
  return value ?? null;
}

function normalizeCurrent(
  value: z.infer<typeof MetadataFieldsSchema>,
  versionLocaleExists = true,
  appInfoLocaleExists = true,
) {
  return {
    name: appInfoLocaleExists ? nullable(value.name) : null,
    subtitle: appInfoLocaleExists ? nullable(value.subtitle) : null,
    keywords: versionLocaleExists ? keywords(value.keywords) : [],
    description: versionLocaleExists ? nullable(value.description) : null,
    releaseNotes: versionLocaleExists ? nullable(value.whatsNew) : null,
    promotionalText: versionLocaleExists
      ? nullable(value.promotionalText)
      : null,
    supportUrl: versionLocaleExists ? nullable(value.supportUrl) : null,
    marketingUrl: versionLocaleExists ? nullable(value.marketingUrl) : null,
  };
}

function normalizeEditable(value: z.infer<typeof MetadataFieldsSchema>) {
  const current = normalizeCurrent(value);
  return {
    keywords: current.keywords,
    description: current.description,
    releaseNotes: current.releaseNotes,
    promotionalText: current.promotionalText,
    supportUrl: current.supportUrl,
    marketingUrl: current.marketingUrl,
  };
}

function normalizeAsoConnectError(error: unknown): AsoConnectError {
  const normalized = normalizeError(error);
  const timeout =
    normalized.name === "TimeoutError" ||
    /timed? out/i.test(normalized.message);
  return new AsoConnectError(
    timeout ? "ASO Connect timed out" : "ASO Connect transport failed",
    timeout ? "timeout" : "unavailable",
    true,
    { cause: error },
  );
}

function parseProviderResult<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new AsoConnectError(
      "ASO Connect returned an invalid result",
      "contract",
      false,
      { cause: parsed.error },
    );
  }
  return parsed.data;
}

function toolErrorMessage(result: CallToolResult): string {
  return result.content.length > 0
    ? "ASO Connect tool reported a failure"
    : "ASO Connect tool failed without diagnostic content";
}
