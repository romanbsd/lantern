import { describe, expect, it, vi } from "vitest";
import { createLogger } from "@lantern/observability";
import {
  EvidenceIdSchema,
  StoreListingProposalIdSchema,
  googlePlayMcpPublicationMethods,
  StoreListingContentSchema,
  StoreListingSnapshotSchema,
  type StoreListingProposal,
} from "@lantern/contracts";
import {
  diffStoreListingContent,
  storeListingContentSha256,
  storeListingRevisionSha256,
} from "@lantern/core";
import {
  MAX_GOOGLE_PLAY_MCP_RESULT_BYTES,
  GooglePlayMcpListingCollector,
  extractGooglePlayMcpToolResult,
  withStdioGooglePlayMcp,
} from "../src/google-play-mcp.js";
import type {
  GooglePlayMcpError,
  GooglePlayMcpInvoker,
} from "../src/google-play-mcp.js";

const requiredTools = [
  "edits_insert",
  "edits_details_get",
  "edits_listings_list",
  "edits_delete",
] as const;

function requiredString(
  record: Readonly<Record<string, unknown>>,
  key: string,
): string {
  const value = record[key];
  if (typeof value !== "string") throw new Error(`${key} must be a string`);
  return value;
}

function requiredStringRecord(
  record: Readonly<Record<string, unknown>>,
  key: string,
): Record<string, string> {
  const value = record[key];
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${key} must be an object`);
  const result: Record<string, string> = {};
  for (const [name, item] of Object.entries(value)) {
    if (typeof item !== "string")
      throw new Error(`${key} values must be strings`);
    result[name] = item;
  }
  return result;
}

const publicationTarget = StoreListingContentSchema.parse({
  defaultLocale: "en-US",
  localizations: [
    {
      locale: "en-US",
      name: "Spore",
      subtitle: null,
      shortDescription: "New short",
      fullDescription: "Full",
      promotionalText: null,
      keywords: [],
      releaseNotes: null,
    },
    {
      locale: "fr-FR",
      name: "Spore FR",
      subtitle: null,
      shortDescription: "Court",
      fullDescription: "Complet",
      promotionalText: null,
      keywords: [],
      releaseNotes: null,
    },
  ],
  screenshots: [],
  rating: null,
  reviews: [],
});
const publicationBaseContent = StoreListingContentSchema.parse({
  ...publicationTarget,
  localizations: [
    { ...publicationTarget.localizations[0], shortDescription: "Short" },
  ],
});
const publicationBaseInput = {
  platform: "google_play" as const,
  externalAppId: "com.example.spore",
  sourceRevision: "fixture-base-1",
  content: publicationBaseContent,
};
const publicationBase = StoreListingSnapshotSchema.parse({
  ...publicationBaseInput,
  id: "33333333-3333-4333-8333-333333333333",
  applicationId: "22222222-2222-4222-8222-222222222222",
  revisionSha256: storeListingRevisionSha256(publicationBaseInput),
  version: 1,
  sourceUpdatedAt: null,
  collectedAt: "2026-09-09T00:00:00.000Z",
  evidenceIds: ["44444444-4444-4444-8444-444444444444"],
  createdBy: "fixture",
  createdAt: "2026-09-09T00:00:00.000Z",
});
const publicationProposal: StoreListingProposal = {
  id: StoreListingProposalIdSchema.parse(
    "11111111-1111-4111-8111-111111111111",
  ),
  applicationId: publicationBase.applicationId,
  platform: "google_play",
  externalAppId: publicationBase.externalAppId,
  baseSnapshotId: publicationBase.id,
  baseRevisionSha256: publicationBase.revisionSha256,
  targetContent: publicationTarget,
  targetContentSha256: storeListingContentSha256(publicationTarget),
  diff: [
    {
      type: "CHANGE",
      path: ["localizations", 0, "shortDescription"],
      oldValue: "Short",
      value: "New short",
    },
    {
      type: "CREATE",
      path: ["localizations", 1],
      value: publicationTarget.localizations[1]!,
    },
  ],
  evidenceIds: [EvidenceIdSchema.parse("44444444-4444-4444-8444-444444444444")],
  opportunityIds: [],
  status: "current",
  createdBy: "fixture",
  createdAt: "2026-09-09T00:00:00.000Z",
};

function publicationPlan(
  baseContent = publicationBaseContent,
  targetContent = publicationTarget,
) {
  const base = { ...publicationBase, content: baseContent };
  base.revisionSha256 = storeListingRevisionSha256(base);
  return {
    base,
    proposal: {
      ...publicationProposal,
      baseRevisionSha256: base.revisionSha256,
      targetContent,
      targetContentSha256: storeListingContentSha256(targetContent),
      diff: [...diffStoreListingContent(baseContent, targetContent)],
    },
  };
}

function invoker(
  implementation?: Partial<GooglePlayMcpInvoker>,
): GooglePlayMcpInvoker {
  return {
    listTools: vi.fn(async () => requiredTools.map((name) => ({ name }))),
    callTool: vi.fn(async (name) => {
      if (name === "edits_insert") return { id: "edit-1" };
      if (name === "edits_details_get") return { defaultLanguage: "en-US" };
      if (name === "edits_listings_list") {
        return {
          listings: [
            {
              language: "he-IL",
              title: "נבג",
              shortDescription: "קצר",
            },
            {
              language: "en-US",
              title: "Spore",
              shortDescription: "Short",
              fullDescription: "Full",
              video: "https://www.youtube.com/watch?v=example",
            },
          ],
        };
      }
      return {};
    }),
    ...implementation,
  };
}

describe("GooglePlayMcpListingCollector", () => {
  it("requires screenshot read support before creating an edit", async () => {
    const transport = invoker();
    await expect(
      new GooglePlayMcpListingCollector(transport).collect(
        "com.example.spore",
        true,
      ),
    ).rejects.toMatchObject({ kind: "configuration" });
    expect(transport.callTool).not.toHaveBeenCalled();
  });

  it("refuses an excessive locale/read count without truncating it", async () => {
    const transport = invoker();
    const baseCall = transport.callTool;
    transport.listTools = async () =>
      [...requiredTools, "edits_images_list"].map((name) => ({ name }));
    transport.callTool = vi.fn<GooglePlayMcpInvoker["callTool"]>(
      async (name, args) => {
        if (name === "edits_details_get") return { defaultLanguage: "en-100" };
        if (name === "edits_listings_list")
          return {
            listings: Array.from({ length: 21 }, (_, i) => ({
              language: `en-${String(100 + i)}`,
              title: "Spore",
            })),
          };
        return baseCall(name, args);
      },
    );
    await expect(
      new GooglePlayMcpListingCollector(transport).collect(
        "com.example.spore",
        true,
      ),
    ).rejects.toThrow(/read limit/);
    expect(
      vi
        .mocked(transport.callTool)
        .mock.calls.some(([name]) => name === "edits_images_list"),
    ).toBe(false);
    expect(transport.callTool).toHaveBeenLastCalledWith("edits_delete", {
      packageName: "com.example.spore",
      editId: "edit-1",
    });
  });

  it("refuses aggregate image overflow without returning a partial listing", async () => {
    const transport = invoker();
    const baseCall = transport.callTool;
    transport.listTools = async () =>
      [...requiredTools, "edits_images_list"].map((name) => ({ name }));
    transport.callTool = vi.fn<GooglePlayMcpInvoker["callTool"]>(
      async (name, args) =>
        name === "edits_images_list"
          ? {
              images: Array.from({ length: 100 }, (_, i) => ({
                id: String(i),
                url: "https://lh3.googleusercontent.com/image",
                sha256: "a".repeat(64),
              })),
            }
          : baseCall(name, args),
    );
    await expect(
      new GooglePlayMcpListingCollector(transport).collect(
        "com.example.spore",
        true,
      ),
    ).rejects.toThrow(/image limit/);
    expect(transport.callTool).toHaveBeenLastCalledWith("edits_delete", {
      packageName: "com.example.spore",
      editId: "edit-1",
    });
  });
  it("enumerates all screenshot classes/locales in the same edit, in provider order", async () => {
    const transport = invoker();
    const baseCall = transport.callTool;
    transport.listTools = async () =>
      [...requiredTools, "edits_images_list"].map((name) => ({ name }));
    transport.callTool = vi.fn<GooglePlayMcpInvoker["callTool"]>(
      async (name, args) =>
        name === "edits_images_list"
          ? {
              images:
                args.imageType === "phoneScreenshots"
                  ? [
                      {
                        id: "second",
                        url: "https://lh3.googleusercontent.com/b",
                        sha256: "B".repeat(64),
                      },
                      {
                        id: "first",
                        url: "https://lh3.googleusercontent.com/a",
                        sha256: "a".repeat(64),
                      },
                    ]
                  : [],
            }
          : baseCall(name, args),
    );
    const result = await new GooglePlayMcpListingCollector(transport).collect(
      "com.example.spore",
      true,
    );
    expect(result.screenshotSources).toHaveLength(4);
    expect(result.screenshotSources?.slice(0, 2)).toMatchObject([
      { id: "second", position: 0, locale: "en-US", sha256: "b".repeat(64) },
      { id: "first", position: 1, locale: "en-US" },
    ]);
    const calls = vi.mocked(transport.callTool).mock.calls;
    expect(calls.filter(([name]) => name === "edits_images_list")).toHaveLength(
      10,
    );
    expect(
      calls
        .filter(([name]) => name === "edits_images_list")
        .every(
          ([, args]) =>
            args.editId === "edit-1" &&
            args.packageName === "com.example.spore",
        ),
    ).toBe(true);
    expect(calls.at(-1)?.[0]).toBe("edits_delete");
  });

  it.each([
    {
      images: [
        {
          id: "one",
          url: "https://lh3.googleusercontent.com/a",
          sha256: "bad",
        },
      ],
    },
    { images: [], nextPageToken: "partial" },
    {
      images: Array.from({ length: 2 }, () => ({
        id: "same",
        url: "https://lh3.googleusercontent.com/a",
        sha256: "a".repeat(64),
      })),
    },
  ])(
    "refuses incomplete or invalid screenshot evidence and still deletes its edit",
    async (page) => {
      const transport = invoker();
      const baseCall = transport.callTool;
      transport.listTools = async () =>
        [...requiredTools, "edits_images_list"].map((name) => ({ name }));
      transport.callTool = vi.fn<GooglePlayMcpInvoker["callTool"]>(
        async (name, args) =>
          name === "edits_images_list" ? page : baseCall(name, args),
      );
      await expect(
        new GooglePlayMcpListingCollector(transport).collect(
          "com.example.spore",
          true,
        ),
      ).rejects.toMatchObject({ kind: "contract", retryable: false });
      expect(transport.callTool).toHaveBeenLastCalledWith("edits_delete", {
        packageName: "com.example.spore",
        editId: "edit-1",
      });
    },
  );
  it("uses only the bounded read-session methods and normalizes listings", async () => {
    const transport = invoker();
    const callTool = vi.mocked(transport.callTool);
    const result = await new GooglePlayMcpListingCollector(transport).collect(
      "com.example.spore",
    );

    expect(result.content.defaultLocale).toBe("en-US");
    expect(result.content.localizations.map((item) => item.locale)).toEqual([
      "en-US",
      "he-IL",
    ]);
    expect(result.content.localizations[0]).toMatchObject({
      name: "Spore",
      subtitle: null,
      shortDescription: "Short",
      fullDescription: "Full",
      promotionalText: null,
      keywords: [],
      releaseNotes: null,
    });
    expect(callTool).toHaveBeenCalledTimes(4);
    expect(callTool).toHaveBeenNthCalledWith(1, "edits_insert", {
      packageName: "com.example.spore",
      body: {},
    });
    expect(callTool).toHaveBeenLastCalledWith("edits_delete", {
      packageName: "com.example.spore",
      editId: "edit-1",
    });
  });

  it("deletes the temporary edit when a listing read fails", async () => {
    const callTool = vi.fn(async (name: string) => {
      if (name === "edits_insert") return { id: "edit-1" };
      if (name === "edits_details_get") return { defaultLanguage: "en-US" };
      if (name === "edits_listings_list") throw new Error("provider down");
      return {};
    });
    const transport = invoker({ callTool });

    await expect(
      new GooglePlayMcpListingCollector(transport).collect("com.example.spore"),
    ).rejects.toMatchObject({ kind: "unavailable", retryable: true });
    expect(callTool).toHaveBeenCalledWith("edits_delete", {
      packageName: "com.example.spore",
      editId: "edit-1",
    });
  });

  it("does not attempt cleanup when edit creation fails", async () => {
    const callTool = vi.fn(async (name: string) => {
      if (name === "edits_insert") throw new Error("provider unavailable");
      return {};
    });

    await expect(
      new GooglePlayMcpListingCollector(invoker({ callTool })).collect(
        "com.example.spore",
      ),
    ).rejects.toMatchObject({ kind: "unavailable", retryable: true });
    expect(callTool).toHaveBeenCalledTimes(1);
    expect(callTool).not.toHaveBeenCalledWith(
      "edits_delete",
      expect.anything(),
    );
  });

  it("fails closed when the temporary edit cannot be deleted", async () => {
    const callTool = vi.fn(async (name: string) => {
      if (name === "edits_insert") return { id: "edit-1" };
      if (name === "edits_details_get") return { defaultLanguage: "en-US" };
      if (name === "edits_listings_list") {
        return { listings: [{ language: "en-US", title: "Spore" }] };
      }
      throw new Error("ambiguous delete");
    });

    await expect(
      new GooglePlayMcpListingCollector(invoker({ callTool })).collect(
        "com.example.spore",
      ),
    ).rejects.toEqual(
      expect.objectContaining<Partial<GooglePlayMcpError>>({
        kind: "cleanup_failed",
        retryable: false,
      }),
    );
  });

  it("does not start an edit if the pinned method surface is incomplete", async () => {
    const transport = invoker({
      listTools: vi.fn(async () => [{ name: "edits_insert" }]),
    });
    const callTool = vi.mocked(transport.callTool);

    await expect(
      new GooglePlayMcpListingCollector(transport).collect("com.example.spore"),
    ).rejects.toMatchObject({ kind: "configuration", retryable: false });
    expect(callTool).not.toHaveBeenCalled();
  });

  it("rejects a provider default language with no matching localization", async () => {
    const callTool = vi.fn(async (name: string) => {
      if (name === "edits_insert") return { id: "edit-1" };
      if (name === "edits_details_get") return { defaultLanguage: "de-DE" };
      if (name === "edits_listings_list") {
        return { listings: [{ language: "en-US", title: "Spore" }] };
      }
      return {};
    });

    await expect(
      new GooglePlayMcpListingCollector(invoker({ callTool })).collect(
        "com.example.spore",
      ),
    ).rejects.toMatchObject({ kind: "contract", retryable: false });
    expect(callTool).toHaveBeenCalledWith("edits_delete", {
      packageName: "com.example.spore",
      editId: "edit-1",
    });
  });

  it("classifies provider timeouts as retryable after cleanup", async () => {
    const callTool = vi.fn(async (name: string) => {
      if (name === "edits_insert") return { id: "edit-1" };
      if (name === "edits_details_get") return { defaultLanguage: "en-US" };
      if (name === "edits_listings_list") throw new Error("request timed out");
      return {};
    });

    await expect(
      new GooglePlayMcpListingCollector(invoker({ callTool })).collect(
        "com.example.spore",
      ),
    ).rejects.toMatchObject({ kind: "timeout", retryable: true });
  });
});

describe("extractGooglePlayMcpToolResult", () => {
  it("identifies the provider's forbidden review flag error without retaining its body", () => {
    expect(() =>
      extractGooglePlayMcpToolResult(
        {
          isError: true,
          structuredContent: { status: 400 },
          content: [
            {
              type: "text",
              text: 'upstream returned 400 Bad Request: {"error":{"code":400,"status":"INVALID_ARGUMENT","message":"The query parameter changesNotSentForReview must not be set."}}',
            },
          ],
        },
        "edits_commit",
      ),
    ).toThrow("reason=changes_not_sent_for_review_not_allowed");
  });
  it("prefers structured content and accepts a single JSON text block", () => {
    expect(
      extractGooglePlayMcpToolResult({
        content: [],
        structuredContent: { id: "structured" },
      }),
    ).toEqual({ id: "structured" });
    expect(
      extractGooglePlayMcpToolResult({
        content: [{ type: "text", text: '{"id":"text"}' }],
      }),
    ).toEqual({ id: "text" });
  });

  it("rejects tool errors without persisting their untrusted text", () => {
    expect(() =>
      extractGooglePlayMcpToolResult({
        content: [{ type: "text", text: "secret provider diagnostic" }],
        isError: true,
      }),
    ).toThrow("reported a failure result");
    expect(() =>
      extractGooglePlayMcpToolResult({ content: [], isError: true }),
    ).toThrow("without diagnostic content");
  });

  it.each(["structured", "legacy"])(
    "keeps safe method/status/reason diagnostics from %s provider failures",
    (format) => {
      const body = {
        error: {
          code: 400,
          status: "INVALID_ARGUMENT",
          message:
            "Changes cannot be sent for review automatically. credential=private-secret",
        },
      };
      const result = {
        isError: true,
        content: [
          {
            type: "text" as const,
            text: `upstream returned 400 Bad Request: ${JSON.stringify(body)}`,
          },
        ],
        structuredContent:
          format === "structured" ? { status: 400, body } : { status: 400 },
      };
      let failure: unknown;
      try {
        extractGooglePlayMcpToolResult(result, "edits_commit");
      } catch (error) {
        failure = error;
      }
      expect(failure).toMatchObject({ kind: "provider", retryable: false });
      expect((failure as Error).message).toContain(
        "method=edits_commit; httpStatus=400; providerStatus=INVALID_ARGUMENT; reason=manual_review_required",
      );
      expect((failure as Error).message).toMatch(
        /diagnosticSha256=[a-f0-9]{64}$/,
      );
      expect((failure as Error).message).not.toContain("private-secret");
      expect((failure as Error).cause).toBeUndefined();
    },
  );

  it("does not promote untrusted method/status/message content into diagnostics", () => {
    expect(() =>
      extractGooglePlayMcpToolResult(
        {
          isError: true,
          structuredContent: {
            status: "private-secret",
            body: {
              error: {
                code: 400,
                status: "private-secret",
                message: "private-secret",
              },
            },
          },
          content: [{ type: "text", text: "private-secret" }],
        },
        "private-secret",
      ),
    ).toThrow(
      /method=unknown; httpStatus=unknown; providerStatus=unknown; reason=unknown/,
    );
  });

  it("bounds error text even when structured content is small", () => {
    expect(() =>
      extractGooglePlayMcpToolResult(
        {
          isError: true,
          structuredContent: { status: 400 },
          content: [
            {
              type: "text",
              text: "x".repeat(MAX_GOOGLE_PLAY_MCP_RESULT_BYTES),
            },
          ],
        },
        "edits_commit",
      ),
    ).toThrow("byte limit");
  });

  it("rejects oversized, ambiguous, and invalid text results", () => {
    expect(() =>
      extractGooglePlayMcpToolResult({
        content: [],
        structuredContent: {
          value: "x".repeat(MAX_GOOGLE_PLAY_MCP_RESULT_BYTES),
        },
      }),
    ).toThrow("byte limit");
    expect(() => extractGooglePlayMcpToolResult({ content: [] })).toThrow(
      "one JSON text block",
    );
    expect(() =>
      extractGooglePlayMcpToolResult({
        content: [
          { type: "text", text: "{}" },
          { type: "text", text: "{}" },
        ],
      }),
    ).toThrow("one JSON text block");
    expect(() =>
      extractGooglePlayMcpToolResult({
        content: [{ type: "text", text: "not-json" }],
      }),
    ).toThrow("invalid JSON");
  });
});

describe("withStdioGooglePlayMcp", () => {
  it("logs the actual failing method and safe provider status through the official stdio client", async () => {
    const fixture = new URL(
      "./fixtures/google-play-mcp-stdio.mjs",
      import.meta.url,
    );
    const logger = createLogger({
      service: "google-play-test",
      level: "silent",
    });
    const warn = vi.spyOn(logger, "warn");
    await expect(
      withStdioGooglePlayMcp(
        {
          command: process.execPath,
          args: [fixture.pathname, "--provider-error"],
          serviceAccountJson: '{"client_email":"fixture@example.test"}',
          timeoutMs: 5_000,
          logger,
        },
        (collector) => collector.collect("com.example.spore"),
      ),
    ).rejects.toMatchObject({
      kind: "provider",
      retryable: false,
      message: expect.stringContaining(
        "method=edits_details_get; httpStatus=403; providerStatus=PERMISSION_DENIED",
      ),
    });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "adapter.google_play_mcp.tool_failed",
        method: "edits_details_get",
        err: expect.any(Error),
      }),
      expect.any(String),
    );
    const fields = warn.mock.calls[0]?.[0] as { err: Error };
    expect(fields.err.message).not.toContain("private-provider-secret");
    expect(fields.err.cause).toBeUndefined();
  });
  it("accepts a generated tool catalog above the individual result limit", async () => {
    const fixture = new URL(
      "./fixtures/google-play-mcp-stdio.mjs",
      import.meta.url,
    );
    const listing = await withStdioGooglePlayMcp(
      {
        command: process.execPath,
        args: [fixture.pathname, "--large-catalog"],
        serviceAccountJson: '{"client_email":"fixture@example.test"}',
        timeoutMs: 5_000,
      },
      (collector) => collector.collect("com.example.spore"),
    );
    expect(listing.content.defaultLocale).toBe("en-US");
    expect(() =>
      extractGooglePlayMcpToolResult({
        content: [
          { type: "text", text: "x".repeat(MAX_GOOGLE_PLAY_MCP_RESULT_BYTES) },
        ],
      }),
    ).toThrow();
  });
  it("uses the official client against a stdio server and a mode-0600 credential", async () => {
    const fixture = new URL(
      "./fixtures/google-play-mcp-stdio.mjs",
      import.meta.url,
    );
    const listing = await withStdioGooglePlayMcp(
      {
        command: process.execPath,
        args: [fixture.pathname],
        serviceAccountJson: '{"client_email":"fixture@example.test"}',
        timeoutMs: 5_000,
      },
      (collector) => collector.collect("com.example.spore"),
    );

    expect(listing.content).toMatchObject({
      defaultLocale: "en-US",
      localizations: [
        {
          locale: "en-US",
          name: "Spore",
          shortDescription: "Fixture listing",
        },
      ],
    });
  });

  it("passes optional MCP configuration without requiring command arguments", async () => {
    const fixture = new URL(
      "./fixtures/google-play-mcp-stdio.mjs",
      import.meta.url,
    );

    const listing = await withStdioGooglePlayMcp(
      {
        command: fixture.pathname,
        serviceAccountJson: '{"client_email":"fixture@example.test"}',
        timeoutMs: 5_000,
        configPath: "/tmp/fixture-mcp-config.toml",
      },
      (collector) => collector.collect("com.example.spore"),
    );

    expect(listing.content.defaultLocale).toBe("en-US");
  });
});

describe("GooglePlayMcpListingCollector.publishProposal", () => {
  it.each([
    "description",
    "title",
    "missing-locale",
    "extra-locale",
    "duplicate-locale",
    "partial-target",
  ])(
    "refuses fresh provider %s drift before any listing mutation",
    async (drift) => {
      const approved =
        drift === "description"
          ? publicationPlan(publicationBaseContent, {
              ...publicationBaseContent,
              localizations: [
                {
                  ...publicationBaseContent.localizations[0]!,
                  name: "Approved title",
                },
              ],
            })
          : { proposal: publicationProposal, base: publicationBase };
      let listings = [
        {
          language: "en-US",
          title: "Spore",
          shortDescription: "Short",
          fullDescription: "Full",
        },
      ];
      if (drift === "description")
        listings[0]!.fullDescription = "Changed independently";
      if (drift === "title") listings[0]!.title = "Changed independently";
      if (drift === "partial-target")
        listings[0]!.shortDescription = "New short";
      if (drift === "missing-locale") listings = [];
      if (drift === "extra-locale")
        listings.push({ ...listings[0]!, language: "de-DE" });
      if (drift === "duplicate-locale") listings.push({ ...listings[0]! });
      const callTool = vi.fn(
        async (name: string, input: Readonly<Record<string, unknown>>) => {
          if (name === "edits_insert") return { id: "drift-edit" };
          if (name === "edits_listings_list") return { listings };
          if (name === "edits_listings_patch") {
            const language = requiredString(input, "language");
            const body = requiredStringRecord(input, "body");
            listings = listings.map((item) =>
              item.language === language ? { ...item, ...body } : item,
            );
          }
          if (name === "edits_listings_update") {
            const body = requiredStringRecord(input, "body");
            listings.push({
              language: requiredString(input, "language"),
              title: body.title!,
              shortDescription: body.shortDescription!,
              fullDescription: body.fullDescription!,
            });
          }
          return {};
        },
      );
      const transport = invoker({
        listTools: vi.fn(async () =>
          googlePlayMcpPublicationMethods.map((name) => ({ name })),
        ),
        callTool,
      });
      await expect(
        new GooglePlayMcpListingCollector(transport).publishProposal(
          approved.proposal,
          "com.example.spore",
          approved.base,
        ),
      ).rejects.toMatchObject({ kind: "contract", retryable: false });
      expect(callTool.mock.calls.map(([name]) => name)).toEqual([
        "edits_insert",
        "edits_listings_list",
        "edits_delete",
      ]);
    },
  );

  it("closes an unchanged edit without committing", async () => {
    const callTool = vi.fn(async (name: string) => {
      if (name === "edits_insert") return { id: "edit-unchanged" };
      if (name === "edits_listings_list")
        return {
          listings: [...publicationProposal.targetContent.localizations]
            .reverse()
            .map((localization) => ({
              language: localization.locale,
              title: localization.name,
              shortDescription: localization.shortDescription ?? undefined,
              fullDescription: localization.fullDescription ?? undefined,
            })),
        };
      return {};
    });
    const transport = invoker({
      listTools: vi.fn(async () =>
        googlePlayMcpPublicationMethods.map((name) => ({ name })),
      ),
      callTool,
    });
    const result = await new GooglePlayMcpListingCollector(
      transport,
    ).publishProposal(
      publicationProposal,
      "com.example.spore",
      publicationBase,
    );
    expect(result).toMatchObject({ committed: false, editId: null });
    expect(callTool).toHaveBeenCalledWith("edits_delete", {
      packageName: "com.example.spore",
      editId: "edit-unchanged",
    });
    expect(callTool).not.toHaveBeenCalledWith(
      "edits_commit",
      expect.anything(),
    );
  });

  it.each([
    "subtitle",
    "keywords",
    "defaultLocale",
    "remove-locale",
    "new-subtitle",
    "new-keywords",
    "new-promotional",
    "new-release-notes",
  ])(
    "refuses a canonical but unsupported %s delta before provider calls",
    async (kind) => {
      let base = publicationBaseContent;
      let target = publicationTarget;
      if (kind === "subtitle")
        target = {
          ...target,
          localizations: target.localizations.map((item, index) =>
            index ? item : { ...item, subtitle: "Unsupported" },
          ),
        };
      if (kind === "keywords")
        target = {
          ...target,
          localizations: target.localizations.map((item, index) =>
            index ? item : { ...item, keywords: ["unsupported"] },
          ),
        };
      if (kind === "defaultLocale")
        target = { ...target, defaultLocale: "fr-FR" };
      if (kind.startsWith("new-")) {
        const extra: Partial<
          StoreListingProposal["targetContent"]["localizations"][number]
        > = {};
        if (kind === "new-subtitle") extra.subtitle = "Unsupported";
        if (kind === "new-keywords") extra.keywords = ["unsupported"];
        if (kind === "new-promotional") extra.promotionalText = "Unsupported";
        if (kind === "new-release-notes") extra.releaseNotes = "Unsupported";
        target = {
          ...target,
          localizations: target.localizations.map((item, index) =>
            index === 1 ? { ...item, ...extra } : item,
          ),
        };
      }
      if (kind === "remove-locale") {
        base = publicationTarget;
        target = {
          ...publicationTarget,
          localizations: [publicationTarget.localizations[0]!],
        };
      }
      const plan = publicationPlan(base, target);
      const transport = invoker();
      await expect(
        new GooglePlayMcpListingCollector(transport).publishProposal(
          plan.proposal,
          "com.example.spore",
          plan.base,
        ),
      ).rejects.toMatchObject({ kind: "contract", retryable: false });
      expect(transport.listTools).not.toHaveBeenCalled();
      expect(transport.callTool).not.toHaveBeenCalled();
    },
  );

  it("refuses a different dispatch package before any provider call", async () => {
    const transport = invoker();
    await expect(
      new GooglePlayMcpListingCollector(transport).publishProposal(
        publicationProposal,
        "com.example.other",
        publicationBase,
      ),
    ).rejects.toMatchObject({ kind: "contract", retryable: false });
    expect(transport.listTools).not.toHaveBeenCalled();
    expect(transport.callTool).not.toHaveBeenCalled();
  });

  it("preserves both the drift refusal and a failed cleanup without retry authority", async () => {
    const cleanup = new Error("Fixture cleanup failed");
    const transport = invoker({
      listTools: vi.fn(async () =>
        googlePlayMcpPublicationMethods.map((name) => ({ name })),
      ),
      callTool: vi.fn(async (name) => {
        if (name === "edits_insert") return { id: "fixture-edit" };
        if (name === "edits_listings_list")
          return {
            listings: [
              {
                language: "en-US",
                title: "Changed independently",
                shortDescription: "Short",
                fullDescription: "Full",
              },
            ],
          };
        if (name === "edits_delete") throw cleanup;
        throw new Error("Unexpected fixture mutation");
      }),
    });
    const outcome = await new GooglePlayMcpListingCollector(transport)
      .publishProposal(
        publicationProposal,
        "com.example.spore",
        publicationBase,
      )
      .catch((error: unknown) => error);
    expect(outcome).toMatchObject({
      kind: "reconciliation_required",
      retryable: false,
      cause: expect.any(AggregateError),
    });
    if (
      !(outcome instanceof Error) ||
      !(outcome.cause instanceof AggregateError)
    )
      throw new Error("Missing aggregate failure");
    expect(outcome.cause.errors).toEqual([
      expect.objectContaining({ kind: "contract", retryable: false }),
      cleanup,
    ]);
    expect(transport.callTool).toHaveBeenCalledTimes(3);
  });

  it("updates existing locales, creates missing locales, validates, commits, and reads back", async () => {
    const approved = publicationPlan({
      ...publicationBaseContent,
      localizations: [
        {
          ...publicationBaseContent.localizations[0]!,
          name: "Old Spore",
          fullDescription: "Old full",
        },
      ],
    });
    let listings = [
      {
        language: "en-US",
        title: "Old Spore",
        shortDescription: "Short",
        fullDescription: "Old full",
        video: "https://example.test/video",
      },
    ];
    let nextEdit = 0;
    const callTool = vi.fn(
      async (name: string, args: Readonly<Record<string, unknown>>) => {
        if (name === "edits_insert")
          return { id: `edit-${String(++nextEdit)}` };
        if (name === "edits_listings_list") return { listings };
        if (name === "edits_listings_patch") {
          const language = requiredString(args, "language");
          const body = requiredStringRecord(args, "body");
          listings = listings.map((listing) =>
            listing.language === language ? { ...listing, ...body } : listing,
          );
          return listings.find((listing) => listing.language === language);
        }
        if (name === "edits_listings_update") {
          const body = requiredStringRecord(args, "body");
          const created = {
            language: requiredString(body, "language"),
            title: requiredString(body, "title"),
            shortDescription: requiredString(body, "shortDescription"),
            video: body.video ?? "",
            fullDescription: requiredString(body, "fullDescription"),
          };
          listings = [...listings, created];
          return created;
        }
        return {};
      },
    );
    const transport = invoker({
      listTools: vi.fn(async () =>
        googlePlayMcpPublicationMethods.map((name) => ({ name })),
      ),
      callTool,
    });

    const result = await new GooglePlayMcpListingCollector(
      transport,
    ).publishProposal(approved.proposal, "com.example.spore", approved.base);

    expect(result).toMatchObject({
      kind: "metadata_publication",
      committed: true,
      editId: "edit-1",
      operations: [
        {
          locale: "en-US",
          operation: "updated",
          changedFields: ["title", "shortDescription", "fullDescription"],
        },
        { locale: "fr-FR", operation: "created" },
      ],
    });
    expect(callTool).toHaveBeenCalledWith("edits_listings_patch", {
      packageName: "com.example.spore",
      editId: "edit-1",
      language: "en-US",
      body: {
        title: "Spore",
        shortDescription: "New short",
        fullDescription: "Full",
      },
    });
    expect(callTool).toHaveBeenCalledWith("edits_listings_update", {
      packageName: "com.example.spore",
      editId: "edit-1",
      language: "fr-FR",
      body: {
        language: "fr-FR",
        title: "Spore FR",
        shortDescription: "Court",
        fullDescription: "Complet",
      },
    });
    expect(callTool).toHaveBeenCalledWith("edits_commit", {
      packageName: "com.example.spore",
      editId: "edit-1",
      changesInReviewBehavior: "ERROR_IF_IN_REVIEW",
    });
    const commit = callTool.mock.calls.find(
      ([name]) => name === "edits_commit",
    );
    expect(commit?.[1]).not.toHaveProperty("changesNotSentForReview");
    expect(callTool).toHaveBeenCalledWith("edits_delete", {
      packageName: "com.example.spore",
      editId: "edit-2",
    });
  });

  it("deletes a partial edit and remains retryable before commit", async () => {
    const callTool = vi.fn(async (name: string) => {
      if (name === "edits_insert") return { id: "edit-1" };
      if (name === "edits_listings_list")
        return {
          listings: [
            {
              language: "en-US",
              title: "Spore",
              shortDescription: "Short",
              fullDescription: "Full",
            },
          ],
        };
      if (name === "edits_listings_update") throw new Error("temporary outage");
      return {};
    });
    const transport = invoker({
      listTools: vi.fn(async () =>
        googlePlayMcpPublicationMethods.map((name) => ({ name })),
      ),
      callTool,
    });
    await expect(
      new GooglePlayMcpListingCollector(transport).publishProposal(
        publicationProposal,
        "com.example.spore",
        publicationBase,
      ),
    ).rejects.toMatchObject({ kind: "unavailable", retryable: true });
    expect(callTool).toHaveBeenCalledWith("edits_delete", {
      packageName: "com.example.spore",
      editId: "edit-1",
    });
    expect(callTool).not.toHaveBeenCalledWith(
      "edits_commit",
      expect.anything(),
    );
  });

  it.each([
    { failure: "changed", message: "approved locale en-US" },
    { failure: "missing", message: "approved locale fr-FR" },
    { failure: "extra", message: "unexpected locale membership" },
  ])(
    "identifies $failure readback without exposing listing text",
    async ({ failure, message }) => {
      let reads = 0;
      const target = publicationProposal.targetContent.localizations.map(
        (item) => ({
          language: item.locale,
          title: item.name,
          shortDescription: item.shortDescription ?? "",
          fullDescription: item.fullDescription ?? "",
        }),
      );
      const callTool = vi.fn(async (name: string) => {
        if (name === "edits_insert") return { id: "edit-1" };
        if (name !== "edits_listings_list") return {};
        reads += 1;
        if (reads === 1)
          return {
            listings: publicationBase.content.localizations.map((item) => ({
              language: item.locale,
              title: item.name,
              shortDescription: item.shortDescription ?? "",
              fullDescription: item.fullDescription ?? "",
            })),
          };
        return {
          listings:
            failure === "changed"
              ? target.map((item) =>
                  item.language === "en-US"
                    ? { ...item, fullDescription: "PRIVATE PROVIDER TEXT" }
                    : item,
                )
              : failure === "missing"
                ? target.filter((item) => item.language !== "fr-FR")
                : [...target, { ...target[0]!, language: "es-ES" }],
        };
      });
      const transport = invoker({
        listTools: vi.fn(async () =>
          googlePlayMcpPublicationMethods.map((name) => ({ name })),
        ),
        callTool,
      });
      const error = await new GooglePlayMcpListingCollector(transport)
        .publishProposal(
          publicationProposal,
          "com.example.spore",
          publicationBase,
        )
        .catch((cause: unknown) => cause);
      expect(error).toMatchObject({
        kind: "reconciliation_required",
        retryable: false,
        message: expect.stringContaining(message),
      });
      expect((error as Error).message).not.toContain("PRIVATE PROVIDER TEXT");
      expect(callTool).not.toHaveBeenCalledWith(
        "edits_commit",
        expect.anything(),
      );
      expect(callTool).toHaveBeenCalledWith("edits_delete", {
        packageName: "com.example.spore",
        editId: "edit-1",
      });
    },
  );

  it.each(["transport", "provider", "review_flag"])(
    "requires reconciliation without replay after a %s commit failure",
    async (failureType) => {
      let listingReads = 0;
      const callTool = vi.fn(async (name: string) => {
        if (name === "edits_insert") return { id: "edit-1" };
        if (name === "edits_listings_list") {
          listingReads += 1;
          if (listingReads === 1)
            return {
              listings: [
                {
                  language: "en-US",
                  title: "Spore",
                  shortDescription: "Short",
                  fullDescription: "Full",
                },
              ],
            };
          return {
            listings: publicationProposal.targetContent.localizations.map(
              (localization) => ({
                language: localization.locale,
                title: localization.name,
                shortDescription: localization.shortDescription ?? undefined,
                fullDescription: localization.fullDescription ?? undefined,
              }),
            ),
          };
        }
        if (name === "edits_commit") {
          if (failureType !== "transport")
            return extractGooglePlayMcpToolResult(
              {
                isError: true,
                structuredContent: { status: 400 },
                content: [
                  {
                    type: "text",
                    text:
                      failureType === "review_flag"
                        ? 'upstream returned 400 Bad Request: {"error":{"code":400,"status":"INVALID_ARGUMENT","message":"The query parameter changesNotSentForReview must not be set."}}'
                        : 'upstream returned 400 Bad Request: {"error":{"code":400,"status":"FAILED_PRECONDITION","message":"Changes cannot be sent for review automatically"}}',
                  },
                ],
              },
              name,
            );
          throw new Error("connection closed");
        }
        return {};
      });
      const transport = invoker({
        listTools: vi.fn(async () =>
          googlePlayMcpPublicationMethods.map((name) => ({ name })),
        ),
        callTool,
      });
      const execution = new GooglePlayMcpListingCollector(
        transport,
      ).publishProposal(
        publicationProposal,
        "com.example.spore",
        publicationBase,
      );
      await expect(execution).rejects.toMatchObject({
        kind: "reconciliation_required",
        retryable: false,
      });
      expect(
        callTool.mock.calls.filter(([name]) => name === "edits_commit"),
      ).toHaveLength(1);
      expect(
        callTool.mock.calls.filter(([name]) => name === "edits_delete"),
      ).toHaveLength(0);
      if (failureType === "provider")
        await expect(execution).rejects.toMatchObject({
          cause: {
            message: expect.stringContaining(
              "method=edits_commit; httpStatus=400; providerStatus=FAILED_PRECONDITION; reason=manual_review_required",
            ),
          },
        });
    },
  );

  it("refuses unsupported fields and incomplete method grants before opening an edit", async () => {
    const unsupported = {
      ...publicationProposal,
      diff: [
        {
          type: "CHANGE" as const,
          path: ["localizations", 0, "keywords"],
          oldValue: [],
          value: ["microdose"],
        },
      ],
    };
    const transport = invoker();
    await expect(
      new GooglePlayMcpListingCollector(transport).publishProposal(
        unsupported,
        "com.example.spore",
        publicationBase,
      ),
    ).rejects.toMatchObject({ kind: "contract", retryable: false });
    expect(transport.callTool).not.toHaveBeenCalled();

    const localeRemoval = {
      ...publicationProposal,
      targetContent: {
        ...publicationProposal.targetContent,
        localizations: publicationProposal.targetContent.localizations.slice(
          0,
          1,
        ),
      },
      diff: [
        {
          type: "REMOVE" as const,
          path: ["localizations", 1],
          oldValue: publicationProposal.targetContent.localizations[1],
        },
      ],
    };
    await expect(
      new GooglePlayMcpListingCollector(transport).publishProposal(
        localeRemoval,
        "com.example.spore",
        publicationBase,
      ),
    ).rejects.toMatchObject({ kind: "contract", retryable: false });
    expect(transport.callTool).not.toHaveBeenCalled();

    for (const diff of [
      {
        type: "CHANGE" as const,
        path: ["defaultLocale"],
        oldValue: "en-US",
        value: "fr-FR",
      },
      {
        type: "CHANGE" as const,
        path: ["localizations", "en-US", "name"],
        oldValue: "Spore",
        value: "New Spore",
      },
      {
        type: "CHANGE" as const,
        path: ["localizations", 0, "name", "nested"],
        oldValue: "Spore",
        value: "New Spore",
      },
    ]) {
      await expect(
        new GooglePlayMcpListingCollector(transport).publishProposal(
          { ...publicationProposal, diff: [diff] },
          "com.example.spore",
          publicationBase,
        ),
      ).rejects.toMatchObject({ kind: "contract", retryable: false });
    }

    await expect(
      new GooglePlayMcpListingCollector(transport).publishProposal(
        { ...publicationProposal, status: "stale" },
        "com.example.spore",
        publicationBase,
      ),
    ).rejects.toMatchObject({ kind: "contract", retryable: false });

    await expect(
      new GooglePlayMcpListingCollector(transport).publishProposal(
        publicationProposal,
        "com.example.spore",
        publicationBase,
      ),
    ).rejects.toMatchObject({ kind: "configuration", retryable: false });
    expect(transport.callTool).not.toHaveBeenCalled();
  });
});
