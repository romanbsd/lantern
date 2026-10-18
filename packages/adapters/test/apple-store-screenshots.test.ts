import { describe, expect, it, vi } from "vitest";
import {
  AppleStoreListingCollector,
  appleStoreListingSourceRevision,
  appleStoreListingSourceRevisionMode,
} from "../src/apple-store-listing.js";

const origin = "https://api.appstoreconnect.apple.com";
const resource = (
  id: string,
  type: string,
  attributes: Record<string, unknown>,
  relationships?: Record<string, unknown>,
) => ({ id, type, attributes, ...(relationships ? { relationships } : {}) });
const link = (type: string, id: string) => ({ data: { type, id } });
const image = (id: string) =>
  resource(id, "appAssetLibraryImages", {
    category: "APP_SCREENSHOTS_AND_PREVIEWS",
    state: "PREPARE_FOR_SUBMISSION",
    imageAsset: {
      templateUrl: `https://is1.mzstatic.com/image/thumb/${id}/{w}x{h}bb.{f}`,
      width: 1,
      height: 1,
    },
    lastModifiedDate: "2026-10-18T00:00:00Z",
  });
const placement = (
  id: string,
  localeId: string,
  assetId: string,
  group = "FUTURE_DEVICE_PROFILE",
) =>
  resource(
    id,
    "appAssetLibraryPlacements",
    {
      placementType: "APP_SCREENSHOT",
      mediaType: "IMAGE",
      placementGroup: group,
      state: "PARENT_PREPARE_FOR_SUBMISSION",
    },
    {
      image: link("appAssetLibraryImages", assetId),
      appStoreVersionLocalization: link(
        "appStoreVersionLocalizations",
        localeId,
      ),
    },
  );

function harness(
  change: (
    path: string,
    body: Record<string, unknown>,
  ) => Record<string, unknown> | Response = (_path, body) => body,
) {
  const fetchPage = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input));
    let body: Record<string, unknown>;
    if (url.pathname === "/v1/apps/123")
      body = { data: resource("123", "apps", { primaryLocale: "en-US" }) };
    else if (url.pathname === "/v1/apps/123/appInfos")
      body = {
        data: [
          resource("info", "appInfos", {
            appStoreState: "PREPARE_FOR_SUBMISSION",
          }),
        ],
      };
    else if (url.pathname === "/v1/appInfos/info/appInfoLocalizations")
      body = {
        data: [
          resource("name-en", "appInfoLocalizations", {
            locale: "en-US",
            name: "Fixture",
          }),
          resource("name-fr", "appInfoLocalizations", {
            locale: "fr-FR",
            name: "Fixture",
          }),
        ],
      };
    else if (url.pathname === "/v1/apps/123/appStoreVersions")
      body = {
        data: [
          resource("version", "appStoreVersions", {
            platform: "IOS",
            versionString: "1.0",
            appStoreState: "PREPARE_FOR_SUBMISSION",
          }),
        ],
      };
    else if (
      url.pathname ===
      "/v1/appStoreVersions/version/appStoreVersionLocalizations"
    )
      body = {
        data: [
          resource(
            "loc-en",
            "appStoreVersionLocalizations",
            { locale: "en-US", description: "English" },
            { appStoreVersion: link("appStoreVersions", "version") },
          ),
          resource(
            "loc-fr",
            "appStoreVersionLocalizations",
            { locale: "fr-FR", description: "French" },
            { appStoreVersion: link("appStoreVersions", "version") },
          ),
        ],
      };
    else if (
      url.pathname === "/v1/appStoreVersionLocalizations/loc-en/placements"
    )
      body = url.searchParams.has("cursor")
        ? {
            data: [placement("p3", "loc-en", "image-b")],
            included: [image("image-b")],
            links: { next: null },
          }
        : {
            data: [
              placement("p1", "loc-en", "image-a"),
              placement("p2", "loc-en", "image-a", "ANOTHER_PROFILE"),
            ],
            included: [image("image-a")],
            links: { next: `${origin}${url.pathname}?cursor=second` },
          };
    else if (
      url.pathname === "/v1/appStoreVersionLocalizations/loc-fr/placements"
    )
      body = {
        data: [placement("p4", "loc-fr", "image-a")],
        included: [image("image-a")],
        links: { next: null },
      };
    else if (url.pathname.endsWith("/placements")) body = { data: [] };
    else throw new Error(`Unexpected fixture path ${url.pathname}`);
    const changed = change(url.pathname, body);
    if (changed instanceof Response) return changed;
    return new Response(JSON.stringify(changed), {
      headers: { "content-type": "application/json" },
    });
  });
  const collector = new AppleStoreListingCollector(
    { getToken: async () => "fixture-only-token" },
    1000,
    fetchPage as typeof fetch,
  );
  return {
    collector,
    fetchPage,
    collect: () =>
      collector.collect("123", "IOS", { includeScreenshots: true }),
  };
}

