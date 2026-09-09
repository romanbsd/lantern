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
  AsoConnectPublicationResultSchema,
  AsoConnectValidationResultSchema,
  asoConnectAdapterRevision,
  type AsoConnectCurrentMetadataResult,
  type AsoConnectPublicationResult,
  type AsoConnectValidationResult,
} from "@lantern/contracts";
import type {
  StoreListingLocalization,
  StoreListingProposal,
} from "@lantern/contracts";
import type { LanternLogger } from "@lantern/observability";
import { normalizeError } from "@lantern/observability";
import { z } from "zod";
import { parseAppleApiCredentials } from "./apple-app-store-connect.js";

export const MAX_ASO_CONNECT_RESULT_BYTES = 512 * 1_024;
export const asoConnectAllowedToolNames = [
  "validate_metadata",
  "asc_get_current_metadata",
  "asc_update_version_localization",
  "asc_update_app_info_localization",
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

const WritableMetadataResponseSchema = CurrentMetadataResponseSchema.extend({
  app: z
    .object({
      id: z.string().min(1),
      bundleId: z.string(),
      primaryLocale: z.string().nullish(),
    })
    .loose(),
  liveVersion: z
    .object({ id: z.string().min(1) })
    .loose()
    .nullable(),
  editableVersion: z
    .object({ id: z.string().min(1) })
    .loose()
    .nullable(),
  localizationIds: z
    .object({
      appInfo: z.string().min(1).nullable(),
      appInfoId: z.string().min(1).nullable(),
      liveVersion: z.string().min(1).nullable(),
      editableVersion: z.string().min(1).nullable(),
    })
    .loose(),
}).loose();

const MutationResponseSchema = z
  .object({ id: z.string().min(1), locale: z.string().min(2) })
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
      | "cleanup_failed"
      | "reconciliation_required",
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
  ): Promise<AsoConnectValidationResult> {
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
  ): Promise<AsoConnectCurrentMetadataResult> {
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

  async publishProposal(
    proposal: StoreListingProposal,
    bundleId: string,
  ): Promise<AsoConnectPublicationResult> {
    const startedAt = Date.now();
    assertSupportedPublicationProposal(proposal);
    const validation = await this.validateProposal(proposal);
    if (!validation.valid) {
      throw new AsoConnectError(
        "ASO Connect rejected the listing proposal",
        "provider",
        false,
      );
    }

    const plans: PublicationPlan[] = [];
    for (const localization of proposal.targetContent.localizations) {
      const raw = await this.getWritableMetadata(bundleId, localization.locale);
      plans.push(...publicationPlans(raw, localization, bundleId));
    }

    let mutationDispatched = false;
    try {
      for (const plan of plans) {
        if (!plan.tool) continue;
        mutationDispatched = true;
        parseProviderResult(
          MutationResponseSchema,
          await this.callAllowed(plan.tool, plan.arguments),
        );
      }

      const resultingMetadata: AsoConnectCurrentMetadataResult[] = [];
      for (const localization of proposal.targetContent.localizations) {
        const metadata = await this.getCurrentMetadata(
          bundleId,
          localization.locale,
        );
        assertPublishedLocalization(
          localization,
          metadata,
          plans.filter((plan) => plan.locale === localization.locale),
        );
        resultingMetadata.push(metadata);
      }

      const result = AsoConnectPublicationResultSchema.parse({
        provider: "aso-connect",
        adapterRevision: asoConnectAdapterRevision,
        observedAt: this.now().toISOString(),
        kind: "metadata_publication",
        proposalId: proposal.id,
        proposalContentSha256: proposal.targetContentSha256,
        bundleId,
        operations: plans.map(
          ({ locale, target, operation, changedFields }) => ({
            locale,
            target,
            operation,
            changedFields,
          }),
        ),
        resultingMetadata,
      });
      this.logger?.info(
        {
          eventType: "adapter.aso_connect.publication_completed",
          proposalId: proposal.id,
          localizationCount: proposal.targetContent.localizations.length,
          changedOperationCount: plans.filter(
            ({ operation }) => operation !== "unchanged",
          ).length,
          durationMs: Date.now() - startedAt,
        },
        "ASO Connect metadata publication completed",
      );
      return result;
    } catch (error) {
      if (!mutationDispatched) throw error;
      throw new AsoConnectError(
        "ASO Connect publication requires resulting-state reconciliation",
        "reconciliation_required",
        false,
        { cause: error },
      );
    }
  }

  private async getWritableMetadata(
    bundleId: string,
    locale: string,
  ): Promise<WritableMetadataResponse> {
    const raw = parseProviderResult(
      WritableMetadataResponseSchema,
      await this.callAllowed("asc_get_current_metadata", { bundleId, locale }),
    );
    if (raw.app.bundleId !== bundleId || raw.requestedLocale !== locale) {
      throw new AsoConnectError(
        "ASO Connect returned metadata outside requested scope",
        "contract",
        false,
      );
    }
    return raw;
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

type WritableMetadataResponse = z.infer<typeof WritableMetadataResponseSchema>;
type PublishedField =
  | "name"
  | "subtitle"
  | "keywords"
  | "description"
  | "releaseNotes"
  | "promotionalText";
type PublicationPlan = {
  locale: string;
  target: "app_info" | "version";
  operation: "updated" | "unchanged";
  changedFields: PublishedField[];
  tool:
    | "asc_update_version_localization"
    | "asc_update_app_info_localization"
    | null;
  arguments: Readonly<Record<string, unknown>>;
};

const supportedPublicationFields = new Set([
  "name",
  "subtitle",
  "keywords",
  "fullDescription",
  "releaseNotes",
  "promotionalText",
]);

function assertSupportedPublicationProposal(
  proposal: StoreListingProposal,
): void {
  if (
    proposal.platform !== "apple_app_store" ||
    proposal.status !== "current"
  ) {
    throw new AsoConnectError(
      "ASO Connect publication requires a current Apple proposal",
      "configuration",
      false,
    );
  }
  for (const entry of proposal.diff) {
    const parts = entry.path.map(String);
    if (
      parts[0] !== "localizations" ||
      (parts.length > 2 && !supportedPublicationFields.has(parts.at(-1) ?? ""))
    ) {
      throw new AsoConnectError(
        "ASO Connect text publication does not support this proposal diff",
        "configuration",
        false,
      );
    }
  }
}

function publicationPlans(
  raw: WritableMetadataResponse,
  target: StoreListingLocalization,
  bundleId: string,
): PublicationPlan[] {
  const current = normalizeCurrent(
    raw.current,
    raw.localeStatus.versionLocaleExists,
    raw.localeStatus.appInfoLocaleExists,
  );
  const appInfoFields = changedNullableFields(target, current, [
    "name",
    "subtitle",
  ]);
  if (
    appInfoFields.length > 0 &&
    (!raw.localeStatus.appInfoLocaleExists || !raw.localizationIds.appInfo)
  ) {
    throw new AsoConnectError(
      `ASO Connect cannot update missing app-info locale ${target.locale}`,
      "configuration",
      false,
    );
  }

  const actualVersion =
    raw.localeStatus.editableLocaleExists && raw.editable
      ? normalizeEditable(raw.editable)
      : {
          keywords: current.keywords,
          description: current.description,
          releaseNotes: current.releaseNotes,
          promotionalText: current.promotionalText,
          supportUrl: current.supportUrl,
          marketingUrl: current.marketingUrl,
        };
  const desiredVersion = {
    keywords: target.keywords,
    description: target.fullDescription,
    releaseNotes: target.releaseNotes,
    promotionalText: target.promotionalText,
  };
  const versionFields = changedVersionFields(desiredVersion, actualVersion);
  if (
    versionFields.length > 0 &&
    (!raw.editableVersion ||
      !raw.localeStatus.editableLocaleExists ||
      !raw.localizationIds.editableVersion)
  ) {
    throw new AsoConnectError(
      `ASO Connect cannot update ${target.locale} without an editable version localization`,
      "configuration",
      false,
    );
  }

  const appInfoArguments: Record<string, unknown> = {
    localizationId: raw.localizationIds.appInfo,
    bundleId,
    source: "lantern",
  };
  for (const field of appInfoFields) {
    appInfoArguments[field] = target[field];
  }

  const versionArguments: Record<string, unknown> = {
    localizationId: raw.localizationIds.editableVersion,
    bundleId,
    source: "lantern",
  };
  for (const field of versionFields) {
    const providerField = field === "releaseNotes" ? "whatsNew" : field;
    versionArguments[providerField] = desiredVersion[field];
  }

  return [
    {
      locale: target.locale,
      target: "app_info",
      operation: appInfoFields.length > 0 ? "updated" : "unchanged",
      changedFields: appInfoFields,
      tool:
        appInfoFields.length > 0 ? "asc_update_app_info_localization" : null,
      arguments: appInfoArguments,
    },
    {
      locale: target.locale,
      target: "version",
      operation: versionFields.length > 0 ? "updated" : "unchanged",
      changedFields: versionFields,
      tool: versionFields.length > 0 ? "asc_update_version_localization" : null,
      arguments: versionArguments,
    },
  ];
}

function changedNullableFields(
  desired: StoreListingLocalization,
  actual: ReturnType<typeof normalizeCurrent>,
  fields: readonly ("name" | "subtitle")[],
): ("name" | "subtitle")[] {
  const changed: ("name" | "subtitle")[] = [];
  for (const field of fields) {
    if (desired[field] === actual[field]) continue;
    if (desired[field] === null) unsupportedClear(field);
    changed.push(field);
  }
  return changed;
}

type VersionMetadata = {
  keywords: string[];
  description: string | null;
  releaseNotes: string | null;
  promotionalText: string | null;
};

function changedVersionFields(
  desired: VersionMetadata,
  actual: VersionMetadata,
): Exclude<PublishedField, "name" | "subtitle">[] {
  const fields = [
    "keywords",
    "description",
    "releaseNotes",
    "promotionalText",
  ] as const;
  const changed: Exclude<PublishedField, "name" | "subtitle">[] = [];
  for (const field of fields) {
    const equal =
      field === "keywords"
        ? desired.keywords.join(",") === actual.keywords.join(",")
        : desired[field] === actual[field];
    if (equal) continue;
    if (field !== "keywords" && desired[field] === null) {
      unsupportedClear(field);
    }
    changed.push(field);
  }
  return changed;
}

function unsupportedClear(field: string): never {
  throw new AsoConnectError(
    `ASO Connect publication cannot clear ${field}`,
    "configuration",
    false,
  );
}

function assertPublishedLocalization(
  desired: StoreListingLocalization,
  metadata: AsoConnectCurrentMetadataResult,
  plans: readonly PublicationPlan[],
): void {
  const current = metadata.current;
  const version = metadata.editable ?? current;
  for (const plan of plans) {
    if (plan.operation === "unchanged") continue;
    for (const field of plan.changedFields) {
      const actual =
        field === "name" || field === "subtitle"
          ? current?.[field]
          : version?.[field];
      const expected = desiredPublishedValue(desired, field);
      const equal =
        field === "keywords"
          ? Array.isArray(actual) &&
            actual.join(",") === desired.keywords.join(",")
          : actual === expected;
      if (!equal) {
        throw new AsoConnectError(
          `ASO Connect readback did not confirm ${desired.locale} ${field}`,
          "reconciliation_required",
          false,
        );
      }
    }
  }
}

function desiredPublishedValue(
  desired: StoreListingLocalization,
  field: PublishedField,
): string | string[] | null {
  if (field === "description") return desired.fullDescription;
  return desired[field];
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
