import { describe, expect, it, vi } from "vitest";
import type { CallToolResult } from "@modelcontextprotocol/client";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportPKCS8, generateKeyPair } from "jose";
import {
  AppleMcpPublicationWriter,
  createAppleMcpPublicationScope,
  withStdioAppleMcpPublication,
  type AppleMcpPublicationScope,
} from "../src/apple-mcp-publication.js";

const scope = () =>
  createAppleMcpPublicationScope({
    applicationId: "application-1",
    bundleId: "com.example.app",
    appId: "apple-app-1",
    locales: ["en-US", "de-DE", "fr-FR"],
    nativeReceipt: {
      app: { id: "apple-app-1" },
      appInfo: { id: "app-info-1" },
      version: { id: "version-1", attributes: { platform: "IOS" } },
      appInfoLocalizations: [
        { id: "info-en", attributes: { locale: "en-US" } },
      ],
      versionLocalizations: [
        { id: "version-en", attributes: { locale: "en-US" } },
      ],
    },
  });
const result = (id: string, locale: string, type: string): CallToolResult => ({
  content: [
    {
      type: "text",
      text: JSON.stringify({ data: { id, type, attributes: { locale } } }),
    },
  ],
});

describe("Apple MCP publication writer", () => {
  it.each([false, true])(
    "uses the private release session and cleans up after callback failure=%s",
    async (failCallback) => {
      const directory = mkdtempSync(join(tmpdir(), "apple-publication-test-"));
      const observation = join(directory, "session.json");
      const { privateKey } = await generateKeyPair("ES256", {
        extractable: true,
      });
      const server = `
const fs = require('node:fs');
const readline = require('node:readline');
const rl = readline.createInterface({input:process.stdin});
rl.on('line', line => {
  const message = JSON.parse(line);
  const reply = result => process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:message.id,result})+'\\n');
  if (message.method === 'initialize') reply({protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}});
  if (message.method === 'tools/call') {
    const path = process.env.MCP_FACTORY_CONFIG;
    fs.writeFileSync(process.argv[1], JSON.stringify({
      config:path, mode:fs.statSync(path).mode & 511,
      contents:fs.readFileSync(path,'utf8'),
      issuer:JSON.parse(Buffer.from(process.env.LANTERN_MCP_BEARER_TOKEN.split('.')[1],'base64url').toString()).iss,
      tool:message.params.name, input:message.params.arguments
    }));
    reply({content:[{type:'text',text:JSON.stringify({data:{id:'info-en',type:'appInfoLocalizations',attributes:{locale:'en-US'}}})}]});
  }
});`;
      const callbackError = new Error("fixture callback failure");
      try {
        const operation = withStdioAppleMcpPublication(
          {
            command: process.execPath,
            args: ["-e", server, observation],
            timeoutMs: 5_000,
            secretJson: JSON.stringify({
              issuerId: "10000000-0000-4000-8000-000000000001",
              keyId: "ABC123",
              privateKey: await exportPKCS8(privateKey),
            }),
            scope: scope(),
          },
          async (writer) => {
            const updated = await writer.callTool(
              "asc_update_app_info_localization",
              {
                localizationId: "info-en",
                bundleId: "com.example.app",
                source: "lantern",
                name: "Approved name",
              },
            );
            if (failCallback) throw callbackError;
            return updated;
          },
        );
        if (failCallback) await expect(operation).rejects.toBe(callbackError);
        else
          await expect(operation).resolves.toEqual({
            id: "info-en",
            locale: "en-US",
          });
        const session = JSON.parse(readFileSync(observation, "utf8")) as {
          config: string;
          mode: number;
          contents: string;
          issuer: string;
          tool: string;
          input: unknown;
        };
        expect(session.mode).toBe(0o600);
        expect(session.contents).toContain("release_raw");
        expect(session.contents).toContain(
          "https://api.appstoreconnect.apple.com",
        );
        expect(session.issuer).toBe("10000000-0000-4000-8000-000000000001");
        expect(session.tool).toBe("appInfoLocalizations_updateInstance");
        expect(session.input).toEqual({
          id: "info-en",
          data: {
            type: "appInfoLocalizations",
            id: "info-en",
            attributes: { name: "Approved name" },
          },
        });
        expect(existsSync(session.config)).toBe(false);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );

  it("maps the two update and two exact-create methods to bounded raw operations", async () => {
    const callTool = vi.fn(
      async (name: string, args: Readonly<Record<string, unknown>>) => {
        const data = args.data as {
          id?: string;
          type: string;
          attributes: { locale?: string };
        };
        return result(
          data.id ?? "created-" + name,
          data.attributes.locale ?? "en-US",
          data.type,
        );
      },
    );
    const writer = new AppleMcpPublicationWriter({ callTool }, scope());
    const appInfoUpdate = await writer.callTool(
      "asc_update_app_info_localization",
      {
        localizationId: "info-en",
        bundleId: "com.example.app",
        source: "lantern",
        name: "Name",
        subtitle: null,
      },
    );
    const versionUpdate = await writer.callTool(
      "asc_update_version_localization",
      {
        localizationId: "version-en",
        bundleId: "com.example.app",
        source: "lantern",
        keywords: "one,two",
        whatsNew: null,
      },
    );
    const appInfoCreate = await writer.createAppInfoLocalization({
      appInfoId: "app-info-1",
      locale: "de-DE",
      name: "Name",
      subtitle: "Sub",
    });
    const versionCreate = await writer.createVersionLocalization({
      versionId: "version-1",
      locale: "fr-FR",
      keywords: "one",
      description: "Description",
    });
    expect(appInfoUpdate).toEqual({ id: "info-en", locale: "en-US" });
    expect(versionUpdate).toEqual({ id: "version-en", locale: "en-US" });
    expect(appInfoCreate).toEqual({
      id: "created-appInfoLocalizations_createInstance",
      locale: "de-DE",
    });
    expect(versionCreate).toEqual({
      id: "created-appStoreVersionLocalizations_createInstance",
      locale: "fr-FR",
    });
    expect(callTool.mock.calls).toEqual([
      [
        "appInfoLocalizations_updateInstance",
        {
          id: "info-en",
          data: {
            id: "info-en",
            type: "appInfoLocalizations",
            attributes: { name: "Name", subtitle: null },
          },
        },
      ],
      [
        "appStoreVersionLocalizations_updateInstance",
        {
          id: "version-en",
          data: {
            id: "version-en",
            type: "appStoreVersionLocalizations",
            attributes: { keywords: "one,two", whatsNew: null },
          },
        },
      ],
      [
        "appInfoLocalizations_createInstance",
        {
          data: {
            type: "appInfoLocalizations",
            attributes: { locale: "de-DE", name: "Name", subtitle: "Sub" },
            relationships: {
              appInfo: { data: { type: "appInfos", id: "app-info-1" } },
            },
          },
        },
      ],
      [
        "appStoreVersionLocalizations_createInstance",
        {
          data: {
            type: "appStoreVersionLocalizations",
            attributes: {
              locale: "fr-FR",
              keywords: "one",
              description: "Description",
            },
            relationships: {
              appStoreVersion: {
                data: { type: "appStoreVersions", id: "version-1" },
              },
            },
          },
        },
      ],
    ]);
  });

  it("rejects incorrect app identity while creating scope", () => {
    expect(() =>
      createAppleMcpPublicationScope({
        applicationId: "application-1",
        bundleId: "com.example.app",
        appId: "other",
        nativeReceipt: { app: { id: "apple-app-1" } },
        locales: ["en-US"],
      }),
    ).toThrow();
  });

  it("rejects duplicate native localization IDs and locales", () => {
    const input = {
      applicationId: "application-1",
      bundleId: "com.example.app",
      appId: "apple-app-1",
      locales: ["en-US", "de-DE"],
      nativeReceipt: {
        app: { id: "apple-app-1" },
        appInfo: { id: "app-info-1" },
        version: { id: "version-1", attributes: { platform: "IOS" } },
        appInfoLocalizations: [
          { id: "duplicate", attributes: { locale: "en-US" } },
          { id: "duplicate", attributes: { locale: "de-DE" } },
        ],
        versionLocalizations: [],
      },
    };
    expect(() => createAppleMcpPublicationScope(input)).toThrow();
    input.nativeReceipt.appInfoLocalizations = [
      { id: "one", attributes: { locale: "en-US" } },
      { id: "two", attributes: { locale: "en-US" } },
    ];
    expect(() => createAppleMcpPublicationScope(input)).toThrow();
  });

  it("copies caller scope so later mutation cannot widen writer access", async () => {
    const mutable = {
      ...scope(),
      allowedLocales: ["en-US"],
      appInfoLocalizationIds: { "info-en": "en-US" },
      versionLocalizationIds: { "version-en": "en-US" },
    } as unknown as AppleMcpPublicationScope;
    const callTool = vi.fn(async () =>
      result("new-id", "de-DE", "appInfoLocalizations"),
    );
    const writer = new AppleMcpPublicationWriter({ callTool }, mutable);
    (mutable.allowedLocales as string[]).push("de-DE");
    (mutable.appInfoLocalizationIds as Record<string, string>).newId = "de-DE";
    await expect(
      writer.callTool("asc_update_app_info_localization", {
        localizationId: "newId",
        bundleId: "com.example.app",
        source: "lantern",
        name: "x",
      }),
    ).rejects.toThrow();
    await expect(
      writer.createAppInfoLocalization({
        appInfoId: "app-info-1",
        locale: "de-DE",
        name: "x",
      }),
    ).rejects.toThrow();
    expect(callTool).not.toHaveBeenCalled();
  });

  it("rejects wrong bundle, unknown IDs, wrong parents, unapproved locales and extra attributes before dispatch", async () => {
    const callTool = vi.fn(async () =>
      result("ok", "en-US", "appInfoLocalizations"),
    );
    const writer = new AppleMcpPublicationWriter({ callTool }, scope());
    await expect(
      writer.callTool("asc_update_app_info_localization", {
        localizationId: "info-en",
        bundleId: "wrong",
        source: "lantern",
        name: "x",
      }),
    ).rejects.toThrow();
    await expect(
      writer.callTool("asc_update_app_info_localization", {
        localizationId: "unknown",
        bundleId: "com.example.app",
        source: "lantern",
        name: "x",
      }),
    ).rejects.toThrow();
    await expect(
      writer.callTool("asc_update_app_info_localization", {
        localizationId: "info-en",
        bundleId: "com.example.app",
        source: "lantern",
        name: "x",
        privacyPolicyUrl: "https://example.com",
      }),
    ).rejects.toThrow();
    await expect(
      writer.createAppInfoLocalization({
        appInfoId: "wrong-parent",
        locale: "de-DE",
        name: "x",
      }),
    ).rejects.toThrow();
    await expect(
      writer.createVersionLocalization({
        versionId: "version-1",
        locale: "es-ES",
        keywords: "x",
      }),
    ).rejects.toThrow();
    expect(callTool).not.toHaveBeenCalled();
  });

  it("preserves null clear semantics and turns ambiguous or malformed results into reconciliation without retry", async () => {
    const callTool = vi.fn(async () =>
      result("different-id", "en-US", "appInfoLocalizations"),
    );
    const logger = { warn: vi.fn(), info: vi.fn() } as never;
    const writer = new AppleMcpPublicationWriter({ callTool }, scope(), logger);
    await expect(
      writer.callTool("asc_update_app_info_localization", {
        localizationId: "info-en",
        bundleId: "com.example.app",
        source: "lantern",
        subtitle: null,
      }),
    ).rejects.toMatchObject({
      kind: "reconciliation_required",
      retryable: false,
    });
    expect(callTool).toHaveBeenCalledTimes(1);
    expect(callTool.mock.calls[0]?.[1]).toMatchObject({
      data: { attributes: { subtitle: null } },
    });
    expect(
      (logger as { warn: ReturnType<typeof vi.fn> }).warn,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: "adapter.apple_mcp.publication_reconciliation_required",
        tool: "appInfoLocalizations_updateInstance",
      }),
      expect.any(String),
    );
  });

  it("does not hide invalid primary text behind valid structured content", async () => {
    const secret = "secret-marker-malformed-provider-body";
    const callTool = vi.fn(async () => ({
      content: [{ type: "text" as const, text: `not JSON ${secret}` }],
      structuredContent: {
        data: {
          id: "info-en",
          type: "appInfoLocalizations",
          attributes: { locale: "en-US" },
        },
      },
    }));
    const logger = { warn: vi.fn(), info: vi.fn() } as never;
    const writer = new AppleMcpPublicationWriter({ callTool }, scope(), logger);
    let rejection: unknown;
    try {
      await writer.callTool("asc_update_app_info_localization", {
        localizationId: "info-en",
        bundleId: "com.example.app",
        source: "lantern",
        name: "x",
      });
    } catch (error) {
      rejection = error;
    }
    expect(rejection).toMatchObject({
      kind: "reconciliation_required",
      retryable: false,
    });
    expect(callTool).toHaveBeenCalledTimes(1);
    expect(
      `${String(rejection)} ${JSON.stringify(rejection)} ${JSON.stringify((rejection as Error & { cause?: unknown }).cause)} ${JSON.stringify((logger as { warn: ReturnType<typeof vi.fn> }).warn.mock.calls)}`,
    ).not.toContain(secret);
    expect(
      (logger as { warn: ReturnType<typeof vi.fn> }).warn,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCode: "invalid_json",
        err: expect.anything(),
      }),
      expect.any(String),
    );
  });

  it("does not log raw provider output on a transport failure", async () => {
    const secret = "provider response contains secret-token";
    const callTool = vi.fn(async () => {
      throw new Error(secret);
    });
    const logger = { warn: vi.fn(), info: vi.fn() } as never;
    const writer = new AppleMcpPublicationWriter({ callTool }, scope(), logger);
    let rejection: unknown;
    try {
      await writer.createAppInfoLocalization({
        appInfoId: "app-info-1",
        locale: "de-DE",
        name: "x",
      });
    } catch (error) {
      rejection = error;
    }
    expect(rejection).toMatchObject({
      kind: "reconciliation_required",
      retryable: false,
    });
    expect(
      `${String(rejection)} ${JSON.stringify(rejection)} ${JSON.stringify((rejection as Error & { cause?: unknown }).cause)} ${JSON.stringify((logger as { warn: ReturnType<typeof vi.fn> }).warn.mock.calls)}`,
    ).not.toContain(secret);
    expect(
      (logger as { warn: ReturnType<typeof vi.fn> }).warn,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCode: "transport_failure",
        err: expect.anything(),
      }),
      expect.any(String),
    );
  });

  it("preserves a safe numeric provider status without exposing its body", async () => {
    const secret = "secret-marker-403-provider-body";
    const callTool = vi.fn(async () => ({
      isError: true,
      content: [{ type: "text" as const, text: secret }],
      structuredContent: { status: 403, error: secret },
    }));
    const logger = { warn: vi.fn(), info: vi.fn() } as never;
    const writer = new AppleMcpPublicationWriter({ callTool }, scope(), logger);
    let rejection: unknown;
    try {
      await writer.callTool("asc_update_app_info_localization", {
        localizationId: "info-en",
        bundleId: "com.example.app",
        source: "lantern",
        name: "x",
      });
    } catch (error) {
      rejection = error;
    }
    expect(rejection).toMatchObject({
      kind: "reconciliation_required",
      retryable: false,
      message: expect.stringContaining("HTTP 403"),
    });
    expect(
      `${String(rejection)} ${JSON.stringify(rejection)} ${JSON.stringify((rejection as Error & { cause?: unknown }).cause)} ${JSON.stringify((logger as { warn: ReturnType<typeof vi.fn> }).warn.mock.calls)}`,
    ).not.toContain(secret);
    expect(
      (logger as { warn: ReturnType<typeof vi.fn> }).warn,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        errorCode: "provider_error",
        providerStatus: 403,
      }),
      expect.any(String),
    );
  });
});
