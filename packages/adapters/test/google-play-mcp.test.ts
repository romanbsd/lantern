import { describe, expect, it, vi } from "vitest";
import {
  googlePlayMcpPublicationMethods,
  type StoreListingProposal,
} from "@lantern/contracts";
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

const publicationProposal: StoreListingProposal = {
  id: "11111111-1111-4111-8111-111111111111",
  applicationId: "22222222-2222-4222-8222-222222222222",
  platform: "google_play",
  externalAppId: "com.example.spore",
  baseSnapshotId: "33333333-3333-4333-8333-333333333333",
  baseRevisionSha256: "a".repeat(64),
  targetContent: {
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
  },
  targetContentSha256: "b".repeat(64),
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
      value: { locale: "fr-FR" },
    },
  ],
  evidenceIds: ["44444444-4444-4444-8444-444444444444"],
  opportunityIds: [],
  status: "current",
  rationale: "Test publication",
  createdAt: "2026-09-09T00:00:00.000Z",
};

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
  it("closes an unchanged edit without committing", async () => {
    const callTool = vi.fn(async (name: string) => {
      if (name === "edits_insert") return { id: "edit-unchanged" };
      if (name === "edits_listings_list")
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
    ).publishProposal(publicationProposal, "com.example.spore");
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

  it("updates existing locales, creates missing locales, validates, commits, and reads back", async () => {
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
            shortDescription: body.shortDescription,
            fullDescription: body.fullDescription,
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
    ).publishProposal(publicationProposal, "com.example.spore");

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
      changesNotSentForReview: true,
    });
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

  it("requires reconciliation when commit outcome or committed readback is uncertain", async () => {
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
      if (name === "edits_commit") throw new Error("connection closed");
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
      ),
    ).rejects.toMatchObject({
      kind: "reconciliation_required",
      retryable: false,
    });
  });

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
        ),
      ).rejects.toMatchObject({ kind: "contract", retryable: false });
    }

    await expect(
      new GooglePlayMcpListingCollector(transport).publishProposal(
        { ...publicationProposal, status: "stale" },
        "com.example.spore",
      ),
    ).rejects.toMatchObject({ kind: "contract", retryable: false });

    await expect(
      new GooglePlayMcpListingCollector(transport).publishProposal(
        publicationProposal,
        "com.example.spore",
      ),
    ).rejects.toMatchObject({ kind: "configuration", retryable: false });
    expect(transport.callTool).not.toHaveBeenCalled();
  });
});
