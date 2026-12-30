import {
  ApplicationIdSchema,
  EvidenceIdSchema,
  StoreListingProposalIdSchema,
  StoreListingSnapshotIdSchema,
  StoreListingContentSchema,
  StoreListingSnapshotSchema,
  type StoreListingProposal,
} from "@lantern/contracts";
import { createHash } from "node:crypto";
import {
  diffStoreListingContent,
  storeListingContentSha256,
  storeListingRevisionSha256,
} from "@lantern/core";
import { exportPKCS8, generateKeyPair } from "jose";
import { describe, expect, it, vi } from "vitest";
import {
  AsoConnectClient,
  asoConnectAllowedToolNames,
  createExactAppleLocaleCreator,
  type AsoConnectExactLocaleCreator,
  type AsoConnectInvoker,
} from "../src/aso-connect.js";

const proposal: StoreListingProposal = {
  id: StoreListingProposalIdSchema.parse(
    "11111111-1111-4111-8111-111111111111",
  ),
  applicationId: ApplicationIdSchema.parse(
    "22222222-2222-4222-8222-222222222222",
  ),
  platform: "apple_app_store",
  externalAppId: "123456789",
  baseSnapshotId: StoreListingSnapshotIdSchema.parse(
    "33333333-3333-4333-8333-333333333333",
  ),
  baseRevisionSha256: "a".repeat(64),
  targetContent: {
    defaultLocale: "de-DE",
    localizations: [
      {
        locale: "de-DE",
        name: "Spore Tagebuch",
        subtitle: "Achtsame Routinen",
        shortDescription: null,
        fullDescription: "Private Reflexion und achtsame Routinen.",
        promotionalText: "Neue gefuehrte Reflexionen",
        keywords: ["mikrodosierung", "tagebuch"],
        releaseNotes: null,
      },
    ],
    screenshots: [],
    rating: null,
    reviews: [],
  },
  targetContentSha256: "b".repeat(64),
  diff: [],
  evidenceIds: [EvidenceIdSchema.parse("44444444-4444-4444-8444-444444444444")],
  opportunityIds: [],
  status: "current",
  createdBy: "operator",
  createdAt: "2026-09-09T10:00:00Z",
};

const baseContent = StoreListingContentSchema.parse({
  defaultLocale: "en-US",
  localizations: [
    {
      locale: "en-US",
      name: "Spore",
      subtitle: "Mindful routines",
      keywords: ["microdose", "journal"],
      fullDescription: "Primary fallback that must never be copied.",
    },
  ],
});
const nativeReceipt = {
  app: { id: proposal.externalAppId },
  appInfo: { id: "app-info" },
  version: { id: "editable-version", attributes: { platform: "IOS" } },
  appInfoLocalizations: [
    { id: "app-info-en", attributes: { locale: "en-US" } },
  ],
  versionLocalizations: [
    { id: "editable-en", attributes: { locale: "en-US" } },
  ],
};
const baseInput = {
  platform: proposal.platform,
  externalAppId: proposal.externalAppId,
  sourceUpdatedAt: null,
  sourceRevision: `apple-store-listings-v1:asc:${createHash("sha256").update(JSON.stringify(nativeReceipt)).digest("hex")}`,
  content: baseContent,
};
const baseSnapshot = StoreListingSnapshotSchema.parse({
  ...baseInput,
  id: proposal.baseSnapshotId,
  applicationId: proposal.applicationId,
  version: 1,
  revisionSha256: storeListingRevisionSha256(baseInput),
  evidenceIds: proposal.evidenceIds,
  collectedAt: proposal.createdAt,
  createdAt: proposal.createdAt,
  createdBy: "operator",
});
proposal.targetContent = StoreListingContentSchema.parse({
  ...proposal.targetContent,
  defaultLocale: "en-US",
  localizations: [
    ...baseContent.localizations,
    ...proposal.targetContent.localizations,
  ],
});
proposal.targetContentSha256 = storeListingContentSha256(
  proposal.targetContent,
);
proposal.baseRevisionSha256 = baseSnapshot.revisionSha256;
proposal.diff = [
  ...diffStoreListingContent(baseContent, proposal.targetContent),
];

function validation() {
  return {
    valid: true,
    errors: [],
    warnings: [],
    charCounts: {
      title: "14/30",
      subtitle: "17/30",
      keywords: "25/100",
      keywordsRemaining: 75,
    },
    keywordCount: 2,
  };
}

