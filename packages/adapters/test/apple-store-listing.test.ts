import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  AppleStoreListingCollector,
  appleStoreListingSourceRevision,
  appleStoreListingSourceRevisionMode,
  type AppleTokenProvider,
} from "../src/index.js";

const tokenProvider: AppleTokenProvider = { getToken: async () => "token" };

describe("AppleStoreListingCollector", () => {
  it("uses one stable complete revision for a known receipt digest", () => {
    expect(appleStoreListingSourceRevision({})).toBe(
      "apple-store-listings-v1:asc:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a",
    );
    expect(
      appleStoreListingSourceRevisionMode(appleStoreListingSourceRevision({})),
    ).toBe("metadata");
  });
  it("marks screenshot receipts and hashes their complete raw provider response", () => {
    const receipt = {
      version: { id: "draft" },
      screenshotPages: [{ id: "locale", pages: [{ data: [] }] }],
    };
    const expected = `apple-store-listings-v1:asc-screenshots:${createHash("sha256").update(JSON.stringify(receipt)).digest("hex")}`;
    const revision = appleStoreListingSourceRevision(receipt);
    expect(revision).toBe(expected);
    expect(appleStoreListingSourceRevisionMode(revision)).toBe("screenshots");
    expect(
      appleStoreListingSourceRevisionMode(
        "apple-store-listings-v1:asc-screenshots:not-a-digest",
      ),
    ).toBeNull();
    expect(appleStoreListingSourceRevisionMode(`${revision}:extra`)).toBeNull();
  });
  it("verifies the exact app resource through the same bounded client", async () => {
    const collector = new AppleStoreListingCollector(
      tokenProvider,
      5_000,
      vi.fn(async () =>
        json({ data: resource("123", "apps", { primaryLocale: "en-US" }) }),
      ) as typeof fetch,
    );
    await expect(collector.verifyAccount("123")).resolves.toBeUndefined();

    const invalid = new AppleStoreListingCollector(
      tokenProvider,
      5_000,
      vi.fn(async () =>
        json({ data: resource("123", "apps", {}) }),
      ) as typeof fetch,
    );
    await expect(invalid.verifyAccount("123")).rejects.toMatchObject({
      kind: "contract",
      retryable: false,
    });
  });

  it("selects the editable iOS version and merges app and version localizations", async () => {
    const requested: string[] = [];
    const collector = new AppleStoreListingCollector(
      tokenProvider,
      5_000,
      vi.fn(async (input) => {
        const url = String(input);
        requested.push(url);
        if (url.includes("/v1/apps/123?"))
          return json({
            data: resource("123", "apps", { primaryLocale: "en-US" }),
          });
        if (url.includes("/v1/apps/123/appInfos?"))
          return json({
            data: [
              resource("info-live", "appInfos", {
                appStoreState: "READY_FOR_SALE",
              }),
              resource("info-draft", "appInfos", {
                appStoreState: "PREPARE_FOR_SUBMISSION",
              }),
            ],
          });
        if (url.includes("/v1/appInfos/info-draft/"))
          return json({
            data: [
              resource("name-he", "appInfoLocalizations", {
                locale: "he-IL",
                name: "נבג",
              }),
              resource("name-en", "appInfoLocalizations", {
                locale: "en-US",
                name: "Spore",
                subtitle: "Grow deliberately",
              }),
            ],
          });
        if (url.includes("/v1/apps/123/appStoreVersions?"))
          return json({
            data: [
              resource("version-live", "appStoreVersions", {
                platform: "IOS",
                versionString: "1.9",
                appStoreState: "READY_FOR_SALE",
              }),
              resource("version-draft", "appStoreVersions", {
                platform: "IOS",
                versionString: "2.0",
                appStoreState: "PREPARE_FOR_SUBMISSION",
              }),
              resource("mac-version", "appStoreVersions", {
                platform: "MAC_OS",
                versionString: "9.0",
                appStoreState: "PREPARE_FOR_SUBMISSION",
              }),
            ],
          });
        if (url.includes("/v1/appStoreVersions/version-draft/"))
          return json({
            data: [
              resource("version-en", "appStoreVersionLocalizations", {
                locale: "en-US",
                description: "Mindful tracking",
                keywords: "journal, wellness, journal",
                promotionalText: "New routines",
                whatsNew: "Improved reminders",
              }),
            ],
          });
        throw new Error(`Unexpected request ${url}`);
      }) as typeof fetch,
    );

    const listing = await collector.collect("123", "IOS");

    expect(listing.content).toEqual({
      defaultLocale: "en-US",
      localizations: [
        {
          locale: "en-US",
          name: "Spore",
          subtitle: "Grow deliberately",
          shortDescription: null,
          fullDescription: "Mindful tracking",
          promotionalText: "New routines",
          keywords: ["journal", "wellness", "journal"],
          releaseNotes: "Improved reminders",
        },
        {
          locale: "he-IL",
          name: "נבג",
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
    });
    expect(listing.sourceRevision).toMatch(
      /^apple-store-listings-v1:asc:[a-f0-9]{64}$/,
    );
    expect(requested).toHaveLength(5);
    expect(
      requested.every((url) =>
        url.startsWith("https://api.appstoreconnect.apple.com/"),
      ),
    ).toBe(true);
  });

  it("follows same-origin pagination and includes the second page", async () => {
    const collector = collectorWithOverrides((url) => {
      if (
        url.pathname.endsWith("/appInfoLocalizations") &&
        !url.searchParams.has("cursor")
      )
        return json({
          data: [
            resource("name-en", "appInfoLocalizations", {
              locale: "en-US",
              name: "Spore",
            }),
          ],
          links: {
            next: "https://api.appstoreconnect.apple.com/v1/appInfos/info/appInfoLocalizations?cursor=2",
          },
        });
      if (url.searchParams.get("cursor") === "2")
        return json({
          data: [
            resource("name-he", "appInfoLocalizations", {
              locale: "he-IL",
              name: "נבג",
            }),
          ],
        });
      return null;
    });

    const listing = await collector.collect("123", "IOS");
    expect(listing.content.localizations.map(({ locale }) => locale)).toEqual([
      "en-US",
      "he-IL",
    ]);
  });

  it("rejects cross-origin pagination before sending credentials", async () => {
    const fetchImplementation = vi.fn(async (input) => {
      const url = new URL(String(input));
      const override = url.pathname.endsWith("/appInfos")
        ? json({
            data: [resource("info", "appInfos", {})],
            links: { next: "https://evil.example/steal" },
          })
        : defaultResponse(url);
      return override;
    });
    const collector = new AppleStoreListingCollector(
      tokenProvider,
      5_000,
      fetchImplementation as typeof fetch,
    );

    await expect(collector.collect("123", "IOS")).rejects.toMatchObject({
      kind: "contract",
      retryable: false,
    });
    expect(
      fetchImplementation.mock.calls.some(([input]) =>
        String(input).startsWith("https://evil.example"),
      ),
    ).toBe(false);
  });

  it("classifies authorization refusal as non-retryable", async () => {
    const collector = new AppleStoreListingCollector(
      tokenProvider,
      5_000,
      vi.fn(async () => new Response("{}", { status: 403 })) as typeof fetch,
    );
    await expect(collector.collect("123", "IOS")).rejects.toMatchObject({
      kind: "authorization_scope",
      retryable: false,
      statusCode: 403,
    });
  });

  it("refuses metadata redirects without following or exposing their location", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://secret.example/path?token=private" },
        }),
    );
    const collector = new AppleStoreListingCollector(
      tokenProvider,
      5_000,
      fetchImplementation,
    );

    let error: unknown;
    try {
      await collector.collect("123", "IOS");
    } catch (caught) {
      error = caught;
    }

    expect(error).toMatchObject({
      name: "AppleStoreListingError",
      message: "App Store Connect redirect was refused",
      kind: "contract",
      retryable: false,
      statusCode: 302,
    });
    expect(String(error)).not.toContain("secret.example");
    expect(String(error)).not.toContain("private");
    expect(fetchImplementation).toHaveBeenCalledTimes(1);
    expect(fetchImplementation.mock.calls[0]?.[1]).toMatchObject({
      method: "GET",
      redirect: "manual",
    });
  });

  it("rejects oversized provider pages before normalization", async () => {
    const collector = new AppleStoreListingCollector(
      tokenProvider,
      5_000,
      vi.fn(
        async () => new Response("x".repeat(512 * 1_024 + 1)),
      ) as typeof fetch,
    );
    await expect(collector.collect("123", "IOS")).rejects.toMatchObject({
      kind: "contract",
      retryable: false,
    });
  });

  it.each([
    [401, "authentication", false],
    [404, "account_mismatch", false],
    [429, "rate_limit", true],
    [500, "outage", true],
    [400, "configuration", false],
  ] as const)(
    "maps HTTP %s to %s retryable=%s",
    async (status, kind, retryable) => {
      const collector = new AppleStoreListingCollector(
        tokenProvider,
        5_000,
        vi.fn(async () => new Response("{}", { status })) as typeof fetch,
      );
      await expect(collector.collect("123", "IOS")).rejects.toMatchObject({
        kind,
        retryable,
        statusCode: status,
      });
    },
  );

  it("rejects invalid JSON as a non-retryable provider contract failure", async () => {
    const collector = new AppleStoreListingCollector(
      tokenProvider,
      5_000,
      vi.fn(async () => new Response("not-json")) as typeof fetch,
    );
    await expect(collector.collect("123", "IOS")).rejects.toMatchObject({
      kind: "contract",
      retryable: false,
    });
  });

  it("rejects missing app info and missing requested-platform versions", async () => {
    const noAppInfo = collectorWithOverrides((url) =>
      url.pathname.endsWith("/appInfos") ? json({ data: [] }) : null,
    );
    await expect(noAppInfo.collect("123", "IOS")).rejects.toMatchObject({
      kind: "account_mismatch",
      retryable: false,
    });

    const noIosVersion = collectorWithOverrides((url) =>
      url.pathname.endsWith("/appStoreVersions")
        ? json({
            data: [
              resource("mac", "appStoreVersions", {
                platform: "MAC_OS",
                versionString: "1.0",
                appStoreState: "READY_FOR_SALE",
              }),
            ],
          })
        : null,
    );
    await expect(noIosVersion.collect("123", "IOS")).rejects.toMatchObject({
      kind: "account_mismatch",
      retryable: false,
    });
  });

  it("classifies transport failures as retryable outages", async () => {
    const collector = new AppleStoreListingCollector(
      tokenProvider,
      5_000,
      vi.fn(async () => {
        throw new Error("socket closed");
      }) as typeof fetch,
    );
    await expect(collector.collect("123", "IOS")).rejects.toMatchObject({
      kind: "outage",
      retryable: true,
    });
  });

  it("enforces pagination and aggregate resource bounds", async () => {
    let page = 0;
    const tooManyPages = collectorWithOverrides((url) => {
      if (!url.pathname.endsWith("/appInfos")) return null;
      page += 1;
      return json({
        data: [resource(`info-${String(page)}`, "appInfos", {})],
        links: {
          next: `https://api.appstoreconnect.apple.com/v1/apps/123/appInfos?cursor=${String(page + 1)}`,
        },
      });
    });
    await expect(tooManyPages.collect("123", "IOS")).rejects.toMatchObject({
      kind: "contract",
      retryable: false,
    });

    const tooManyResources = collectorWithOverrides((url) =>
      url.pathname.endsWith("/appInfos")
        ? json({
            data: Array.from({ length: 501 }, (_, index) =>
              resource(`info-${String(index)}`, "appInfos", {}),
            ),
          })
        : null,
    );
    await expect(tooManyResources.collect("123", "IOS")).rejects.toMatchObject({
      kind: "contract",
      retryable: false,
    });
  });

  it("rejects declared oversized responses without reading the body", async () => {
    const collector = new AppleStoreListingCollector(
      tokenProvider,
      5_000,
      vi.fn(
        async () =>
          new Response("{}", {
            headers: { "content-length": String(512 * 1_024 + 1) },
          }),
      ) as typeof fetch,
    );
    await expect(collector.collect("123", "IOS")).rejects.toMatchObject({
      kind: "contract",
      retryable: false,
    });
  });

  it("refuses a version locale without matching app-info metadata", async () => {
    const collector = collectorWithOverrides((url) =>
      url.pathname.endsWith("/appStoreVersionLocalizations")
        ? json({
            data: [
              resource("version-fr", "appStoreVersionLocalizations", {
                locale: "fr-FR",
                description: "Description",
              }),
            ],
          })
        : null,
    );
    await expect(collector.collect("123", "IOS")).rejects.toMatchObject({
      kind: "contract",
      retryable: false,
    });
  });

  it("uses numeric version ordering when candidate states are equal", async () => {
    const requested: string[] = [];
    const collector = collectorWithOverrides((url) => {
      requested.push(url.pathname);
      if (url.pathname.endsWith("/appInfos"))
        return json({
          data: [
            resource("info-z", "appInfos", { appStoreState: "UNKNOWN" }),
            resource("info-a", "appInfos", {}),
          ],
        });
      if (url.pathname.endsWith("/appStoreVersions"))
        return json({
          data: [
            resource("version-19", "appStoreVersions", {
              platform: "IOS",
              versionString: "1.9",
              appStoreState: "READY_FOR_SALE",
            }),
            resource("version-110", "appStoreVersions", {
              platform: "IOS",
              versionString: "1.10",
              appStoreState: "READY_FOR_SALE",
            }),
          ],
        });
      return null;
    });

    await collector.collect("123", "IOS");
    expect(requested).toContain(
      "/v1/appStoreVersions/version-110/appStoreVersionLocalizations",
    );
    expect(requested).toContain("/v1/appInfos/info-a/appInfoLocalizations");
  });
});

