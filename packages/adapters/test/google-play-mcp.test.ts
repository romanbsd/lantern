import { describe, expect, it, vi } from "vitest";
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
