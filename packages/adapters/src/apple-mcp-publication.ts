import type { CallToolResult } from "@modelcontextprotocol/client";
import type { LanternLogger } from "@lantern/observability";
import { normalizeError } from "@lantern/observability";
import { z } from "zod";
import { AsoConnectError } from "./aso-connect.js";
import type { AsoConnectExactLocaleCreator } from "./aso-connect.js";
import { createAppleTokenProvider } from "./apple-app-store-connect.js";
import { withStdioMcpFactory } from "./mcp-factory.js";

const LocaleIdentitySchema = z
  .object({
    id: z.string().min(1),
    attributes: z.object({ locale: z.string().min(2).max(35) }).loose(),
  })
  .loose();
const ReceiptSchema = z
  .object({
    app: z.object({ id: z.string().min(1) }).loose(),
    appInfo: z.object({ id: z.string().min(1) }).loose(),
    version: z
      .object({
        id: z.string().min(1),
        attributes: z.object({ platform: z.literal("IOS") }).loose(),
      })
      .loose(),
    appInfoLocalizations: z.array(LocaleIdentitySchema).max(200),
    versionLocalizations: z.array(LocaleIdentitySchema).max(200),
  })
  .loose();

export type AppleMcpPublicationScope = {
  applicationId: string;
  bundleId: string;
  appId: string;
  appInfoId: string;
  versionId: string;
  allowedLocales: readonly string[];
  appInfoLocalizationIds: Readonly<Record<string, string>>;
  versionLocalizationIds: Readonly<Record<string, string>>;
};

type AppleMcpRawInvoker = {
  callTool(
    name: string,
    arguments_: Readonly<Record<string, unknown>>,
  ): Promise<CallToolResult>;
};

type MutationErrorCode =
  "invalid_json" | "invalid_result" | "provider_error" | "transport_failure";

class AppleMcpResponseError extends Error {
  constructor(
    readonly errorCode: MutationErrorCode,
    readonly providerStatus?: number,
  ) {
    super("Apple MCP mutation response was invalid");
  }
}

export function createAppleMcpPublicationScope(input: {
  applicationId: string;
  bundleId: string;
  appId: string;
  nativeReceipt: unknown;
  locales: readonly string[];
}): AppleMcpPublicationScope {
  const receipt = ReceiptSchema.safeParse(input.nativeReceipt);
  if (!receipt.success || receipt.data.app.id !== input.appId) {
    throw new AsoConnectError(
      "Apple publication baseline is invalid or out of scope",
      "contract",
      false,
    );
  }
  const locales = new Set(input.locales);
  if (
    !input.applicationId ||
    !input.bundleId ||
    locales.size !== input.locales.length ||
    locales.size === 0
  ) {
    throw new AsoConnectError(
      "Apple publication scope is invalid",
      "contract",
      false,
    );
  }
  const identities = (items: typeof receipt.data.appInfoLocalizations) => {
    const map = new Map<string, string>();
    for (const item of items) {
      if (
        map.has(item.id) ||
        [...map.values()].includes(item.attributes.locale)
      ) {
        throw new AsoConnectError(
          "Apple publication baseline has duplicate localization identities",
          "contract",
          false,
        );
      }
      map.set(item.id, item.attributes.locale);
    }
    return map;
  };
  return Object.freeze({
    applicationId: input.applicationId,
    bundleId: input.bundleId,
    appId: input.appId,
    appInfoId: receipt.data.appInfo.id,
    versionId: receipt.data.version.id,
    allowedLocales: Object.freeze([...locales]),
    appInfoLocalizationIds: Object.freeze(
      Object.fromEntries(identities(receipt.data.appInfoLocalizations)),
    ),
    versionLocalizationIds: Object.freeze(
      Object.fromEntries(identities(receipt.data.versionLocalizations)),
    ),
  });
}

const updateAppInfoSchema = z
  .object({
    localizationId: z.string().min(1),
    bundleId: z.string().min(1),
    source: z.literal("lantern"),
    name: z.string().max(10_000).nullable().optional(),
    subtitle: z.string().max(10_000).nullable().optional(),
  })
  .strict()
  .refine((value) => value.name !== undefined || value.subtitle !== undefined);