function collectorWithOverrides(override: (url: URL) => Response | null) {
  return new AppleStoreListingCollector(
    tokenProvider,
    5_000,
    vi.fn(
      async (input) =>
        override(new URL(String(input))) ??
        defaultResponse(new URL(String(input))),
    ) as typeof fetch,
  );
}

function defaultResponse(url: URL): Response {
  if (url.pathname === "/v1/apps/123")
    return json({ data: resource("123", "apps", { primaryLocale: "en-US" }) });
  if (url.pathname.endsWith("/appInfos"))
    return json({
      data: [resource("info", "appInfos", { appStoreState: "READY_FOR_SALE" })],
    });
  if (url.pathname.endsWith("/appInfoLocalizations"))
    return json({
      data: [
        resource("name-en", "appInfoLocalizations", {
          locale: "en-US",
          name: "Spore",
        }),
      ],
    });
  if (url.pathname.endsWith("/appStoreVersions"))
    return json({
      data: [
        resource("version", "appStoreVersions", {
          platform: "IOS",
          versionString: "1.0",
          appStoreState: "READY_FOR_SALE",
        }),
      ],
    });
  if (url.pathname.endsWith("/appStoreVersionLocalizations"))
    return json({ data: [] });
  throw new Error(`Unexpected request ${url.href}`);
}

function resource(
  id: string,
  type: string,
  attributes: Record<string, unknown>,
) {
  return { id, type, attributes };
}

function json(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}