describe("Apple Asset Library screenshot enumeration", () => {
  it("makes no asset calls and returns the existing metadata shape by default", async () => {
    const h = harness();
    const result = await h.collector.collect("123", "IOS");
    expect(h.fetchPage).toHaveBeenCalledTimes(5);
    expect(result).not.toHaveProperty("screenshotSources");
    expect(result.content.screenshots).toEqual([]);
    expect(result.content.localizations.map((item) => item.locale)).toEqual([
      "en-US",
      "fr-FR",
    ]);
    expect(result.sourceRevision).toBe(
      appleStoreListingSourceRevision(result.providerResultSha256Input),
    );
    expect(appleStoreListingSourceRevisionMode(result.sourceRevision)).toBe(
      "metadata",
    );
  });
  it("refuses a placement redirect after valid metadata without following its location", async () => {
    const h = harness((path, body) =>
      path.endsWith("/placements")
        ? new Response(null, {
            status: 307,
            headers: {
              location: "https://outside.example/placement?token=private",
            },
          })
        : body,
    );

    let error: unknown;
    try {
      await h.collect();
    } catch (caught) {
      error = caught;
    }

    expect(error).toMatchObject({
      name: "AppleStoreListingError",
      message: "App Store Connect redirect was refused",
      kind: "contract",
      retryable: false,
      statusCode: 307,
    });
    expect(String(error)).not.toContain("outside.example");
    expect(String(error)).not.toContain("private");
    expect(h.fetchPage).toHaveBeenCalledTimes(6);
    const placementCall = h.fetchPage.mock.calls[5];
    expect(new URL(String(placementCall?.[0])).pathname).toBe(
      "/v1/appStoreVersionLocalizations/loc-en/placements",
    );
  });
  it("reads ordered placements across pages and locales, preserving dynamic groups and shared images", async () => {
    const h = harness();
    const result = await h.collect();
    expect(result).toHaveProperty("screenshotSources", [
      expect.objectContaining({
        id: "p1",
        assetId: "image-a",
        locale: "en-US",
        deviceClass: "FUTURE_DEVICE_PROFILE",
        position: 0,
        width: 1,
        height: 1,
        url: "https://is1.mzstatic.com/image/thumb/image-a/1x1bb.png",
      }),
      expect.objectContaining({
        id: "p2",
        assetId: "image-a",
        locale: "en-US",
        deviceClass: "ANOTHER_PROFILE",
        position: 0,
      }),
      expect.objectContaining({
        id: "p3",
        assetId: "image-b",
        locale: "en-US",
        deviceClass: "FUTURE_DEVICE_PROFILE",
        position: 1,
      }),
      expect.objectContaining({
        id: "p4",
        assetId: "image-a",
        locale: "fr-FR",
        deviceClass: "FUTURE_DEVICE_PROFILE",
        position: 0,
      }),
    ]);
    const requests = h.fetchPage.mock.calls.map(
      ([url]) => new URL(String(url)),
    );
    const firstPlacement = requests.find((url) =>
      url.pathname.endsWith("/placements"),
    );
    expect(firstPlacement?.searchParams.get("filter[placementType]")).toBe(
      "APP_SCREENSHOT",
    );
    expect(firstPlacement?.searchParams.get("sort")).toBe(
      "placementGroupPosition",
    );
    expect(firstPlacement?.searchParams.get("include")).toBe("image");
    expect(h.fetchPage).toHaveBeenCalledTimes(8);
    expect(requests.every((url) => url.origin === origin)).toBe(true);
    expect(JSON.stringify(result.providerResultSha256Input)).toContain(
      "appAssetLibraryPlacements",
    );
    expect(result.sourceRevision).toBe(
      appleStoreListingSourceRevision(result.providerResultSha256Input),
    );
    expect(appleStoreListingSourceRevisionMode(result.sourceRevision)).toBe(
      "screenshots",
    );
  });
  it("distinguishes an explicitly captured empty screenshot set from metadata-only collection", async () => {
    const h = harness((path, body) =>
      path.endsWith("/placements") ? { data: [], links: { next: null } } : body,
    );
    const result = await h.collect();
    const metadata = await h.collector.collect("123", "IOS");

    expect(result.screenshotSources).toEqual([]);
    expect(appleStoreListingSourceRevisionMode(result.sourceRevision)).toBe(
      "screenshots",
    );
    expect(appleStoreListingSourceRevisionMode(metadata.sourceRevision)).toBe(
      "metadata",
    );
    expect(result.sourceRevision).not.toBe(metadata.sourceRevision);
  });
  it("fingerprints the complete raw screenshot receipt including CDN URLs and page cursors", async () => {
    const first = await harness().collect();
    const second = await harness((_path, body) => {
      const serialized = JSON.stringify(body)
        .replaceAll("cursor=second", "cursor=fresh")
        .replaceAll("/{w}x{h}bb.{f}", "/{w}x{h}bb.{f}?nonce=fresh");
      return JSON.parse(serialized) as Record<string, unknown>;
    }).collect();
    expect(second.screenshotSources?.[0]?.url).toContain("nonce=fresh");
    expect(second.providerResultSha256Input).not.toEqual(
      first.providerResultSha256Input,
    );
    expect(second.sourceRevision).not.toBe(first.sourceRevision);
    expect(second.sourceRevision).toBe(
      appleStoreListingSourceRevision(second.providerResultSha256Input),
    );
  });
  it.each([
    "wrong-app",
    "wrong-app-type",
    "wrong-version",
    "duplicate-localization",
  ])(
    "refuses %s before collecting foreign or duplicate placements",
    async (kind) => {
      const h = harness((path, body) => {
        if (path === "/v1/apps/123") {
          if (kind === "wrong-app")
            return {
              data: resource("foreign", "apps", { primaryLocale: "en-US" }),
            };
          if (kind === "wrong-app-type")
            return {
              data: resource("123", "other", { primaryLocale: "en-US" }),
            };
        }
        if (path.endsWith("/appStoreVersionLocalizations")) {
          if (kind === "duplicate-localization")
            return {
              data: [
                resource(
                  "duplicate",
                  "appStoreVersionLocalizations",
                  { locale: "en-US" },
                  { appStoreVersion: link("appStoreVersions", "version") },
                ),
                resource(
                  "duplicate",
                  "appStoreVersionLocalizations",
                  { locale: "en-US" },
                  { appStoreVersion: link("appStoreVersions", "version") },
                ),
              ],
            };
          if (kind === "wrong-version")
            return {
              data: [
                resource(
                  "foreign",
                  "appStoreVersionLocalizations",
                  { locale: "en-US" },
                  { appStoreVersion: link("appStoreVersions", "foreign") },
                ),
              ],
            };
        }
        return body;
      });
      await expect(h.collect()).rejects.toMatchObject({ retryable: false });
      expect(
        h.fetchPage.mock.calls.some(([url]) =>
          String(url).includes("/foreign/placements"),
        ),
      ).toBe(false);
    },
  );
  it("bounds aggregate screenshot reads across localizations", async () => {
    const h = harness((path, body) =>
      path.endsWith("/appStoreVersionLocalizations")
        ? {
            data: Array.from({ length: 101 }, (_, index) =>
              resource(
                `many-${String(index)}`,
                "appStoreVersionLocalizations",
                { locale: `locale-${String(index)}` },
                { appStoreVersion: link("appStoreVersions", "version") },
              ),
            ),
          }
        : body,
    );
    await expect(h.collect()).rejects.toMatchObject({ retryable: false });
    expect(
      h.fetchPage.mock.calls.filter(([url]) =>
        String(url).includes("/placements"),
      ),
    ).toHaveLength(100);
  });
  it("refuses more than 500 total placements across bounded pages", async () => {
    let page = 0;
    const h = harness((path, body) => {
      if (!path.endsWith("/loc-en/placements")) return body;
      page += 1;
      return {
        data: Array.from({ length: 200 }, (_, index) =>
          placement(
            `p-${String(page)}-${String(index)}`,
            "loc-en",
            "image-a",
            `group-${String(page)}-${String(Math.floor(index / 100))}`,
          ),
        ),
        included: [image("image-a")],
        links: { next: `${origin}${path}?cursor=${String(page)}` },
      };
    });
    await expect(h.collect()).rejects.toMatchObject({ retryable: false });
    expect(page).toBe(3);
  });
  it.each([
    "missing-image",
    "wrong-parent",
    "wrong-image-type",
    "wrong-placement-type",
    "processing-placement",
    "processing-image",
    "failed-image",
    "archived-image",
    "foreign-host",
    "unsafe-template",
    "invalid-dimensions",
    "duplicate-placement",
    "pagination-escape",
    "pagination-cycle",
  ])(
    "refuses %s instead of returning complete screenshot coverage",
    async (kind) => {
      const h = harness((path, body) => {
        if (!path.endsWith("/loc-en/placements")) return body;
        const p = placement("p1", "loc-en", "image-a"),
          a = image("image-a");
        if (kind === "missing-image")
          p.relationships!.image = link("appAssetLibraryImages", "absent");
        if (kind === "wrong-parent")
          p.relationships!.appStoreVersionLocalization = link(
            "appStoreVersionLocalizations",
            "foreign",
          );
        if (kind === "wrong-image-type")
          p.relationships!.image = link("appAssetLibraryVideos", "image-a");
        if (kind === "wrong-placement-type")
          p.attributes.placementType = "APP_PREVIEW";
        if (kind === "processing-placement")
          p.attributes.state = "ASSET_PROCESSING";
        if (kind === "processing-image") a.attributes.state = "UPLOAD_COMPLETE";
        if (kind === "failed-image") a.attributes.state = "FAILED";
        if (kind === "archived-image") a.attributes.state = "ARCHIVED";
        if (kind === "foreign-host")
          a.attributes.imageAsset = {
            templateUrl: "https://evil.example/{w}x{h}.{f}",
            width: 1,
            height: 1,
          };
        if (kind === "unsafe-template")
          a.attributes.imageAsset = {
            templateUrl: "https://is1.mzstatic.com/{unknown}",
            width: 1,
            height: 1,
          };
        if (kind === "invalid-dimensions")
          a.attributes.imageAsset = {
            templateUrl: "https://is1.mzstatic.com/{w}x{h}.{f}",
            width: 0,
            height: 1,
          };
        const next =
          kind === "pagination-escape"
            ? `${origin}/v1/appStoreVersionLocalizations/foreign/placements`
            : kind === "pagination-cycle"
              ? `${origin}${path}`
              : null;
        return {
          data: kind === "duplicate-placement" ? [p, p] : [p],
          included: [a],
          links: { next },
        };
      });
      await expect(h.collect()).rejects.toMatchObject({ retryable: false });
      expect(
        h.fetchPage.mock.calls.every(
          ([url]) => new URL(String(url)).origin === origin,
        ),
      ).toBe(true);
    },
  );
});
