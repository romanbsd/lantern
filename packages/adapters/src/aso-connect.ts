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
  StoreListingSnapshot,
} from "@lantern/contracts";
import {
  StoreListingPlanError,
  validateStoreListingProposalBase,
} from "@lantern/core";
import { appleStoreListingSourceRevision } from "./apple-store-listing.js";
import type { LanternLogger } from "@lantern/observability";
import { normalizeError } from "@lantern/observability";
import { z } from "zod";
import {
  createAppleTokenProvider,
  parseAppleApiCredentials,
} from "./apple-app-store-connect.js";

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

const NativeLocaleIdentitySchema = z
  .object({
    id: z.string().min(1),
    attributes: z.object({ locale: z.string().min(2).max(35) }).loose(),
  })
  .loose();
const NativePublicationBaselineSchema = z
  .object({
    app: z.object({ id: z.string().min(1) }).loose(),
    appInfo: z.object({ id: z.string().min(1) }).loose(),
    version: z
      .object({
        id: z.string().min(1),
        attributes: z.object({ platform: z.literal("IOS") }).loose(),
      })
      .loose(),
    appInfoLocalizations: NativeLocaleIdentitySchema.array().max(200),
    versionLocalizations: NativeLocaleIdentitySchema.array().max(200),
  })
  .loose();
type NativePublicationBaseline = z.infer<
  typeof NativePublicationBaselineSchema
>;

const MutationResponseSchema = z
  .object({ id: z.string().min(1), locale: z.string().min(2) })
  .loose();

const ExactAppInfoCreateArgumentsSchema = z
  .object({
    appInfoId: z.string().min(1),
    locale: z.string().min(2),
    name: z.string().min(1),
    subtitle: z.string().optional(),
  })
  .strict();

const ExactVersionCreateArgumentsSchema = z
  .object({
    versionId: z.string().min(1),
    locale: z.string().min(2),
    keywords: z.string(),
    description: z.string().optional(),
    whatsNew: z.string().optional(),
    promotionalText: z.string().optional(),
  })
  .strict();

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

export type AsoConnectExactLocaleCreator = {
  createAppInfoLocalization(input: {
    appInfoId: string;
    locale: string;
    name: string;
    subtitle?: string;
  }): Promise<unknown>;
  createVersionLocalization(input: {
    versionId: string;
    locale: string;
    keywords: string;
    description?: string;
    whatsNew?: string;
    promotionalText?: string;
  }): Promise<unknown>;
};

export class AsoConnectClient {
  constructor(
    private readonly invoker: AsoConnectInvoker,
    private readonly logger?: LanternLogger,
    private readonly now: () => Date = () => new Date(),
    private readonly exactLocaleCreator?: AsoConnectExactLocaleCreator,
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
    return this.readCurrentMetadata(bundleId, locale);
  }