function metadata(created: boolean, locale = "de-DE") {
  const result = {
    app: {
      id: proposal.externalAppId,
      bundleId: "com.example.spore",
      primaryLocale: "en-US",
    },
    liveVersion: { id: "live-version" },
    editableVersion: { id: "editable-version" },
    requestedLocale: locale,
    localeStatus: {
      versionLocaleExists: created,
      editableLocaleExists: created,
      appInfoLocaleExists: created,
      existingVersionLocales: created ? ["en-US", "de-DE"] : ["en-US"],
      existingEditableLocales: created ? ["en-US", "de-DE"] : ["en-US"],
      existingAppInfoLocales: created ? ["en-US", "de-DE"] : ["en-US"],
    },
    current: created
      ? {
          name: "Spore Tagebuch",
          subtitle: "Achtsame Routinen",
          keywords: "mikrodosierung,tagebuch",
          description: "Private Reflexion und achtsame Routinen.",
          whatsNew: null,
          promotionalText: "Neue gefuehrte Reflexionen",
          supportUrl: null,
          marketingUrl: null,
        }
      : {
          name: "Spore",
          subtitle: "Mindful routines",
          keywords: "microdose,journal",
          description: "Primary fallback that must never be copied.",
          whatsNew: null,
          promotionalText: null,
          supportUrl: "https://example.com/en/support",
          marketingUrl: "https://example.com/en",
        },
    editable: created
      ? {
          keywords: "mikrodosierung,tagebuch",
          description: "Private Reflexion und achtsame Routinen.",
          whatsNew: null,
          promotionalText: "Neue gefuehrte Reflexionen",
          supportUrl: null,
          marketingUrl: null,
        }
      : {
          keywords: "microdose,journal",
          description: "Primary fallback that must never be copied.",
          whatsNew: null,
          promotionalText: null,
          supportUrl: "https://example.com/en/support",
          marketingUrl: "https://example.com/en",
        },
    localizationIds: {
      appInfo: created ? "app-info-de" : null,
      appInfoId: "app-info",
      liveVersion: created ? "live-de" : "live-en",
      editableVersion: created ? "editable-de" : null,
    },
  };
  if (locale === "en-US") {
    const primary = {
      name: "Spore",
      subtitle: "Mindful routines",
      keywords: "microdose,journal",
      description: "Primary fallback that must never be copied.",
      whatsNew: null,
      promotionalText: null,
      supportUrl: "https://example.com/en/support",
      marketingUrl: "https://example.com/en",
    };
    return {
      ...result,
      current: primary,
      editable: primary,
      localeStatus: {
        ...result.localeStatus,
        versionLocaleExists: true,
        editableLocaleExists: true,
        appInfoLocaleExists: true,
      },
      localizationIds: {
        ...result.localizationIds,
        appInfo: "app-info-en",
        liveVersion: "live-en",
        editableVersion: "editable-en",
      },
    };
  }
  return result;
}

function invoker(callTool: AsoConnectInvoker["callTool"]): AsoConnectInvoker {
  return {
    listTools: vi.fn(async () =>
      asoConnectAllowedToolNames.map((name) => ({ name })),
    ),
    callTool: vi.fn(callTool),
  };
}

async function appleCredentials(): Promise<string> {
  const { privateKey } = await generateKeyPair("ES256", { extractable: true });
  return JSON.stringify({
    issuerId: "10000000-0000-4000-8000-000000000001",
    keyId: "ABC123",
    privateKey: await exportPKCS8(privateKey),
  });
}

