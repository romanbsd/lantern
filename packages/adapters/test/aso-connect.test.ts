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
import { describe, expect, it, vi } from "vitest";
import {
  AsoConnectClient,
  createAsoConnectPublicationInvoker,
  AsoConnectError,
  extractAsoConnectToolResult,
  asoConnectAllowedToolNames,
  type AsoConnectInvoker,
} from "../src/aso-connect.js";
import {
  AppleMcpPublicationWriter,
  createAppleMcpPublicationScope,
} from "../src/apple-mcp-publication.js";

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
    defaultLocale: "en-US",
    localizations: [
      {
        locale: "en-US",
        name: "Spore",
        subtitle: "Mindful microdosing",
        shortDescription: null,
        fullDescription: "Private reflection and intentional routines.",
        promotionalText: null,
        keywords: ["microdose", "journal"],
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
      path: ["localizations", 0, "subtitle"],
      oldValue: "Journal",
      value: "Mindful microdosing",
    },
  ],
  evidenceIds: [EvidenceIdSchema.parse("44444444-4444-4444-8444-444444444444")],
  opportunityIds: [],
  status: "current",
  createdBy: "operator",
  createdAt: "2026-09-09T10:00:00Z",
};

const nativeReceipt = {
  app: { id: proposal.externalAppId },
  appInfo: { id: "app-info" },
  version: { id: "editable-version", attributes: { platform: "IOS" } },
  appInfoLocalizations: [
    { id: "app-info-locale", attributes: { locale: "en-US" } },
  ],
  versionLocalizations: [
    { id: "editable-locale", attributes: { locale: "en-US" } },
  ],
};
const baseContent = StoreListingContentSchema.parse({
  ...proposal.targetContent,
  localizations: proposal.targetContent.localizations.map((item) => ({
    ...item,
    subtitle: "Journal",
  })),
});
const baseInput = {
  platform: proposal.platform,
  externalAppId: proposal.externalAppId,
  sourceRevision: `apple-store-listings-v1:asc:${createHash("sha256").update(JSON.stringify(nativeReceipt)).digest("hex")}`,
  sourceUpdatedAt: null,
  content: baseContent,
};
const baseSnapshot = StoreListingSnapshotSchema.parse({
  ...baseInput,
  id: proposal.baseSnapshotId,
  applicationId: proposal.applicationId,
  version: 1,
  revisionSha256: storeListingRevisionSha256(baseInput),
  collectedAt: proposal.createdAt,
  createdAt: proposal.createdAt,
  createdBy: "operator",
  evidenceIds: proposal.evidenceIds,
});
proposal.baseRevisionSha256 = baseSnapshot.revisionSha256;
proposal.targetContentSha256 = storeListingContentSha256(
  proposal.targetContent,
);
proposal.diff = [
  ...diffStoreListingContent(baseContent, proposal.targetContent),
];

function invoker(callTool: AsoConnectInvoker["callTool"]): AsoConnectInvoker {
  return {
    listTools: vi.fn(async () =>
      asoConnectAllowedToolNames.map((name) => ({ name })),
    ),
    callTool: vi.fn(callTool),
  };
}

function writableMetadata(subtitle = "Journal") {
  return {
    app: {
      id: proposal.externalAppId,
      bundleId: "com.example.spore",
      primaryLocale: "en-US",
    },
    liveVersion: { id: "live-version" },
    editableVersion: { id: "editable-version" },
    requestedLocale: "en-US",
    localeStatus: {
      versionLocaleExists: true,
      editableLocaleExists: true,
      appInfoLocaleExists: true,
      existingVersionLocales: ["en-US"],
      existingEditableLocales: ["en-US"],
      existingAppInfoLocales: ["en-US"],
    },
    current: {
      name: "Spore",
      subtitle,
      keywords: "microdose,journal",
      description: "Private reflection and intentional routines.",
      whatsNew: null,
      promotionalText: null,
      supportUrl: null,
      marketingUrl: null,
    },
    editable: {
      keywords: "microdose,journal",
      description: "Private reflection and intentional routines.",
      whatsNew: null,
      promotionalText: null,
      supportUrl: null,
      marketingUrl: null,
    },
    localizationIds: {
      appInfo: "app-info-locale",
      appInfoId: "app-info",
      liveVersion: "live-locale",
      editableVersion: "editable-locale",
    },
  };
}