const updateVersionSchema = z
  .object({
    localizationId: z.string().min(1),
    bundleId: z.string().min(1),
    source: z.literal("lantern"),
    keywords: z.string().max(10_000).nullable().optional(),
    description: z.string().max(10_000).nullable().optional(),
    whatsNew: z.string().max(10_000).nullable().optional(),
    promotionalText: z.string().max(10_000).nullable().optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.keywords !== undefined ||
      value.description !== undefined ||
      value.whatsNew !== undefined ||
      value.promotionalText !== undefined,
  );
const UpdateResultSchema = z
  .object({
    data: z
      .object({
        id: z.string().min(1),
        type: z.string().min(1),
        attributes: z.object({ locale: z.string().min(2) }).loose(),
      })
      .loose(),
  })
  .loose();
const MAX_RESULT_BYTES = 512 * 1024;

export class AppleMcpPublicationWriter implements AsoConnectExactLocaleCreator {
  private readonly scope: AppleMcpPublicationScope;
  constructor(
    private readonly invoker: AppleMcpRawInvoker,
    scope: AppleMcpPublicationScope,
    private readonly logger?: LanternLogger,
  ) {
    this.scope = Object.freeze({
      ...scope,
      allowedLocales: Object.freeze([...scope.allowedLocales]),
      appInfoLocalizationIds: Object.freeze({
        ...scope.appInfoLocalizationIds,
      }),
      versionLocalizationIds: Object.freeze({
        ...scope.versionLocalizationIds,
      }),
    });
  }

  async callTool(
    name: string,
    args: Readonly<Record<string, unknown>>,
  ): Promise<{ id: string; locale: string }> {
    let tool: string;
    let rawArgs: Record<string, unknown>;
    let expectedId: string;
    let locale: string;
    let type: string;
    try {
      if (name === "asc_update_app_info_localization") {
        const value = updateAppInfoSchema.parse(args);
        this.assertBundle(value.bundleId);
        locale = this.assertExisting(
          this.scope.appInfoLocalizationIds,
          value.localizationId,
        );
        type = "appInfoLocalizations";
        expectedId = value.localizationId;
        rawArgs = {
          id: expectedId,
          data: {
            id: expectedId,
            type,
            attributes: pick(value, ["name", "subtitle"]),
          },
        };
        tool = "appInfoLocalizations_updateInstance";
      } else if (name === "asc_update_version_localization") {
        const value = updateVersionSchema.parse(args);
        this.assertBundle(value.bundleId);
        locale = this.assertExisting(
          this.scope.versionLocalizationIds,
          value.localizationId,
        );
        type = "appStoreVersionLocalizations";
        expectedId = value.localizationId;
        rawArgs = {
          id: expectedId,
          data: {
            id: expectedId,
            type,
            attributes: pick(value, [
              "keywords",
              "description",
              "whatsNew",
              "promotionalText",
            ]),
          },
        };
        tool = "appStoreVersionLocalizations_updateInstance";
      } else
        throw new AsoConnectError(
          "Apple publication tool is not allowed",
          "configuration",
          false,
        );
    } catch (error) {
      if (error instanceof AsoConnectError) throw error;
      throw new AsoConnectError(
        "Apple publication arguments are invalid",
        "contract",
        false,
        { cause: error },
      );
    }
    return await this.dispatch(tool, rawArgs, { expectedId, locale, type });
  }

  async createAppInfoLocalization(input: {
    appInfoId: string;
    locale: string;
    name: string;
    subtitle?: string;
  }): Promise<unknown> {
    this.assertCreate(
      input.appInfoId,
      this.scope.appInfoId,
      input.locale,
      "appInfoLocalizations",
    );
    if (
      !input.name ||
      Object.keys(input).some(
        (key) => !["appInfoId", "locale", "name", "subtitle"].includes(key),
      )
    )
      this.invalid();
    const attributes = {
      locale: input.locale,
      name: input.name,
      ...(input.subtitle === undefined ? {} : { subtitle: input.subtitle }),
    };
    return this.dispatch(
      "appInfoLocalizations_createInstance",
      {
        data: {
          type: "appInfoLocalizations",
          attributes,
          relationships: {
            appInfo: { data: { type: "appInfos", id: input.appInfoId } },
          },
        },
      },
      { locale: input.locale, type: "appInfoLocalizations" },
    );
  }

  async createVersionLocalization(input: {
    versionId: string;
    locale: string;
    keywords: string;
    description?: string;
    whatsNew?: string;
    promotionalText?: string;
  }): Promise<unknown> {
    this.assertCreate(
      input.versionId,
      this.scope.versionId,
      input.locale,
      "appStoreVersionLocalizations",
    );
    if (
      Object.keys(input).some(
        (key) =>
          ![
            "versionId",
            "locale",
            "keywords",
            "description",
            "whatsNew",
            "promotionalText",
          ].includes(key),
      )
    )
      this.invalid();
    const attributes = {
      locale: input.locale,
      keywords: input.keywords,
      ...(input.description === undefined
        ? {}
        : { description: input.description }),
      ...(input.whatsNew === undefined ? {} : { whatsNew: input.whatsNew }),
      ...(input.promotionalText === undefined
        ? {}
        : { promotionalText: input.promotionalText }),
    };
    return this.dispatch(
      "appStoreVersionLocalizations_createInstance",
      {
        data: {
          type: "appStoreVersionLocalizations",
          attributes,
          relationships: {
            appStoreVersion: {
              data: { type: "appStoreVersions", id: input.versionId },
            },
          },
        },
      },
      { locale: input.locale, type: "appStoreVersionLocalizations" },
    );
  }

  private assertBundle(bundleId: string): void {
    if (bundleId !== this.scope.bundleId) this.invalid();
  }
  private assertExisting(
    map: Readonly<Record<string, string>>,
    id: string,
  ): string {
    const locale = Object.hasOwn(map, id) ? map[id] : undefined;
    if (!locale || !this.scope.allowedLocales.includes(locale)) this.invalid();
    return locale;
  }
  private assertCreate(
    parentId: string,
    expectedParentId: string,
    locale: string,
    type: string,
  ): void {
    if (
      parentId !== expectedParentId ||
      !this.scope.allowedLocales.includes(locale)
    )
      this.invalid();
    const existing =
      type === "appInfoLocalizations"
        ? this.scope.appInfoLocalizationIds
        : this.scope.versionLocalizationIds;
    if (Object.values(existing).includes(locale)) this.invalid();
  }
  private invalid(): never {
    throw new AsoConnectError(
      "Apple publication request is outside the approved scope",
      "contract",
      false,
    );
  }

  private async dispatch(
    tool: string,
    args: Record<string, unknown>,
    expected: { expectedId?: string; locale: string; type: string },
  ): Promise<{ id: string; locale: string }> {
    let response: CallToolResult;
    try {
      response = await this.invoker.callTool(tool, args);
    } catch {
      throw this.reconciliationError(tool, "transport_failure");
    }

    let parsed: { id: string; locale: string };
    try {
      parsed = parseResult(response, expected);
    } catch (error) {
      const errorCode =
        error instanceof AppleMcpResponseError
          ? error.errorCode
          : "invalid_result";
      throw this.reconciliationError(
        tool,
        errorCode,
        error instanceof AppleMcpResponseError
          ? error.providerStatus
          : undefined,
      );
    }
    this.logger?.info(
      {
        eventType: "adapter.apple_mcp.publication_mutation_completed",
        applicationId: this.scope.applicationId,
        bundleId: this.scope.bundleId,
        tool,
        id: parsed.id,
        locale: parsed.locale,
      },
      "Apple metadata mutation completed",
    );
    return parsed;
  }

  private reconciliationError(
    tool: string,
    errorCode: MutationErrorCode,
    providerStatus?: number,
  ): AsoConnectError {
    const statusText =
      providerStatus === undefined ? "" : ` (HTTP ${String(providerStatus)})`;
    const error = new AsoConnectError(
      `Apple publication requires resulting-state reconciliation${statusText}`,
      "reconciliation_required",
      false,
    );
    this.logger?.warn(
      {
        eventType: "adapter.apple_mcp.publication_reconciliation_required",
        applicationId: this.scope.applicationId,
        bundleId: this.scope.bundleId,
        tool,
        errorCode,
        ...(providerStatus === undefined ? {} : { providerStatus }),
        err: normalizeError(error),
      },
      "Apple metadata mutation requires reconciliation",
    );
    return error;
  }
}

export async function withStdioAppleMcpPublication<T>(
  options: {
    command: string;
    args?: readonly string[];
    timeoutMs: number;
    secretJson: string;
    scope: AppleMcpPublicationScope;
    logger?: LanternLogger;
  },
  execute: (writer: AppleMcpPublicationWriter) => Promise<T>,
): Promise<T> {
  const bearerToken = await createAppleTokenProvider(
    options.secretJson,
  ).getToken();
  return withStdioMcpFactory(
    {
      command: options.command,
      ...(options.args ? { args: options.args } : {}),
      timeoutMs: options.timeoutMs,
      baseUrl: "https://api.appstoreconnect.apple.com",
      profile: "release_raw",
      bearerToken,
      ...(options.logger ? { logger: options.logger } : {}),
    },
    async (client) => {
      const writer = new AppleMcpPublicationWriter(
        {
          callTool: (name, arguments_) =>
            client.callTool({ name, arguments: arguments_ }),
        },
        options.scope,
        options.logger,
      );
      return execute(writer);
    },
  );
}

function pick<T extends Record<string, unknown>, K extends keyof T>(
  value: T,
  keys: readonly K[],
): Partial<Pick<T, K>> {
  return Object.fromEntries(
    keys
      .filter((key) => value[key] !== undefined)
      .map((key) => [key, value[key]]),
  ) as Partial<Pick<T, K>>;
}
function parseResult(
  raw: CallToolResult,
  expected: { expectedId?: string; locale: string; type: string },
): { id: string; locale: string } {
  if (raw.isError) {
    const value = raw.structuredContent;
    const status =
      value &&
      typeof value === "object" &&
      "status" in value &&
      typeof value.status === "number" &&
      Number.isInteger(value.status) &&
      value.status >= 100 &&
      value.status <= 599
        ? value.status
        : undefined;
    throw new AppleMcpResponseError("provider_error", status);
  }
  const serialized = JSON.stringify(raw);
  if (Buffer.byteLength(serialized, "utf8") > MAX_RESULT_BYTES)
    throw new AppleMcpResponseError("invalid_result");

  const textBlocks = raw.content.flatMap((block) => {
    if (block.type === "text") return [block.text];
    if (block.type === "resource" && "text" in block.resource)
      return [block.resource.text];
    return [];
  });
  if (textBlocks.length > 1) throw new AppleMcpResponseError("invalid_result");

  let value: unknown;
  if (textBlocks.length === 1) {
    try {
      value = JSON.parse(textBlocks[0] ?? "");
    } catch {
      throw new AppleMcpResponseError("invalid_json");
    }
  } else if (raw.structuredContent !== undefined) {
    if (typeof raw.structuredContent === "string") {
      try {
        value = JSON.parse(raw.structuredContent);
      } catch {
        throw new AppleMcpResponseError("invalid_json");
      }
    } else {
      value = raw.structuredContent;
    }
  } else {
    throw new AppleMcpResponseError("invalid_result");
  }

  const parsed = UpdateResultSchema.safeParse(value);
  if (!parsed.success) throw new AppleMcpResponseError("invalid_result");
  const { id, type, attributes } = parsed.data.data;
  if (
    type !== expected.type ||
    attributes.locale !== expected.locale ||
    (expected.expectedId !== undefined && id !== expected.expectedId)
  )
    throw new AppleMcpResponseError("invalid_result");
  return { id, locale: attributes.locale };
}