  private async readCurrentMetadata(
    bundleId: string,
    locale: string,
    baseline?: NativePublicationBaseline,
    expectedLocales?: readonly string[],
  ): Promise<AsoConnectCurrentMetadataResult> {
    const startedAt = Date.now();
    const raw = parseProviderResult(
      CurrentMetadataResponseSchema,
      await this.callAllowed("asc_get_current_metadata", { bundleId, locale }),
    );
    if (baseline) {
      const writable = parseProviderResult(WritableMetadataResponseSchema, raw);
      assertPublicationIdentity(writable, baseline);
      if (
        expectedLocales &&
        (!sameLocaleSet(
          writable.localeStatus.existingAppInfoLocales,
          expectedLocales,
        ) ||
          !sameLocaleSet(
            writable.editableVersion
              ? writable.localeStatus.existingEditableLocales
              : writable.localeStatus.existingVersionLocales,
            expectedLocales,
          ))
      )
        throw new AsoConnectError(
          "ASO Connect readback locale membership differs from approval",
          "reconciliation_required",
          false,
        );
    }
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
    baseSnapshot: StoreListingSnapshot,
    nativeReceipt: unknown,
  ): Promise<AsoConnectPublicationResult> {
    const startedAt = Date.now();
    try {
      ({ proposal, baseSnapshot } = validateStoreListingProposalBase(
        proposal,
        baseSnapshot,
      ));
    } catch (error) {
      if (!(error instanceof StoreListingPlanError)) throw error;
      throw new AsoConnectError(
        "ASO Connect proposal base is invalid",
        "contract",
        false,
        { cause: error },
      );
    }
    assertSupportedPublicationProposal(proposal);
    const baseline = requireNativePublicationBaseline(
      nativeReceipt,
      baseSnapshot,
    );
    if (baseline.app.id !== proposal.externalAppId)
      throw new AsoConnectError(
        "ASO Connect native baseline belongs to another app",
        "contract",
        false,
      );
    if (
      proposal.targetContent.localizations.some(
        (item) => item.shortDescription !== null,
      )
    )
      throw new AsoConnectError(
        "Apple publication cannot write short descriptions",
        "configuration",
        false,
      );
    const validation = await this.validateProposal(proposal);
    if (!validation.valid) {
      throw new AsoConnectError(
        "ASO Connect rejected the listing proposal",
        "provider",
        false,
      );
    }

    const plans: PublicationPlan[] = [];
    const observed: StoreListingLocalization[] = [];
    for (const localization of proposal.targetContent.localizations) {
      const raw = await this.getWritableMetadata(bundleId, localization.locale);
      assertPublicationIdentity(raw, baseline);
      const appInfoLocales = raw.localeStatus.existingAppInfoLocales;
      const versionLocales = raw.editableVersion
        ? raw.localeStatus.existingEditableLocales
        : raw.localeStatus.existingVersionLocales;
      const targetLocales = proposal.targetContent.localizations.map(
        (item) => item.locale,
      );
      const baseMembership =
        sameLocaleSet(
          appInfoLocales,
          baseline.appInfoLocalizations.map((item) => item.attributes.locale),
        ) &&
        sameLocaleSet(
          versionLocales,
          baseline.versionLocalizations.map((item) => item.attributes.locale),
        );
      const targetMembership =
        sameLocaleSet(appInfoLocales, targetLocales) &&
        sameLocaleSet(versionLocales, targetLocales);
      if (!baseMembership && !targetMembership)
        throw new AsoConnectError(
          "ASO Connect locale membership drifted",
          "contract",
          false,
        );
      if (
        raw.localeStatus.appInfoLocaleExists ||
        raw.localeStatus.editableLocaleExists ||
        raw.localeStatus.versionLocaleExists
      ) {
        const current = normalizeCurrent(
          raw.current,
          raw.localeStatus.versionLocaleExists,
          raw.localeStatus.appInfoLocaleExists,
        );
        const version =
          raw.localeStatus.editableLocaleExists && raw.editable
            ? normalizeEditable(raw.editable)
            : current;
        observed.push({
          ...localization,
          name: current.name ?? "",
          subtitle: current.subtitle,
          keywords: version.keywords,
          fullDescription: version.description,
          promotionalText: version.promotionalText,
          releaseNotes: version.releaseNotes,
        });
      }
      plans.push(...publicationPlans(raw, localization, bundleId));
    }
    if (
      ![
        baseSnapshot.content.localizations,
        proposal.targetContent.localizations,
      ].some(
        (items) =>
          appleMetadataSignature(items) === appleMetadataSignature(observed),
      )
    )
      throw new AsoConnectError(
        "ASO Connect writable metadata drifted from the approved baseline",
        "contract",
        false,
      );
    if (
      plans.some(
        (plan) =>
          plan.operation === "created" &&
          baseSnapshot.content.localizations.some(
            (item) => item.locale === plan.locale,
          ),
      )
    )
      throw new AsoConnectError(
        "ASO Connect cannot create an unapproved localization resource",
        "contract",
        false,
      );
    if (
      plans.some((plan) => plan.operation === "created") &&
      !this.exactLocaleCreator
    ) {
      throw new AsoConnectError(
        "ASO Connect exact locale creator is not configured",
        "configuration",
        false,
      );
    }

    let mutationDispatched = false;
    try {
      for (const plan of plans) {
        if (!hasMutation(plan)) continue;
        mutationDispatched = true;
        parseProviderResult(
          MutationResponseSchema,
          await this.executePublicationPlan(plan),
        );
      }

      const resultingMetadata: AsoConnectCurrentMetadataResult[] = [];
      for (const localization of proposal.targetContent.localizations) {
        const metadata = await this.readCurrentMetadata(
          bundleId,
          localization.locale,
          baseline,
          proposal.targetContent.localizations.map((item) => item.locale),
        );
        assertPublishedLocalization(localization, metadata);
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

  private async executePublicationPlan(
    plan: MutationPublicationPlan,
  ): Promise<unknown> {
    const creator = this.exactLocaleCreator;
    if (plan.tool === "exact_create_app_info_localization") {
      if (!creator) return missingExactLocaleCreator();
      const input = ExactAppInfoCreateArgumentsSchema.parse(plan.arguments);
      return creator.createAppInfoLocalization({
        appInfoId: input.appInfoId,
        locale: input.locale,
        name: input.name,
        ...(input.subtitle === undefined ? {} : { subtitle: input.subtitle }),
      });
    }
    if (plan.tool === "exact_create_version_localization") {
      if (!creator) return missingExactLocaleCreator();
      const input = ExactVersionCreateArgumentsSchema.parse(plan.arguments);
      return creator.createVersionLocalization({
        versionId: input.versionId,
        locale: input.locale,
        keywords: input.keywords,
        ...(input.description === undefined
          ? {}
          : { description: input.description }),
        ...(input.whatsNew === undefined ? {} : { whatsNew: input.whatsNew }),
        ...(input.promotionalText === undefined
          ? {}
          : { promotionalText: input.promotionalText }),
      });
    }
    return this.callAllowed(plan.tool, plan.arguments);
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
  publicationWriter?: AsoConnectExactLocaleCreator &
    Pick<AsoConnectInvoker, "callTool">;
};

const AppleCreateLocalizationResponseSchema = z
  .object({
    data: z
      .object({
        id: z.string().min(1),
        attributes: z.object({ locale: z.string().min(2) }).loose(),
      })
      .loose(),
  })
  .loose();

export function createExactAppleLocaleCreator(
  secretJson: string,
  timeoutMs: number,
  fetchImplementation: typeof fetch = fetch,
): AsoConnectExactLocaleCreator {
  const tokenProvider = createAppleTokenProvider(secretJson);

  const create = async (
    path: "/v1/appInfoLocalizations" | "/v1/appStoreVersionLocalizations",
    body: Readonly<Record<string, unknown>>,
  ): Promise<unknown> => {
    let response: Response;
    try {
      response = await fetchImplementation(
        `https://api.appstoreconnect.apple.com${path}`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${await tokenProvider.getToken()}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
        },
      );
    } catch (error) {
      throw normalizeAsoConnectError(error);
    }
    if (!response.ok) {
      throw new AsoConnectError(
        `App Store Connect locale creation failed with HTTP ${String(response.status)}`,
        response.status === 429 || response.status >= 500
          ? "unavailable"
          : "provider",
        response.status === 429 || response.status >= 500,
      );
    }
    const serialized = await readBoundedAppleResponse(response);
    let raw: unknown;
    try {
      raw = JSON.parse(serialized) as unknown;
    } catch (error) {
      throw new AsoConnectError(
        "App Store Connect locale creation returned invalid JSON",
        "contract",
        false,
        { cause: error },
      );
    }
    const parsed = AppleCreateLocalizationResponseSchema.safeParse(raw);
    if (!parsed.success) {
      throw new AsoConnectError(
        "App Store Connect locale creation returned an invalid result",
        "contract",
        false,
        { cause: parsed.error },
      );
    }
    return {
      id: parsed.data.data.id,
      locale: parsed.data.data.attributes.locale,
    };
  };

  return {
    createAppInfoLocalization: async ({ appInfoId, locale, name, subtitle }) =>
      create("/v1/appInfoLocalizations", {
        data: {
          type: "appInfoLocalizations",
          attributes: {
            locale,
            name,
            ...(subtitle === undefined ? {} : { subtitle }),
          },
          relationships: {
            appInfo: { data: { type: "appInfos", id: appInfoId } },
          },
        },
      }),
    createVersionLocalization: async ({
      versionId,
      locale,
      keywords,
      description,
      whatsNew,
      promotionalText,
    }) =>
      create("/v1/appStoreVersionLocalizations", {
        data: {
          type: "appStoreVersionLocalizations",
          attributes: {
            locale,
            keywords,
            ...(description === undefined ? {} : { description }),
            ...(whatsNew === undefined ? {} : { whatsNew }),
            ...(promotionalText === undefined ? {} : { promotionalText }),
          },
          relationships: {
            appStoreVersion: {
              data: { type: "appStoreVersions", id: versionId },
            },
          },
        },
      }),
  };
}

async function readBoundedAppleResponse(response: Response): Promise<string> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (
    Number.isFinite(declaredLength) &&
    declaredLength > MAX_ASO_CONNECT_RESULT_BYTES
  ) {
    throw new AsoConnectError(
      "App Store Connect locale creation response exceeds byte limit",
      "contract",
      false,
    );
  }
  if (!response.body) return "";

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let next = await reader.read();
  while (!next.done) {
    totalBytes += next.value.byteLength;
    if (totalBytes > MAX_ASO_CONNECT_RESULT_BYTES) {
      await reader.cancel();
      throw new AsoConnectError(
        "App Store Connect locale creation response exceeds byte limit",
        "contract",
        false,
      );
    }
    chunks.push(next.value);
    next = await reader.read();
  }
  return Buffer.concat(chunks, totalBytes).toString("utf8");
}

function missingExactLocaleCreator(): never {
  throw new AsoConnectError(
    "ASO Connect exact locale creator is not configured",
    "configuration",
    false,
  );
}

export function createAsoConnectPublicationInvoker(
  reader: AsoConnectInvoker,
  writer: Pick<AsoConnectInvoker, "callTool">,
): AsoConnectInvoker {
  return {
    listTools: () => reader.listTools(),
    callTool: (name, args) =>
      name === "asc_update_version_localization" ||
      name === "asc_update_app_info_localization"
        ? writer.callTool(name, args)
        : reader.callTool(name, args),
  };
}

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
      callTool: async (name, arguments_) => {
        return extractAsoConnectToolResult(
          (await connectedClient.callTool(
            { name, arguments: arguments_ },
            undefined,
            { timeout: options.timeoutMs, maxTotalTimeout: options.timeoutMs },
          )) as CallToolResult,
        );
      },
    };
    const adapter = new AsoConnectClient(
      options.publicationWriter
        ? createAsoConnectPublicationInvoker(invoker, options.publicationWriter)
        : invoker,
      options.logger,
      () => new Date(),
      options.publicationWriter ??
        (options.secretJson
          ? createExactAppleLocaleCreator(options.secretJson, options.timeoutMs)
          : undefined),
    );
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
  operation: "created" | "updated" | "unchanged";
  changedFields: PublishedField[];
  tool:
    | "asc_update_version_localization"
    | "asc_update_app_info_localization"
    | "exact_create_app_info_localization"
    | "exact_create_version_localization"
    | null;
  arguments: Readonly<Record<string, unknown>>;
};