describe("ASO Connect exact locale creation", () => {
  it("creates both locale resources from only approved fields and verifies readback", async () => {
    let created = false;
    const transport = invoker(async (name, args) => {
      if (name === "validate_metadata") return validation();
      if (name === "asc_get_current_metadata")
        return metadata(created, String(args.locale));
      throw new Error(`Unexpected MCP mutation ${name}`);
    });
    const createAppInfoLocalization = vi.fn(async () => ({
      id: "app-info-de",
      locale: "de-DE",
    }));
    const createVersionLocalization = vi.fn(async () => {
      created = true;
      return { id: "editable-de", locale: "de-DE" };
    });
    const creator: AsoConnectExactLocaleCreator = {
      createAppInfoLocalization,
      createVersionLocalization,
    };

    const result = await new AsoConnectClient(
      transport,
      undefined,
      () => new Date("2026-09-09T12:00:00Z"),
      creator,
    ).publishProposal(
      proposal,
      "com.example.spore",
      baseSnapshot,
      nativeReceipt,
    );

    expect(
      result.operations.filter((item) => item.operation === "created"),
    ).toEqual([
      {
        locale: "de-DE",
        target: "app_info",
        operation: "created",
        changedFields: ["name", "subtitle"],
      },
      {
        locale: "de-DE",
        target: "version",
        operation: "created",
        changedFields: ["keywords", "description", "promotionalText"],
      },
    ]);
    expect(createAppInfoLocalization).toHaveBeenCalledExactlyOnceWith({
      appInfoId: "app-info",
      locale: "de-DE",
      name: "Spore Tagebuch",
      subtitle: "Achtsame Routinen",
    });
    expect(createVersionLocalization).toHaveBeenCalledExactlyOnceWith({
      versionId: "editable-version",
      locale: "de-DE",
      keywords: "mikrodosierung,tagebuch",
      description: "Private Reflexion und achtsame Routinen.",
      promotionalText: "Neue gefuehrte Reflexionen",
    });
  });

  it("fails before mutation when exact locale creation is not configured", async () => {
    const transport = invoker(async (name, args) => {
      if (name === "validate_metadata") return validation();
      if (name === "asc_get_current_metadata")
        return metadata(false, String(args.locale));
      throw new Error(`Unexpected mutation ${name}`);
    });

    await expect(
      new AsoConnectClient(transport).publishProposal(
        proposal,
        "com.example.spore",
        baseSnapshot,
        nativeReceipt,
      ),
    ).rejects.toThrow("exact locale creator is not configured");
    expect(transport.callTool).toHaveBeenCalledTimes(4);
  });

  it("preflights every locale before the first create request", async () => {
    const twoLocaleProposal: StoreListingProposal = {
      ...proposal,
      targetContent: {
        ...proposal.targetContent,
        localizations: [
          ...proposal.targetContent.localizations,
          {
            ...proposal.targetContent.localizations[1]!,
            locale: "fr-FR",
            name: "Journal Spore",
          },
        ],
      },
    };
    twoLocaleProposal.targetContentSha256 = storeListingContentSha256(
      twoLocaleProposal.targetContent,
    );
    twoLocaleProposal.diff = [
      ...diffStoreListingContent(baseContent, twoLocaleProposal.targetContent),
    ];
    const transport = invoker(async (name, args) => {
      if (name === "validate_metadata") return validation();
      if (name === "asc_get_current_metadata") {
        const raw = metadata(false, String(args.locale));
        if (args.locale !== "fr-FR") return raw;
        return {
          ...raw,
          requestedLocale: "fr-FR",
          editableVersion: null,
          localizationIds: {
            ...raw.localizationIds,
            appInfoId: null,
          },
        };
      }
      throw new Error(`Unexpected mutation ${name}`);
    });
    const createAppInfoLocalization = vi.fn();
    const createVersionLocalization = vi.fn();

    await expect(
      new AsoConnectClient(transport, undefined, () => new Date(), {
        createAppInfoLocalization,
        createVersionLocalization,
      }).publishProposal(
        twoLocaleProposal,
        "com.example.spore",
        baseSnapshot,
        nativeReceipt,
      ),
    ).rejects.toThrow("resource identity differs");
    expect(createAppInfoLocalization).not.toHaveBeenCalled();
    expect(createVersionLocalization).not.toHaveBeenCalled();
  });

  it("uses official API create payloads without provider fallback URL fields", async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const fetchImplementation = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        requests.push({ url: String(input), init: init ?? {} });
        const body = JSON.parse(String(init?.body)) as {
          data: { attributes: { locale: string } };
        };
        return new Response(
          JSON.stringify({
            data: {
              id: requests.length === 1 ? "app-info-de" : "version-de",
              attributes: { locale: body.data.attributes.locale },
            },
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      },
    );
    const creator = createExactAppleLocaleCreator(
      await appleCredentials(),
      1_000,
      fetchImplementation,
    );

    await creator.createAppInfoLocalization({
      appInfoId: "app-info",
      locale: "de-DE",
      name: "Spore Tagebuch",
      subtitle: "Achtsame Routinen",
    });
    await creator.createVersionLocalization({
      versionId: "editable-version",
      locale: "de-DE",
      keywords: "mikrodosierung,tagebuch",
      description: "Beschreibung",
      whatsNew: "Fehlerbehebungen",
      promotionalText: "Neue Reflexionen",
    });

    expect(requests.map(({ url }) => url)).toEqual([
      "https://api.appstoreconnect.apple.com/v1/appInfoLocalizations",
      "https://api.appstoreconnect.apple.com/v1/appStoreVersionLocalizations",
    ]);
    const versionBody = JSON.parse(String(requests[1]?.init.body)) as {
      data: { attributes: Record<string, unknown> };
    };
    expect(versionBody.data.attributes).toEqual({
      locale: "de-DE",
      keywords: "mikrodosierung,tagebuch",
      description: "Beschreibung",
      whatsNew: "Fehlerbehebungen",
      promotionalText: "Neue Reflexionen",
    });
    expect(versionBody.data.attributes).not.toHaveProperty("supportUrl");
    expect(versionBody.data.attributes).not.toHaveProperty("marketingUrl");
  });

  it("classifies and bounds official API failures without retaining response content", async () => {
    const secretJson = await appleCredentials();
    const invoke = async (fetchImplementation: typeof fetch) =>
      createExactAppleLocaleCreator(
        secretJson,
        1_000,
        fetchImplementation,
      ).createVersionLocalization({
        versionId: "editable-version",
        locale: "de-DE",
        keywords: "tagebuch",
      });

    await expect(
      invoke(vi.fn(async () => new Response("denied", { status: 400 }))),
    ).rejects.toMatchObject({ kind: "provider", retryable: false });
    await expect(
      invoke(vi.fn(async () => new Response("busy", { status: 429 }))),
    ).rejects.toMatchObject({ kind: "unavailable", retryable: true });
    await expect(
      invoke(vi.fn(async () => new Response("down", { status: 503 }))),
    ).rejects.toMatchObject({ kind: "unavailable", retryable: true });
    await expect(
      invoke(
        vi.fn(
          async () =>
            new Response("x", {
              status: 201,
              headers: {
                "content-length": String(512 * 1_024 + 1),
              },
            }),
        ),
      ),
    ).rejects.toMatchObject({ kind: "contract", retryable: false });
    await expect(
      invoke(
        vi.fn(
          async () =>
            new Response("x".repeat(512 * 1_024 + 1), { status: 201 }),
        ),
      ),
    ).rejects.toMatchObject({ kind: "contract", retryable: false });
    await expect(
      invoke(vi.fn(async () => new Response("not-json", { status: 201 }))),
    ).rejects.toMatchObject({ kind: "contract", retryable: false });
    await expect(
      invoke(vi.fn(async () => new Response(null, { status: 201 }))),
    ).rejects.toMatchObject({ kind: "contract", retryable: false });
    await expect(
      invoke(
        vi.fn(
          async () =>
            new Response(JSON.stringify({ data: { id: "missing-locale" } }), {
              status: 201,
            }),
        ),
      ),
    ).rejects.toMatchObject({ kind: "contract", retryable: false });
    await expect(
      invoke(
        vi.fn(async () => {
          throw new DOMException("timed out", "TimeoutError");
        }),
      ),
    ).rejects.toMatchObject({ kind: "timeout", retryable: true });
  });

  it("marks partial locale creation for reconciliation", async () => {
    const transport = invoker(async (name, args) => {
      if (name === "validate_metadata") return validation();
      if (name === "asc_get_current_metadata")
        return metadata(false, String(args.locale));
      throw new Error(`Unexpected mutation ${name}`);
    });
    const creator: AsoConnectExactLocaleCreator = {
      createAppInfoLocalization: vi.fn(async () => ({
        id: "app-info-de",
        locale: "de-DE",
      })),
      createVersionLocalization: vi.fn(async () => {
        throw new Error("connection closed after dispatch");
      }),
    };

    await expect(
      new AsoConnectClient(
        transport,
        undefined,
        () => new Date(),
        creator,
      ).publishProposal(
        proposal,
        "com.example.spore",
        baseSnapshot,
        nativeReceipt,
      ),
    ).rejects.toMatchObject({
      kind: "reconciliation_required",
      retryable: false,
    });
  });
});