describe("AsoConnectClient", () => {
  const validPublication = {
    valid: true,
    errors: [],
    warnings: [],
    charCounts: {
      title: "5/30",
      subtitle: "19/30",
      keywords: "17/100",
      keywordsRemaining: 83,
    },
    keywordCount: 2,
  };
  it.each([false, true])(
    "routes approved updates through MCP while ASO remains read-only (lost response: %s)",
    async (lostResponse) => {
      let subtitle = "Journal";
      const reader = invoker(async (name) => {
        if (name === "validate_metadata") return validPublication;
        if (name === "asc_get_current_metadata")
          return writableMetadata(subtitle);
        throw new Error(`Read adapter must not mutate: ${name}`);
      });
      const raw = {
        callTool: vi.fn(async () => {
          subtitle = "Mindful microdosing";
          if (lostResponse)
            throw new Error("provider applied update but response was lost");
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({
                  data: {
                    id: "app-info-locale",
                    type: "appInfoLocalizations",
                    attributes: { locale: "en-US" },
                  },
                }),
              },
            ],
          };
        }),
      };
      const scope = createAppleMcpPublicationScope({
        applicationId: proposal.applicationId,
        bundleId: "com.example.spore",
        appId: proposal.externalAppId,
        nativeReceipt,
        locales: ["en-US"],
      });
      const writer = new AppleMcpPublicationWriter(raw, scope);
      const client = new AsoConnectClient(
        createAsoConnectPublicationInvoker(reader, writer),
      );
      const result = client.publishProposal(
        proposal,
        "com.example.spore",
        baseSnapshot,
        nativeReceipt,
      );
      if (lostResponse)
        await expect(result).rejects.toMatchObject({
          kind: "reconciliation_required",
          retryable: false,
        });
      else
        await expect(result).resolves.toMatchObject({
          kind: "metadata_publication",
          resultingMetadata: [{ current: { subtitle: "Mindful microdosing" } }],
        });
      expect(raw.callTool).toHaveBeenCalledExactlyOnceWith(
        "appInfoLocalizations_updateInstance",
        {
          id: "app-info-locale",
          data: {
            id: "app-info-locale",
            type: "appInfoLocalizations",
            attributes: { subtitle: "Mindful microdosing" },
          },
        },
      );
      expect(
        vi
          .mocked(reader.callTool)
          .mock.calls.every(
            ([name]) =>
              name === "validate_metadata" ||
              name === "asc_get_current_metadata",
          ),
      ).toBe(true);
    },
  );
  it.each([
    [
      "app",
      (raw: ReturnType<typeof writableMetadata>) => ({
        ...raw,
        app: { ...raw.app, id: "999999999" },
      }),
    ],
    [
      "bundle",
      (raw: ReturnType<typeof writableMetadata>) => ({
        ...raw,
        app: { ...raw.app, bundleId: "other.bundle" },
      }),
    ],
    [
      "version",
      (raw: ReturnType<typeof writableMetadata>) => ({
        ...raw,
        editableVersion: { id: "new-draft" },
      }),
    ],
    [
      "app info",
      (raw: ReturnType<typeof writableMetadata>) => ({
        ...raw,
        localizationIds: { ...raw.localizationIds, appInfoId: "new-info" },
      }),
    ],
    [
      "app info locale",
      (raw: ReturnType<typeof writableMetadata>) => ({
        ...raw,
        localizationIds: { ...raw.localizationIds, appInfo: "new-info-locale" },
      }),
    ],
    [
      "version locale",
      (raw: ReturnType<typeof writableMetadata>) => ({
        ...raw,
        localizationIds: {
          ...raw.localizationIds,
          editableVersion: "new-version-locale",
        },
      }),
    ],
    [
      "extra locale",
      (raw: ReturnType<typeof writableMetadata>) => ({
        ...raw,
        localeStatus: {
          ...raw.localeStatus,
          existingEditableLocales: ["en-US", "fr-FR"],
        },
      }),
    ],
    [
      "name",
      (raw: ReturnType<typeof writableMetadata>) => ({
        ...raw,
        current: { ...raw.current, name: "Independent name" },
      }),
    ],
  ] as const)(
    "refuses drift in %s before any mutation",
    async (_name, change) => {
      const transport = invoker(async (name) =>
        name === "validate_metadata"
          ? validPublication
          : change(writableMetadata()),
      );
      await expect(
        new AsoConnectClient(transport).publishProposal(
          proposal,
          "com.example.spore",
          baseSnapshot,
          nativeReceipt,
        ),
      ).rejects.toMatchObject({ kind: "contract", retryable: false });
      expect(
        vi
          .mocked(transport.callTool)
          .mock.calls.some(([name]) => name.startsWith("asc_update_")),
      ).toBe(false);
    },
  );

  it("refuses a changed native receipt before using MCP", async () => {
    const transport = invoker(async () => {
      throw new Error("must not dispatch");
    });
    await expect(
      new AsoConnectClient(transport).publishProposal(
        proposal,
        "com.example.spore",
        baseSnapshot,
        {
          ...nativeReceipt,
          version: { id: "different", attributes: { platform: "IOS" } },
        },
      ),
    ).rejects.toMatchObject({ kind: "contract", retryable: false });
    expect(transport.callTool).not.toHaveBeenCalled();
  });

  it.each(["identity", "membership", "unmodified description"])(
    "requires reconciliation for postwrite %s drift",
    async (failure) => {
      let reads = 0;
      const transport = invoker(async (name) => {
        if (name === "validate_metadata") return validPublication;
        if (name !== "asc_get_current_metadata")
          return { id: "app-info-locale", locale: "en-US" };
        reads += 1;
        const raw = writableMetadata(
          reads === 1 ? "Journal" : "Mindful microdosing",
        );
        if (reads === 1) return raw;
        if (failure === "identity")
          return { ...raw, editableVersion: { id: "new-draft" } };
        if (failure === "membership")
          return {
            ...raw,
            localeStatus: {
              ...raw.localeStatus,
              existingEditableLocales: ["en-US", "fr-FR"],
            },
          };
        return {
          ...raw,
          editable: {
            ...raw.editable,
            description: "Unconfirmed changed text",
          },
        };
      });
      await expect(
        new AsoConnectClient(transport).publishProposal(
          proposal,
          "com.example.spore",
          baseSnapshot,
          nativeReceipt,
        ),
      ).rejects.toMatchObject({
        kind: "reconciliation_required",
        retryable: false,
      });
      expect(
        vi
          .mocked(transport.callTool)
          .mock.calls.filter(([name]) => name.startsWith("asc_update_")),
      ).toHaveLength(1);
    },
  );

  it("refuses unsupported short description hidden in whole-locale creation", async () => {
    const targetContent = StoreListingContentSchema.parse({
      ...proposal.targetContent,
      localizations: [
        ...proposal.targetContent.localizations,
        {
          ...proposal.targetContent.localizations[0]!,
          locale: "fr-FR",
          shortDescription: "Play only",
        },
      ],
    });
    const unsupported: StoreListingProposal = {
      ...proposal,
      targetContent,
      targetContentSha256: storeListingContentSha256(targetContent),
      diff: [...diffStoreListingContent(baseContent, targetContent)],
    };
    const transport = invoker(async () => {
      throw new Error("must not dispatch");
    });
    await expect(
      new AsoConnectClient(transport).publishProposal(
        unsupported,
        "com.example.spore",
        baseSnapshot,
        nativeReceipt,
      ),
    ).rejects.toMatchObject({ kind: "configuration", retryable: false });
    expect(transport.callTool).not.toHaveBeenCalled();
  });

  it("creates only an approved new locale under the bound native parents", async () => {
    const targetContent = StoreListingContentSchema.parse({
      ...proposal.targetContent,
      localizations: [
        ...proposal.targetContent.localizations,
        { ...proposal.targetContent.localizations[0]!, locale: "fr-FR" },
      ],
    });
    const approved: StoreListingProposal = {
      ...proposal,
      targetContent,
      targetContentSha256: storeListingContentSha256(targetContent),
      diff: [...diffStoreListingContent(baseContent, targetContent)],
    };
    let subtitle = "Journal",
      appInfoCreated = false,
      versionCreated = false;
    const createAppInfoLocalization = vi.fn(async () => {
      appInfoCreated = true;
      return { id: "info-fr", locale: "fr-FR" };
    });
    const createVersionLocalization = vi.fn(async () => {
      versionCreated = true;
      return { id: "version-fr", locale: "fr-FR" };
    });
    const transport = invoker(async (name, args) => {
      if (name === "validate_metadata") return validPublication;
      if (name === "asc_update_app_info_localization") {
        subtitle = "Mindful microdosing";
        return { id: "app-info-locale", locale: "en-US" };
      }
      if (name !== "asc_get_current_metadata")
        throw new Error(`Unexpected mutation ${name}`);
      const raw = writableMetadata(
        args.locale === "en-US" ? subtitle : "Mindful microdosing",
      );
      const french = args.locale === "fr-FR";
      return {
        ...raw,
        requestedLocale: args.locale,
        localeStatus: {
          ...raw.localeStatus,
          appInfoLocaleExists: !french || appInfoCreated,
          editableLocaleExists: !french || versionCreated,
          versionLocaleExists: !french,
          existingAppInfoLocales: appInfoCreated
            ? ["en-US", "fr-FR"]
            : ["en-US"],
          existingEditableLocales: versionCreated
            ? ["en-US", "fr-FR"]
            : ["en-US"],
        },
        editable: french && !versionCreated ? null : raw.editable,
        localizationIds: {
          ...raw.localizationIds,
          appInfo: french
            ? appInfoCreated
              ? "info-fr"
              : null
            : raw.localizationIds.appInfo,
          editableVersion: french
            ? versionCreated
              ? "version-fr"
              : null
            : raw.localizationIds.editableVersion,
          liveVersion: french ? null : raw.localizationIds.liveVersion,
        },
      };
    });
    const result = await new AsoConnectClient(transport, undefined, undefined, {
      createAppInfoLocalization,
      createVersionLocalization,
    }).publishProposal(
      approved,
      "com.example.spore",
      baseSnapshot,
      nativeReceipt,
    );
    expect(createAppInfoLocalization).toHaveBeenCalledExactlyOnceWith({
      appInfoId: "app-info",
      locale: "fr-FR",
      name: "Spore",
      subtitle: "Mindful microdosing",
    });
    expect(createVersionLocalization).toHaveBeenCalledExactlyOnceWith({
      versionId: "editable-version",
      locale: "fr-FR",
      keywords: "microdose,journal",
      description: "Private reflection and intentional routines.",
    });
    expect(
      result.operations.filter((item) => item.operation === "created"),
    ).toHaveLength(2);
  });

  it("sends approved canonical keyword-array changes as the MCP comma-separated string", async () => {
    const targetContent = StoreListingContentSchema.parse({
      ...baseContent,
      localizations: [
        { ...baseContent.localizations[0]!, keywords: ["new", "terms"] },
      ],
    });
    const approved: StoreListingProposal = {
      ...proposal,
      targetContent,
      targetContentSha256: storeListingContentSha256(targetContent),
      diff: [...diffStoreListingContent(baseContent, targetContent)],
    };
    let updated = false;
    const transport = invoker(async (name, args) => {
      if (name === "validate_metadata") return validPublication;
      if (name === "asc_update_version_localization") {
        expect(args).toEqual({
          localizationId: "editable-locale",
          bundleId: "com.example.spore",
          source: "lantern",
          keywords: "new,terms",
        });
        updated = true;
        return { id: "editable-locale", locale: "en-US" };
      }
      if (name !== "asc_get_current_metadata")
        throw new Error(`Unexpected mutation ${name}`);
      const raw = writableMetadata();
      return {
        ...raw,
        editable: {
          ...raw.editable,
          keywords: updated ? "new,terms" : "microdose,journal",
        },
      };
    });
    await expect(
      new AsoConnectClient(transport).publishProposal(
        approved,
        "com.example.spore",
        baseSnapshot,
        nativeReceipt,
      ),
    ).resolves.toMatchObject({
      operations: expect.arrayContaining([
        {
          locale: "en-US",
          target: "version",
          operation: "updated",
          changedFields: ["keywords"],
        },
      ]),
    });
  });

  it("preflights a later locale before dispatching earlier mutations", async () => {
    const targetContent = StoreListingContentSchema.parse({
      ...proposal.targetContent,
      localizations: [
        ...proposal.targetContent.localizations,
        { ...proposal.targetContent.localizations[0]!, locale: "fr-FR" },
      ],
    });
    const approved: StoreListingProposal = {
      ...proposal,
      targetContent,
      targetContentSha256: storeListingContentSha256(targetContent),
      diff: [...diffStoreListingContent(baseContent, targetContent)],
    };
    const transport = invoker(async (name, args) => {
      if (name === "validate_metadata") return validPublication;
      const raw = writableMetadata();
      return {
        ...raw,
        requestedLocale: args.locale,
        localizationIds: {
          ...raw.localizationIds,
          appInfoId: args.locale === "fr-FR" ? "unapproved-parent" : "app-info",
        },
      };
    });
    await expect(
      new AsoConnectClient(transport).publishProposal(
        approved,
        "com.example.spore",
        baseSnapshot,
        nativeReceipt,
      ),
    ).rejects.toMatchObject({ kind: "contract", retryable: false });
    expect(transport.callTool).toHaveBeenCalledWith(
      "asc_get_current_metadata",
      { bundleId: "com.example.spore", locale: "fr-FR" },
    );
    expect(
      vi
        .mocked(transport.callTool)
        .mock.calls.some(([name]) => name.startsWith("asc_update_")),
    ).toBe(false);
  });

  it("refuses comma-containing keyword items before provider use", async () => {
    const targetContent = StoreListingContentSchema.parse({
      ...baseContent,
      localizations: [
        { ...baseContent.localizations[0]!, keywords: ["microdose,journal"] },
      ],
    });
    const approved: StoreListingProposal = {
      ...proposal,
      targetContent,
      targetContentSha256: storeListingContentSha256(targetContent),
      diff: [...diffStoreListingContent(baseContent, targetContent)],
    };
    const transport = invoker(async () => {
      throw new Error("must not dispatch");
    });
    await expect(
      new AsoConnectClient(transport).publishProposal(
        approved,
        "com.example.spore",
        baseSnapshot,
        nativeReceipt,
      ),
    ).rejects.toThrow("cannot contain commas");
    expect(transport.callTool).not.toHaveBeenCalled();
  });

  it("consumes schema-normalized defaults before publication checks", async () => {
    const raw = structuredClone(proposal);
    Reflect.deleteProperty(
      raw.targetContent.localizations[0]!,
      "shortDescription",
    );
    const transport = invoker(async (name) =>
      name === "validate_metadata"
        ? validPublication
        : writableMetadata("Mindful microdosing"),
    );
    const result = await new AsoConnectClient(transport).publishProposal(
      raw,
      "com.example.spore",
      baseSnapshot,
      nativeReceipt,
    );
    expect(
      result.operations.every((item) => item.operation === "unchanged"),
    ).toBe(true);
    expect(
      vi
        .mocked(transport.callTool)
        .mock.calls.some(([name]) => name.startsWith("asc_update_")),
    ).toBe(false);
  });

  it("refuses subtitle-only approval when editable description drifted", async () => {
    const callTool = vi.fn(async (name: string) => {
      if (name === "validate_metadata")
        return {
          valid: true,
          errors: [],
          warnings: [],
          charCounts: {
            title: "5/30",
            subtitle: "19/30",
            keywords: "17/100",
            keywordsRemaining: 83,
          },
          keywordCount: 2,
        };
      if (name === "asc_get_current_metadata") {
        const raw = writableMetadata();
        return {
          ...raw,
          editable: {
            ...raw.editable,
            description: "Independent operator description",
          },
        };
      }
      return { id: "app-info-locale", locale: "en-US" };
    });
    await expect(
      new AsoConnectClient(invoker(callTool)).publishProposal(
        proposal,
        "com.example.spore",
        baseSnapshot,
        nativeReceipt,
      ),
    ).rejects.toMatchObject({ kind: "contract", retryable: false });
    expect(
      callTool.mock.calls.some(([name]) => name.startsWith("asc_update_")),
    ).toBe(false);
  });
  it("validates every canonical proposal localization through the sole validation tool", async () => {
    const transport = invoker(async () => ({
      valid: true,
      errors: [],
      warnings: ["Review keyword redundancy"],
      charCounts: {
        title: "5/30",
        subtitle: "19/30",
        keywords: "17/100",
        keywordsRemaining: 83,
      },
      keywordCount: 2,
    }));
    const result = await new AsoConnectClient(
      transport,
      undefined,
      () => new Date("2026-09-09T10:05:00Z"),
    ).validateProposal(proposal);

    expect(transport.callTool).toHaveBeenCalledExactlyOnceWith(
      "validate_metadata",
      {
        title: "Spore",
        subtitle: "Mindful microdosing",
        keywords: "microdose,journal",
      },
    );
    expect(result).toMatchObject({
      kind: "metadata_validation",
      proposalId: proposal.id,
      proposalContentSha256: proposal.targetContentSha256,
      valid: true,
      localizations: [
        {
          locale: "en-US",
          characterCounts: { title: 5, keywordsRemaining: 83 },
        },
      ],
    });
  });

  it("aggregates invalid localizations and supports empty optional metadata", async () => {
    const localizedProposal: StoreListingProposal = {
      ...proposal,
      targetContent: {
        ...proposal.targetContent,
        localizations: [
          proposal.targetContent.localizations[0]!,
          {
            ...proposal.targetContent.localizations[0]!,
            locale: "de-DE",
            subtitle: null,
            keywords: [],
          },
        ],
      },
    };
    const transport = invoker(async (_name, args) => ({
      valid: args.title === "Spore" && args.subtitle !== "",
      errors: args.subtitle === "" ? ["Subtitle is empty"] : [],
      warnings: [],
      charCounts: {
        title: "5/30",
        subtitle: args.subtitle === "" ? "0/30" : "19/30",
        keywords: args.keywords === "" ? "0/100" : "17/100",
        keywordsRemaining: args.keywords === "" ? 100 : 83,
      },
      keywordCount: args.keywords === "" ? 0 : 2,
    }));
    await expect(
      new AsoConnectClient(transport).validateProposal(localizedProposal),
    ).resolves.toMatchObject({
      valid: false,
      localizations: [
        { locale: "en-US", valid: true },
        {
          locale: "de-DE",
          valid: false,
          characterCounts: { subtitle: 0, keywords: 0 },
        },
      ],
    });
    expect(transport.callTool).toHaveBeenCalledTimes(2);
  });

  it("normalizes exact current and editable metadata without provider-local history", async () => {
    const transport = invoker(async () => ({
      app: {
        id: "provider-id",
        bundleId: "com.example.spore",
        primaryLocale: "en-US",
      },
      requestedLocale: "en-US",
      localeStatus: {
        versionLocaleExists: true,
        editableLocaleExists: true,
        appInfoLocaleExists: true,
        existingVersionLocales: ["en-US"],
        existingEditableLocales: ["en-US"],
        existingAppInfoLocales: ["en-US"],
        note: "provider prose is not retained",
      },
      current: {
        name: "Spore",
        subtitle: "Mindful microdosing",
        keywords: "microdose, journal",
        description: "Description",
        whatsNew: "Bug fixes",
        promotionalText: null,
        supportUrl: "https://example.com/support",
        marketingUrl: null,
      },
      editable: {
        keywords: "microdose,reflection",
        description: "Next description",
        whatsNew: null,
        promotionalText: null,
        supportUrl: "https://example.com/support",
        marketingUrl: null,
      },
      localizationIds: { appInfo: "not-retained" },
    }));
    const result = await new AsoConnectClient(
      transport,
      undefined,
      () => new Date("2026-09-09T10:05:00Z"),
    ).getCurrentMetadata("com.example.spore", "en-US");

    expect(transport.callTool).toHaveBeenCalledExactlyOnceWith(
      "asc_get_current_metadata",
      {
        bundleId: "com.example.spore",
        locale: "en-US",
      },
    );
    expect(result).toMatchObject({
      kind: "current_metadata",
      current: {
        name: "Spore",
        keywords: ["microdose", "journal"],
        releaseNotes: "Bug fixes",
      },
      editable: { keywords: ["microdose", "reflection"] },
    });
    const officialCanonical = StoreListingContentSchema.parse({
      defaultLocale: "en-US",
      localizations: [
        {
          locale: "en-US",
          name: "Spore",
          subtitle: "Mindful microdosing",
          shortDescription: null,
          fullDescription: "Description",
          promotionalText: null,
          keywords: ["microdose", "journal"],
          releaseNotes: "Bug fixes",
        },
      ],
    });
    expect(result.current).toMatchObject({
      name: officialCanonical.localizations[0]?.name,
      subtitle: officialCanonical.localizations[0]?.subtitle,
      keywords: officialCanonical.localizations[0]?.keywords,
      description: officialCanonical.localizations[0]?.fullDescription,
      releaseNotes: officialCanonical.localizations[0]?.releaseNotes,
    });
    expect(result).not.toHaveProperty("localizationIds");
  });

  it("discards upstream fallback metadata when the requested locale is absent", async () => {
    const transport = invoker(async () => ({
      app: { bundleId: "com.example.spore", primaryLocale: "en-US" },
      requestedLocale: "de-DE",
      localeStatus: {
        versionLocaleExists: false,
        editableLocaleExists: false,
        appInfoLocaleExists: false,
        existingVersionLocales: ["en-US"],
        existingEditableLocales: [],
        existingAppInfoLocales: ["en-US"],
      },
      current: { name: "Fallback English", keywords: "fallback" },
      editable: null,
    }));
    await expect(
      new AsoConnectClient(transport).getCurrentMetadata(
        "com.example.spore",
        "de-DE",
      ),
    ).resolves.toMatchObject({ current: null, editable: null });
  });

  it("retains only the exact half of partially available locale metadata", async () => {
    const base = {
      app: { bundleId: "com.example.spore", primaryLocale: null },
      requestedLocale: "fr-FR",
      current: {
        name: "Fallback name",
        subtitle: "Fallback subtitle",
        keywords: "exact,keywords",
        description: "Exact version description",
      },
      editable: null,
    };
    const versionOnly = invoker(async () => ({
      ...base,
      localeStatus: {
        versionLocaleExists: true,
        editableLocaleExists: false,
        appInfoLocaleExists: false,
        existingVersionLocales: ["fr-FR"],
        existingEditableLocales: [],
        existingAppInfoLocales: ["en-US"],
      },
    }));
    await expect(
      new AsoConnectClient(versionOnly).getCurrentMetadata(
        "com.example.spore",
        "fr-FR",
      ),
    ).resolves.toMatchObject({
      primaryLocale: null,
      current: {
        name: null,
        subtitle: null,
        keywords: ["exact", "keywords"],
        description: "Exact version description",
      },
    });

    const appInfoOnly = invoker(async () => ({
      ...base,
      localeStatus: {
        versionLocaleExists: false,
        editableLocaleExists: false,
        appInfoLocaleExists: true,
        existingVersionLocales: ["en-US"],
        existingEditableLocales: [],
        existingAppInfoLocales: ["fr-FR"],
      },
    }));
    await expect(
      new AsoConnectClient(appInfoOnly).getCurrentMetadata(
        "com.example.spore",
        "fr-FR",
      ),
    ).resolves.toMatchObject({
      current: {
        name: "Fallback name",
        subtitle: "Fallback subtitle",
        keywords: [],
        description: null,
      },
    });
  });

  it("rejects response scope mismatches and invalid provider contracts", async () => {
    const mismatch = invoker(async () => ({
      app: { bundleId: "com.example.other", primaryLocale: "en-US" },
      requestedLocale: "en-US",
      localeStatus: {
        versionLocaleExists: false,
        editableLocaleExists: false,
        appInfoLocaleExists: false,
        existingVersionLocales: [],
        existingEditableLocales: [],
        existingAppInfoLocales: [],
      },
      current: {},
      editable: null,
    }));
    await expect(
      new AsoConnectClient(mismatch).getCurrentMetadata(
        "com.example.spore",
        "en-US",
      ),
    ).rejects.toMatchObject({ kind: "contract", retryable: false });

    const localeMismatch = invoker(async () => ({
      app: { bundleId: "com.example.spore", primaryLocale: "en-US" },
      requestedLocale: "de-DE",
      localeStatus: {
        versionLocaleExists: false,
        editableLocaleExists: false,
        appInfoLocaleExists: false,
        existingVersionLocales: [],
        existingEditableLocales: [],
        existingAppInfoLocales: [],
      },
      current: {},
      editable: null,
    }));
    await expect(
      new AsoConnectClient(localeMismatch).getCurrentMetadata(
        "com.example.spore",
        "en-US",
      ),
    ).rejects.toMatchObject({ kind: "contract", retryable: false });

    const invalid = invoker(async () => ({
      valid: true,
      errors: [],
      warnings: [],
      charCounts: {
        title: "bad",
        subtitle: "0/30",
        keywords: "0/100",
        keywordsRemaining: 100,
      },
      keywordCount: 0,
    }));
    await expect(
      new AsoConnectClient(invalid).validateProposal(proposal),
    ).rejects.toMatchObject({ kind: "contract", retryable: false });
  });

  it("fails closed when the pinned server tool surface is incomplete", async () => {
    const transport = invoker(async () => ({}));
    transport.listTools = vi.fn(async () => [{ name: "validate_metadata" }]);
    await expect(
      new AsoConnectClient(transport).verify(),
    ).rejects.toMatchObject({ kind: "configuration", retryable: false });
    expect(transport.callTool).not.toHaveBeenCalled();
  });

  it("accepts the exact reviewed tool surface", async () => {
    const transport = invoker(async () => ({}));
    await expect(
      new AsoConnectClient(transport).verify(),
    ).resolves.toBeUndefined();
  });

  it.each([
    [new Error("request timed out"), "timeout", true],
    [new Error("spawn failed"), "unavailable", true],
    [new (class extends Error {})(), "unavailable", true],
  ])(
    "classifies transport failures without exposing provider details",
    async (failure, kind, retryable) => {
      const transport = invoker(async () => {
        throw failure;
      });
      await expect(
        new AsoConnectClient(transport).validateProposal(proposal),
      ).rejects.toMatchObject({ kind, retryable });
    },
  );

  it("preserves already-classified adapter failures", async () => {
    const classified = new AsoConnectError("classified", "provider", false);
    const transport = invoker(async () => {
      throw classified;
    });
    await expect(
      new AsoConnectClient(transport).validateProposal(proposal),
    ).rejects.toBe(classified);
  });

  it("rejects provider failures and malformed JSON", () => {
    expect(() =>
      extractAsoConnectToolResult({
        isError: true,
        content: [{ type: "text", text: "secret provider detail" }],
      }),
    ).toThrow("ASO Connect tool reported a failure");
    expect(() =>
      extractAsoConnectToolResult({ isError: true, content: [] }),
    ).toThrow("without diagnostic content");
    expect(() =>
      extractAsoConnectToolResult({
        content: [{ type: "text", text: "not-json" }],
      }),
    ).toThrow("invalid JSON");
    expect(
      extractAsoConnectToolResult({
        structuredContent: { ok: true },
        content: [],
      }),
    ).toEqual({ ok: true });
    expect(() => extractAsoConnectToolResult({ content: [] })).toThrow(
      "one JSON text block",
    );
    expect(() =>
      extractAsoConnectToolResult({
        content: [
          { type: "text", text: "{}" },
          { type: "text", text: "{}" },
        ],
      }),
    ).toThrow("one JSON text block");
    expect(
      extractAsoConnectToolResult({
        content: [{ type: "text", text: JSON.stringify({ ok: true }) }],
      }),
    ).toEqual({ ok: true });
    expect(() =>
      extractAsoConnectToolResult({
        content: [
          {
            type: "text",
            text: JSON.stringify({ value: "x".repeat(600_000) }),
          },
        ],
      }),
    ).toThrow("byte limit");
  });

  it("preflights all fields, updates only drift, and verifies resulting state", async () => {
    let metadataReads = 0;
    const transport = invoker(async (name) => {
      if (name === "validate_metadata") {
        return {
          valid: true,
          errors: [],
          warnings: [],
          charCounts: {
            title: "5/30",
            subtitle: "19/30",
            keywords: "17/100",
            keywordsRemaining: 83,
          },
          keywordCount: 2,
        };
      }
      if (name === "asc_get_current_metadata") {
        metadataReads += 1;
        return writableMetadata(
          metadataReads === 1 ? "Journal" : "Mindful microdosing",
        );
      }
      if (name === "asc_update_app_info_localization") {
        return {
          id: "app-info-locale",
          locale: "en-US",
          subtitle: "Mindful microdosing",
        };
      }
      throw new Error(`Unexpected tool ${name}`);
    });

    await expect(
      new AsoConnectClient(
        transport,
        undefined,
        () => new Date("2026-09-09T12:00:00Z"),
      ).publishProposal(
        proposal,
        "com.example.spore",
        baseSnapshot,
        nativeReceipt,
      ),
    ).resolves.toMatchObject({
      kind: "metadata_publication",
      proposalId: proposal.id,
      operations: [
        {
          locale: "en-US",
          target: "app_info",
          operation: "updated",
          changedFields: ["subtitle"],
        },
        {
          locale: "en-US",
          target: "version",
          operation: "unchanged",
          changedFields: [],
        },
      ],
    });
    expect(transport.callTool).toHaveBeenCalledWith(
      "asc_update_app_info_localization",
      {
        localizationId: "app-info-locale",
        bundleId: "com.example.spore",
        source: "lantern",
        subtitle: "Mindful microdosing",
      },
    );
  });

  it("replays as a no-op when the approved state already exists", async () => {
    const transport = invoker(async (name) => {
      if (name === "validate_metadata") {
        return {
          valid: true,
          errors: [],
          warnings: [],
          charCounts: {
            title: "5/30",
            subtitle: "19/30",
            keywords: "17/100",
            keywordsRemaining: 83,
          },
          keywordCount: 2,
        };
      }
      if (name === "asc_get_current_metadata") {
        return writableMetadata("Mindful microdosing");
      }
      throw new Error(`Mutation must not be replayed: ${name}`);
    });

    const result = await new AsoConnectClient(transport).publishProposal(
      proposal,
      "com.example.spore",
      baseSnapshot,
      nativeReceipt,
    );
    expect(
      result.operations.every(({ operation }) => operation === "unchanged"),
    ).toBe(true);
    expect(transport.callTool).not.toHaveBeenCalledWith(
      "asc_update_app_info_localization",
      expect.anything(),
    );
  });

  it("refuses unsupported or unstaged locale mutations before writing", async () => {
    const unsupported = {
      ...proposal,
      diff: [
        {
          type: "CHANGE" as const,
          path: ["screenshots", 0, "assetId"],
          oldValue: "old",
          value: "new",
        },
      ],
    };
    const neverCalled = invoker(async () => {
      throw new Error("not called");
    });
    await expect(
      new AsoConnectClient(neverCalled).publishProposal(
        unsupported,
        "com.example.spore",
        baseSnapshot,
        nativeReceipt,
      ),
    ).rejects.toMatchObject({ kind: "contract", retryable: false });
    expect(neverCalled.callTool).not.toHaveBeenCalled();

    const versionChange: StoreListingProposal = {
      ...proposal,
      targetContent: {
        ...proposal.targetContent,
        localizations: [
          {
            ...proposal.targetContent.localizations[0]!,
            keywords: ["new-keyword"],
          },
        ],
      },
      diff: [
        {
          type: "CHANGE" as const,
          path: ["localizations", 0, "keywords"],
          oldValue: ["microdose", "journal"],
          value: ["new-keyword"],
        },
      ],
    };
    versionChange.targetContentSha256 = storeListingContentSha256(
      versionChange.targetContent,
    );
    versionChange.diff = [
      ...diffStoreListingContent(baseContent, versionChange.targetContent),
    ];
    const noEditable = invoker(async (name) => {
      if (name === "validate_metadata") {
        return {
          valid: true,
          errors: [],
          warnings: [],
          charCounts: {
            title: "5/30",
            subtitle: "19/30",
            keywords: "11/100",
            keywordsRemaining: 89,
          },
          keywordCount: 1,
        };
      }
      const raw = writableMetadata("Mindful microdosing");
      return {
        ...raw,
        editableVersion: null,
        editable: null,
        localeStatus: {
          ...raw.localeStatus,
          editableLocaleExists: false,
          existingEditableLocales: [],
        },
        localizationIds: { ...raw.localizationIds, editableVersion: null },
      };
    });
    await expect(
      new AsoConnectClient(noEditable).publishProposal(
        versionChange,
        "com.example.spore",
        baseSnapshot,
        nativeReceipt,
      ),
    ).rejects.toThrow("resource identity differs");
    expect(noEditable.callTool).not.toHaveBeenCalledWith(
      "asc_update_version_localization",
      expect.anything(),
    );
  });

  it("requires reconciliation when a dispatched mutation or readback is uncertain", async () => {
    const transport = invoker(async (name) => {
      if (name === "validate_metadata") {
        return {
          valid: true,
          errors: [],
          warnings: [],
          charCounts: {
            title: "5/30",
            subtitle: "19/30",
            keywords: "17/100",
            keywordsRemaining: 83,
          },
          keywordCount: 2,
        };
      }
      if (name === "asc_get_current_metadata") return writableMetadata();
      throw new Error("connection closed after dispatch");
    });
    await expect(
      new AsoConnectClient(transport).publishProposal(
        proposal,
        "com.example.spore",
        baseSnapshot,
        nativeReceipt,
      ),
    ).rejects.toMatchObject({
      kind: "reconciliation_required",
      retryable: false,
    });

    let reads = 0;
    const staleReadback = invoker(async (name) => {
      if (name === "validate_metadata") {
        return {
          valid: true,
          errors: [],
          warnings: [],
          charCounts: {
            title: "5/30",
            subtitle: "19/30",
            keywords: "17/100",
            keywordsRemaining: 83,
          },
          keywordCount: 2,
        };
      }
      if (name === "asc_get_current_metadata") {
        reads += 1;
        return writableMetadata();
      }
      return { id: "app-info-locale", locale: "en-US" };
    });
    await expect(
      new AsoConnectClient(staleReadback).publishProposal(
        proposal,
        "com.example.spore",
        baseSnapshot,
        nativeReceipt,
      ),
    ).rejects.toMatchObject({ kind: "reconciliation_required" });
    expect(reads).toBe(2);
  });
});