type MutationPublicationPlan = PublicationPlan & {
  tool: Exclude<PublicationPlan["tool"], null>;
};

function hasMutation(plan: PublicationPlan): plan is MutationPublicationPlan {
  return plan.tool !== null;
}

const supportedPublicationFields = new Set([
  "name",
  "subtitle",
  "keywords",
  "fullDescription",
  "releaseNotes",
  "promotionalText",
]);

function requireNativePublicationBaseline(
  receipt: unknown,
  base: StoreListingSnapshot,
): NativePublicationBaseline {
  const parsed = NativePublicationBaselineSchema.safeParse(receipt);
  if (!parsed.success)
    throw new AsoConnectError(
      "ASO Connect native publication receipt is invalid",
      "contract",
      false,
    );
  const sourceRevision = appleStoreListingSourceRevision(receipt);
  if (sourceRevision !== base.sourceRevision)
    throw new AsoConnectError(
      "ASO Connect requires the unchanged approved native IOS snapshot; collect again before approval",
      "contract",
      false,
    );
  for (const items of [
    parsed.data.appInfoLocalizations,
    parsed.data.versionLocalizations,
  ]) {
    if (
      new Set(items.map((item) => item.id)).size !== items.length ||
      new Set(items.map((item) => item.attributes.locale)).size !== items.length
    )
      throw new AsoConnectError(
        "ASO Connect native locale identities are duplicated",
        "contract",
        false,
      );
  }
  if (
    !sameLocaleSet(
      [
        ...new Set(
          [
            ...parsed.data.appInfoLocalizations,
            ...parsed.data.versionLocalizations,
          ].map((item) => item.attributes.locale),
        ),
      ],
      base.content.localizations.map((item) => item.locale),
    )
  )
    throw new AsoConnectError(
      "ASO Connect native locale membership does not match the base",
      "contract",
      false,
    );
  return parsed.data;
}

