import { createHash } from "node:crypto";
import {
  MAX_STORE_LISTING_SCREENSHOTS,
  StoreListingContentSchema,
  type AppleStoreListingPlatformSchema,
  type StoreListingContent,
} from "@lantern/contracts";
import type { LanternLogger } from "@lantern/observability";
import { normalizeError } from "@lantern/observability";
import { z } from "zod";
import type { AppleTokenProvider } from "./apple-app-store-connect.js";
import {
  MAX_APPLE_SCREENSHOT_READS,
  normalizeAppleScreenshotPlacements,
  type AppleStoreScreenshotSource,
} from "./apple-store-screenshots.js";
import { StoreScreenshotError } from "./store-screenshot-image.js";

const API_ORIGIN = "https://api.appstoreconnect.apple.com";
const MAX_PAGE_BYTES = 512 * 1_024;
const MAX_PAGES = 10;
const MAX_RESOURCES = 500;
export const appleStoreListingAdapterRevision = "apple-store-listings-v1";

export type AppleStoreListingSourceRevisionMode = "metadata" | "screenshots";

export function appleStoreListingSourceRevision(receipt: unknown): string {
  const mode =
    typeof receipt === "object" &&
    receipt !== null &&
    Object.hasOwn(receipt, "screenshotPages")
      ? "screenshots"
      : "metadata";
  const marker = mode === "screenshots" ? "asc-screenshots" : "asc";
  return `${appleStoreListingAdapterRevision}:${marker}:${createHash("sha256").update(JSON.stringify(receipt)).digest("hex")}`;
}

export function appleStoreListingSourceRevisionMode(
  sourceRevision: unknown,
): AppleStoreListingSourceRevisionMode | null {
  if (typeof sourceRevision !== "string") return null;
  for (const [mode, marker] of [
    ["metadata", "asc"],
    ["screenshots", "asc-screenshots"],
  ] as const) {
    const prefix = `${appleStoreListingAdapterRevision}:${marker}:`;
    const digest = sourceRevision.startsWith(prefix)
      ? sourceRevision.slice(prefix.length)
      : null;
    if (digest && /^[a-f0-9]{64}$/.test(digest)) return mode;
  }
  return null;
}

type ApplePlatform = z.infer<typeof AppleStoreListingPlatformSchema>;

export type AppleStoreListing = {
  content: StoreListingContent;
  sourceRevision: string;
  providerResultSha256Input: unknown;
  screenshotSources?: readonly AppleStoreScreenshotSource[];
};

export class AppleStoreListingError extends Error {
  override readonly name = "AppleStoreListingError";