function sameLocaleSet(
  actual: readonly string[],
  expected: readonly string[],
): boolean {
  return (
    actual.length === expected.length &&
    new Set(actual).size === actual.length &&
    actual.every((locale) => expected.includes(locale))
  );
}

function assertPublicationIdentity(
  raw: WritableMetadataResponse,
  baseline: NativePublicationBaseline,
): void {
  const appInfo = baseline.appInfoLocalizations.find(
    (item) => item.attributes.locale === raw.requestedLocale,
  );
  const version = baseline.versionLocalizations.find(
    (item) => item.attributes.locale === raw.requestedLocale,
  );
  const activeVersion = raw.editableVersion ?? raw.liveVersion;
  const activeLocale = raw.editableVersion
    ? raw.localizationIds.editableVersion
    : raw.localizationIds.liveVersion;
  if (
    raw.app.id !== baseline.app.id ||
    raw.localizationIds.appInfoId !== baseline.appInfo.id ||
    activeVersion?.id !== baseline.version.id ||
    (appInfo && raw.localizationIds.appInfo !== appInfo.id) ||
    (version && activeLocale !== version.id)
  )
    throw new AsoConnectError(
      "ASO Connect writable resource identity differs from the approved native baseline",
      "contract",
      false,
    );
}

function appleMetadataSignature(
  items: readonly StoreListingLocalization[],
): string {
  return JSON.stringify(
    [...items]
      .sort((a, b) => a.locale.localeCompare(b.locale))
      .map((item) => ({
        locale: item.locale,
        name: item.name,
        subtitle: item.subtitle,
        keywords: item.keywords,
        fullDescription: item.fullDescription,
        promotionalText: item.promotionalText,
        releaseNotes: item.releaseNotes,
      })),
  );
}