  constructor(
    message: string,
    readonly kind:
      | "authentication"
      | "authorization_scope"
      | "rate_limit"
      | "configuration"
      | "account_mismatch"
      | "contract"
      | "outage",
    readonly retryable: boolean,
    readonly statusCode?: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

const ResourceSchema = z
  .object({
    id: z.string().min(1).max(500),
    type: z.string().min(1).max(100),
    attributes: z.record(z.string(), z.unknown()).default({}),
  })
  .loose();
const PageSchema = z
  .object({
    data: ResourceSchema.array(),
    links: z.object({ next: z.url().nullable().optional() }).loose().optional(),
  })
  .loose();
const SingleSchema = z.object({ data: ResourceSchema }).loose();
const AppAttributesSchema = z
  .object({ primaryLocale: z.string().min(2).max(35) })
  .loose();
const AppInfoAttributesSchema = z
  .object({ appStoreState: z.string().min(1).max(100).optional() })
  .loose();
const AppInfoLocalizationSchema = z
  .object({
    locale: z.string().min(2).max(35),
    name: z.string().min(1).max(200),
    subtitle: z.string().max(200).nullish(),
  })
  .loose();
const VersionAttributesSchema = z
  .object({
    platform: z.string().min(1).max(50),
    versionString: z.string().min(1).max(100),
    appStoreState: z.string().min(1).max(100).optional(),
  })
  .loose();
const VersionLocalizationSchema = z
  .object({
    locale: z.string().min(2).max(35),
    description: z.string().max(10_000).nullish(),
    keywords: z.string().max(10_000).nullish(),
    promotionalText: z.string().max(500).nullish(),
    whatsNew: z.string().max(4_000).nullish(),
  })
  .loose();

const statePriority = new Map(
  [
    "PREPARE_FOR_SUBMISSION",
    "METADATA_REJECTED",
    "REJECTED",
    "DEVELOPER_REJECTED",
    "WAITING_FOR_REVIEW",
    "IN_REVIEW",
    "PENDING_DEVELOPER_RELEASE",
    "PENDING_APPLE_RELEASE",
    "READY_FOR_SALE",
  ].map((state, index) => [state, index]),
);

export class AppleStoreListingCollector {
  constructor(
    private readonly tokenProvider: AppleTokenProvider,
    private readonly timeoutMs: number,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly logger?: LanternLogger,
  ) {}

  async verifyAccount(appId: string): Promise<void> {
    try {
      const app = await this.getApp(appId);
      AppAttributesSchema.parse(app.attributes);
    } catch (error) {
      throw normalizeErrorType(error);
    }
  }

  async collect(
    appId: string,
    platform: ApplePlatform,
    options: { includeScreenshots?: boolean } = {},
  ): Promise<AppleStoreListing> {
    const startedAt = Date.now();
    try {
      const app = await this.getApp(appId);
      const appAttributes = AppAttributesSchema.parse(app.attributes);
      const appInfos = await this.getAll(
        `/v1/apps/${encodeURIComponent(appId)}/appInfos`,
        new URLSearchParams({
          limit: "200",
          "fields[appInfos]": "appStoreState",
        }),
      );
      const appInfo = selectResource(
        appInfos,
        AppInfoAttributesSchema,
        "app info",
      );
      const appInfoLocalizations = await this.getAll(
        `/v1/appInfos/${encodeURIComponent(appInfo.id)}/appInfoLocalizations`,
        new URLSearchParams({
          limit: "200",
          "fields[appInfoLocalizations]": "locale,name,subtitle",
        }),
      );
      const versions = await this.getAll(
        `/v1/apps/${encodeURIComponent(appId)}/appStoreVersions`,
        new URLSearchParams({
          limit: "200",
          "filter[platform]": platform,
          "fields[appStoreVersions]": "platform,versionString,appStoreState",
        }),
      );
      const version = selectVersion(versions, platform);
      const versionLocalizations = await this.getAll(
        `/v1/appStoreVersions/${encodeURIComponent(version.resource.id)}/appStoreVersionLocalizations`,
        new URLSearchParams({
          limit: "200",
          "fields[appStoreVersionLocalizations]": `locale,description,keywords,promotionalText,whatsNew${options.includeScreenshots ? ",appStoreVersion" : ""}`,
        }),
      );

      const screenshotPages: {
        id: string;
        locale: string;
        pages: unknown[];
      }[] = [];
      if (options.includeScreenshots) {
        const budget = { reads: 0, resources: 0 };
        const ids = new Set<string>(),
          locales = new Set<string>();
        for (const resource of versionLocalizations) {
          const localization = z
            .object({
              id: z.string().min(1),
              type: z.literal("appStoreVersionLocalizations"),
              attributes: VersionLocalizationSchema,
              relationships: z.object({
                appStoreVersion: z.object({
                  data: z.object({
                    type: z.literal("appStoreVersions"),
                    id: z.literal(version.resource.id),
                  }),
                }),
              }),
            })
            .parse(resource);
          if (
            ids.has(localization.id) ||
            locales.has(localization.attributes.locale)
          )
            throw new AppleStoreListingError(
              "Apple version localization is duplicated",
              "contract",
              false,
            );
          ids.add(localization.id);
          locales.add(localization.attributes.locale);
          const pages = await this.getPages(
            `/v1/appStoreVersionLocalizations/${encodeURIComponent(localization.id)}/placements`,
            new URLSearchParams({
              limit: "200",
              "filter[placementType]": "APP_SCREENSHOT",
              sort: "placementGroupPosition",
              include: "image",
              "fields[appAssetLibraryPlacements]":
                "mediaType,placementType,placementGroup,state,image,appStoreVersionLocalization",
              "fields[appAssetLibraryImages]":
                "category,state,imageAsset,lastModifiedDate",
            }),
            budget,
          );
          screenshotPages.push({
            id: localization.id,
            locale: localization.attributes.locale,
            pages,
          });
        }
      }
      const screenshotSources = options.includeScreenshots
        ? normalizeAppleScreenshotPlacements(screenshotPages)
        : undefined;
      const listingReceipt = {
        app,
        appInfo,
        appInfoLocalizations,
        version: version.resource,
        versionLocalizations,
      };
      const providerResultSha256Input = {
        ...listingReceipt,
        ...(options.includeScreenshots ? { screenshotPages } : {}),
      };
      const content = normalizeListing(
        appAttributes.primaryLocale,
        appInfoLocalizations,
        versionLocalizations,
      );
      const sourceRevision = appleStoreListingSourceRevision(
        providerResultSha256Input,
      );
      this.logger?.info(
        {
          eventType: "adapter.apple_store_listing.completed",
          appId,
          platform,
          durationMs: Date.now() - startedAt,
          localizationCount: content.localizations.length,
        },
        "App Store Connect listing collection completed",
      );
      return {
        content,
        sourceRevision,
        providerResultSha256Input,
        ...(screenshotSources ? { screenshotSources } : {}),
      };
    } catch (error) {
      const normalized = normalizeErrorType(error);
      this.logger?.error(
        {
          err: normalizeError(normalized),
          eventType: "adapter.apple_store_listing.failed",
          appId,
          platform,
        },
        normalized.message,
      );
      throw normalized;
    }
  }

  private async getApp(appId: string) {
    const page = SingleSchema.parse(
      await this.request(
        `/v1/apps/${encodeURIComponent(appId)}`,
        new URLSearchParams({ "fields[apps]": "primaryLocale" }),
      ),
    );
    if (page.data.id !== appId || page.data.type !== "apps")
      throw new AppleStoreListingError(
        "App Store Connect returned a different application",
        "account_mismatch",
        false,
      );
    return page.data;
  }

  private async getAll(path: string, query: URLSearchParams) {
    return (await this.getPages(path, query)).flatMap((page) => page.data);
  }

  private async getPages(
    path: string,
    query: URLSearchParams,
    budget?: { reads: number; resources: number },
  ) {
    const resources: z.infer<typeof ResourceSchema>[] = [];
    const results: z.infer<typeof PageSchema>[] = [];
    const seen = new Set<string>();
    let next: string | null = `${API_ORIGIN}${path}?${query.toString()}`;
    let pages = 0;
    while (next) {
      if (++pages > MAX_PAGES)
        throw new AppleStoreListingError(
          "App Store Connect pagination exceeds the configured page limit",
          "contract",
          false,
        );
      const url = new URL(next);
      if (
        url.origin !== API_ORIGIN ||
        url.pathname !== path ||
        url.username ||
        url.password ||
        url.hash ||
        seen.has(url.href)
      )
        throw new AppleStoreListingError(
          "App Store Connect returned an unsafe pagination URL",
          "contract",
          false,
        );
      seen.add(url.href);
      if (budget && budget.reads >= MAX_APPLE_SCREENSHOT_READS)
        throw new AppleStoreListingError(
          "Apple screenshots exceed their request limit",
          "contract",
          false,
        );
      if (budget) budget.reads++;
      const page = PageSchema.parse(await this.requestUrl(url));
      results.push(page);
      resources.push(...page.data);
      if (budget) {
        budget.resources += page.data.length;
        if (budget.resources > MAX_STORE_LISTING_SCREENSHOTS)
          throw new AppleStoreListingError(
            "Apple screenshots exceed their placement limit",
            "contract",
            false,
          );
      }
      if (resources.length > MAX_RESOURCES)
        throw new AppleStoreListingError(
          "App Store Connect listing exceeds the configured resource limit",
          "contract",
          false,
        );
      next = page.links?.next ?? null;
    }
    return results;
  }

  private request(path: string, query: URLSearchParams): Promise<unknown> {
    return this.requestUrl(new URL(`${API_ORIGIN}${path}?${query.toString()}`));
  }

  private async requestUrl(url: URL): Promise<unknown> {
    const token = await this.tokenProvider.getToken();
    let response: Response;
    try {
      response = await this.fetchImplementation(url, {
        method: "GET",
        redirect: "manual",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${token}`,
        },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new AppleStoreListingError(
        "App Store Connect request failed",
        "outage",
        true,
        undefined,
        { cause: error },
      );
    }
    if (response.status >= 300 && response.status < 400)
      throw new AppleStoreListingError(
        "App Store Connect redirect was refused",
        "contract",
        false,
        response.status,
      );
    if (!response.ok) throw statusError(response);
    const body = await readBoundedText(response, MAX_PAGE_BYTES);
    try {
      return JSON.parse(body) as unknown;
    } catch (error) {
      throw new AppleStoreListingError(
        "App Store Connect returned invalid JSON",
        "contract",
        false,
        undefined,
        { cause: error },
      );
    }
  }
}

async function readBoundedText(
  response: Response,
  limit: number,
): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit)
    throw new AppleStoreListingError(
      "App Store Connect response exceeds the configured byte limit",
      "contract",
      false,
    );
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new AppleStoreListingError(
        "App Store Connect response exceeds the configured byte limit",
        "contract",
        false,
      );
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function selectResource(
  resources: readonly z.infer<typeof ResourceSchema>[],
  schema: typeof AppInfoAttributesSchema,
  subject: string,
) {
  const selected = [...resources].sort((left, right) => {
    const leftState = schema.parse(left.attributes).appStoreState;
    const rightState = schema.parse(right.attributes).appStoreState;
    return (
      priority(leftState) - priority(rightState) ||
      left.id.localeCompare(right.id)
    );
  })[0];
  if (!selected)
    throw new AppleStoreListingError(
      `App Store Connect returned no ${subject}`,
      "account_mismatch",
      false,
    );
  return selected;
}

function selectVersion(
  resources: readonly z.infer<typeof ResourceSchema>[],
  platform: ApplePlatform,
) {
  const candidates = resources
    .map((resource) => ({
      resource,
      attributes: VersionAttributesSchema.parse(resource.attributes),
    }))
    .filter((candidate) => candidate.attributes.platform === platform)
    .sort(
      (left, right) =>
        priority(left.attributes.appStoreState) -
          priority(right.attributes.appStoreState) ||
        compareVersions(
          right.attributes.versionString,
          left.attributes.versionString,
        ) ||
        left.resource.id.localeCompare(right.resource.id),
    );
  const selected = candidates[0];
  if (!selected)
    throw new AppleStoreListingError(
      `App Store Connect returned no ${platform} store version`,
      "account_mismatch",
      false,
    );
  return selected;
}

function normalizeListing(
  defaultLocale: string,
  appInfoResources: readonly z.infer<typeof ResourceSchema>[],
  versionResources: readonly z.infer<typeof ResourceSchema>[],
): StoreListingContent {
  const appInfoByLocale = new Map(
    appInfoResources.map((resource) => {
      const attributes = AppInfoLocalizationSchema.parse(resource.attributes);
      return [attributes.locale, attributes] as const;
    }),
  );
  const versionByLocale = new Map(
    versionResources.map((resource) => {
      const attributes = VersionLocalizationSchema.parse(resource.attributes);
      return [attributes.locale, attributes] as const;
    }),
  );
  const locales = [
    ...new Set([...appInfoByLocale.keys(), ...versionByLocale.keys()]),
  ].sort();
  const localizations = locales.map((locale) => {
    const appInfo = appInfoByLocale.get(locale);
    if (!appInfo)
      throw new AppleStoreListingError(
        `App Store Connect version locale ${locale} has no app-info localization`,
        "contract",
        false,
      );
    const version = versionByLocale.get(locale);
    return {
      locale,
      name: appInfo.name,
      subtitle: appInfo.subtitle ?? null,
      shortDescription: null,
      fullDescription: version?.description ?? null,
      promotionalText: version?.promotionalText ?? null,
      keywords: (version?.keywords ?? "")
        .split(",")
        .map((keyword) => keyword.trim())
        .filter(Boolean),
      releaseNotes: version?.whatsNew ?? null,
    };
  });
  return StoreListingContentSchema.parse({
    defaultLocale,
    localizations,
    screenshots: [],
    rating: null,
    reviews: [],
  });
}

function priority(state: string | undefined): number {
  return statePriority.get(state ?? "") ?? 100;
}

function compareVersions(left: string, right: string): number {
  return left.localeCompare(right, undefined, {
    numeric: true,
    sensitivity: "base",
  });
}

function statusError(response: Response): AppleStoreListingError {
  const status = response.status;
  if (status === 401)
    return new AppleStoreListingError(
      "App Store Connect authentication failed",
      "authentication",
      false,
      status,
    );
  if (status === 403)
    return new AppleStoreListingError(
      "App Store Connect access is under-scoped or denied",
      "authorization_scope",
      false,
      status,
    );
  if (status === 404)
    return new AppleStoreListingError(
      "App Store Connect resource was not found",
      "account_mismatch",
      false,
      status,
    );
  if (status === 429)
    return new AppleStoreListingError(
      "App Store Connect rate limit reached",
      "rate_limit",
      true,
      status,
    );
  return new AppleStoreListingError(
    `App Store Connect request failed with ${String(status)}`,
    status >= 500 ? "outage" : "configuration",
    status >= 500,
    status,
  );
}

function normalizeErrorType(error: unknown): AppleStoreListingError {
  if (error instanceof AppleStoreListingError) return error;
  if (error instanceof StoreScreenshotError)
    return new AppleStoreListingError(
      error.message,
      error.retryable ? "outage" : "contract",
      error.retryable,
      undefined,
      { cause: error },
    );
  if (error instanceof z.ZodError)
    return new AppleStoreListingError(
      "App Store Connect response failed contract validation",
      "contract",
      false,
      undefined,
      { cause: error },
    );
  return new AppleStoreListingError(
    "App Store Connect listing collection failed",
    "outage",
    true,
    undefined,
    { cause: error },
  );
}