function assertSupportedPublicationProposal(
  proposal: StoreListingProposal,
): void {
  if (
    proposal.targetContent.localizations.some((item) =>
      item.keywords.some((keyword) => keyword.includes(",")),
    )
  )
    throw new AsoConnectError(
      "Apple keywords cannot contain commas within an item",
      "configuration",
      false,
    );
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
    const localeCreation = parts.length === 2 && entry.type === "CREATE";
    const supportedField =
      parts.length === 3 && supportedPublicationFields.has(parts[2] ?? "");
    const keywordItem =
      parts.length === 4 &&
      parts[2] === "keywords" &&
      /^\d+$/.test(parts[3] ?? "");
    if (
      parts[0] !== "localizations" ||
      !(localeCreation || supportedField || keywordItem)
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
  if (!raw.localeStatus.appInfoLocaleExists && !raw.localizationIds.appInfoId) {
    throw new AsoConnectError(
      `ASO Connect cannot create app-info locale ${target.locale} without an app-info parent`,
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
  if (!raw.localeStatus.editableLocaleExists && !raw.editableVersion) {
    throw new AsoConnectError(
      `ASO Connect cannot create ${target.locale} without an editable version localization parent`,
      "configuration",
      false,
    );
  }

  if (
    raw.localeStatus.appInfoLocaleExists &&
    appInfoFields.length > 0 &&
    !raw.localizationIds.appInfo
  ) {
    throw new AsoConnectError(
      `ASO Connect cannot update app-info locale ${target.locale} without its localization ID`,
      "contract",
      false,
    );
  }
  if (
    raw.localeStatus.editableLocaleExists &&
    versionFields.length > 0 &&
    !raw.localizationIds.editableVersion
  ) {
    throw new AsoConnectError(
      `ASO Connect cannot update ${target.locale} without its editable localization ID`,
      "contract",
      false,
    );
  }

  const createAppInfo = !raw.localeStatus.appInfoLocaleExists;
  const createVersion = !raw.localeStatus.editableLocaleExists;

  const appInfoArguments: Record<string, unknown> = createAppInfo
    ? {
        appInfoId: raw.localizationIds.appInfoId,
        locale: target.locale,
        name: target.name,
        ...(target.subtitle === null ? {} : { subtitle: target.subtitle }),
      }
    : {
        localizationId: raw.localizationIds.appInfo,
        bundleId,
        source: "lantern",
      };
  if (!createAppInfo) {
    for (const field of appInfoFields) {
      appInfoArguments[field] = target[field];
    }
  }

  const creationVersionFields = explicitVersionFields(target);
  const versionArguments: Record<string, unknown> = createVersion
    ? {
        versionId: raw.editableVersion?.id,
        locale: target.locale,
        keywords: target.keywords.join(","),
        ...(target.fullDescription === null
          ? {}
          : { description: target.fullDescription }),
        ...(target.releaseNotes === null
          ? {}
          : { whatsNew: target.releaseNotes }),
        ...(target.promotionalText === null
          ? {}
          : { promotionalText: target.promotionalText }),
      }
    : {
        localizationId: raw.localizationIds.editableVersion,
        bundleId,
        source: "lantern",
      };
  if (!createVersion) {
    for (const field of versionFields) {
      const providerField = field === "releaseNotes" ? "whatsNew" : field;
      versionArguments[providerField] =
        field === "keywords"
          ? desiredVersion.keywords.join(",")
          : desiredVersion[field];
    }
  }

  return [
    {
      locale: target.locale,
      target: "app_info",
      operation: createAppInfo
        ? "created"
        : appInfoFields.length > 0
          ? "updated"
          : "unchanged",
      changedFields: createAppInfo
        ? explicitAppInfoFields(target)
        : appInfoFields,
      tool: createAppInfo
        ? "exact_create_app_info_localization"
        : appInfoFields.length > 0
          ? "asc_update_app_info_localization"
          : null,
      arguments: appInfoArguments,
    },
    {
      locale: target.locale,
      target: "version",
      operation: createVersion
        ? "created"
        : versionFields.length > 0
          ? "updated"
          : "unchanged",
      changedFields: createVersion ? creationVersionFields : versionFields,
      tool: createVersion
        ? "exact_create_version_localization"
        : versionFields.length > 0
          ? "asc_update_version_localization"
          : null,
      arguments: versionArguments,
    },
  ];
}

function explicitAppInfoFields(
  desired: StoreListingLocalization,
): ("name" | "subtitle")[] {
  return desired.subtitle === null ? ["name"] : ["name", "subtitle"];
}

function explicitVersionFields(
  desired: StoreListingLocalization,
): Exclude<PublishedField, "name" | "subtitle">[] {
  const fields: Exclude<PublishedField, "name" | "subtitle">[] = ["keywords"];
  if (desired.fullDescription !== null) fields.push("description");
  if (desired.releaseNotes !== null) fields.push("releaseNotes");
  if (desired.promotionalText !== null) fields.push("promotionalText");
  return fields;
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
        ? JSON.stringify(desired.keywords) === JSON.stringify(actual.keywords)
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
): void {
  const current = metadata.current;
  const version = metadata.editable ?? current;
  const fields: PublishedField[] = [
    "name",
    "subtitle",
    "keywords",
    "description",
    "releaseNotes",
    "promotionalText",
  ];
  for (const field of fields) {
    const actual =
      field === "name" || field === "subtitle"
        ? current?.[field]
        : version?.[field];
    const expected = desiredPublishedValue(desired, field);
    const equal =
      field === "keywords"
        ? Array.isArray(actual) &&
          JSON.stringify(actual) === JSON.stringify(desired.keywords)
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
