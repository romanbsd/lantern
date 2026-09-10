import { describe, expect, it, vi } from "vitest";
import { googlePlayMcpOpenTestingMethods } from "@lantern/contracts";
import {
  GooglePlayMcpListingCollector,
  type GooglePlayMcpInvoker,
} from "../src/google-play-mcp.js";

const input = {
  packageName: "com.example.spore",
  artifactId: "99999999-9999-4999-8999-999999999999",
  artifactSha256: "a".repeat(64),
  versionCode: 240,
  track: "beta",
  releaseName: "Spore 2.4.0",
  releaseNotes: [
    { language: "en-US", text: "Improved reminders and reliability." },
  ],
  changesInReviewBehavior: "ERROR_IF_IN_REVIEW" as const,
};

const promotedTrack = {
  track: "beta",
  releases: [
    {
      name: input.releaseName,
      status: "completed",
      versionCodes: ["240"],
      releaseNotes: input.releaseNotes,
    },
  ],
};

function invoker(
  callTool: GooglePlayMcpInvoker["callTool"],
): GooglePlayMcpInvoker {
  return {
    listTools: vi.fn(async () =>
      googlePlayMcpOpenTestingMethods.map((name) => ({ name })),
    ),
    callTool,
  };
}

describe("GooglePlayMcpListingCollector.promoteBundleToOpenTesting", () => {
  it("preflights, previews, commits, and freshly reconciles exact intent", async () => {
    let insertCount = 0;
    let updated = false;
    const callTool = vi.fn(async (name: string) => {
      if (name === "edits_insert")
        return { id: `edit-${String(++insertCount)}` };
      if (name === "edits_bundles_list") {
        return { bundles: [{ versionCode: 240 }] };
      }
      if (name === "edits_tracks_get") {
        return updated ? promotedTrack : { track: "beta", releases: [] };
      }
      if (name === "edits_tracks_update") updated = true;
      return {};
    });

    await expect(
      new GooglePlayMcpListingCollector(
        invoker(callTool),
      ).promoteBundleToOpenTesting(input),
    ).resolves.toMatchObject({
      kind: "open_testing_promotion",
      versionCode: 240,
      track: "beta",
      lifecycleState: "in_review",
      reconciled: true,
    });

    expect(callTool).toHaveBeenCalledWith(
      "edits_tracks_update",
      expect.objectContaining({
        editId: "edit-1",
        body: promotedTrack,
      }),
    );
    expect(callTool).toHaveBeenCalledWith("edits_commit", {
      packageName: input.packageName,
      editId: "edit-1",
      changesInReviewBehavior: "ERROR_IF_IN_REVIEW",
      changesNotSentForReview: false,
    });
    expect(callTool).toHaveBeenCalledWith("edits_delete", {
      packageName: input.packageName,
      editId: "edit-2",
    });
  });

  it("fails closed before mutation when version code is absent", async () => {
    const callTool = vi.fn(async (name: string) => {
      if (name === "edits_insert") return { id: "edit-1" };
      if (name === "edits_bundles_list") return { bundles: [] };
      if (name === "edits_tracks_get") return { track: "beta", releases: [] };
      return {};
    });

    await expect(
      new GooglePlayMcpListingCollector(
        invoker(callTool),
      ).promoteBundleToOpenTesting(input),
    ).rejects.toMatchObject({ kind: "contract", retryable: false });
    expect(callTool).not.toHaveBeenCalledWith(
      "edits_tracks_update",
      expect.anything(),
    );
    expect(callTool).toHaveBeenCalledWith("edits_delete", {
      packageName: input.packageName,
      editId: "edit-1",
    });
  });

  it("recognizes an accepted commit after its response is lost", async () => {
    let insertCount = 0;
    let updated = false;
    const callTool = vi.fn(async (name: string) => {
      if (name === "edits_insert")
        return { id: `edit-${String(++insertCount)}` };
      if (name === "edits_bundles_list") {
        return { bundles: [{ versionCode: 240 }] };
      }
      if (name === "edits_tracks_get") {
        return updated ? promotedTrack : { track: "beta", releases: [] };
      }
      if (name === "edits_tracks_update") updated = true;
      if (name === "edits_commit") throw new Error("socket closed");
      return {};
    });

    await expect(
      new GooglePlayMcpListingCollector(
        invoker(callTool),
      ).promoteBundleToOpenTesting(input),
    ).resolves.toMatchObject({ reconciled: true, versionCode: 240 });
  });

  it("enters reconciliation when post-commit state does not match", async () => {
    let insertCount = 0;
    let trackReads = 0;
    const callTool = vi.fn(async (name: string) => {
      if (name === "edits_insert")
        return { id: `edit-${String(++insertCount)}` };
      if (name === "edits_bundles_list") {
        return { bundles: [{ versionCode: 240 }] };
      }
      if (name === "edits_tracks_get") {
        trackReads += 1;
        return trackReads === 2
          ? promotedTrack
          : { track: "beta", releases: [] };
      }
      if (name === "edits_commit") return {};
      if (name === "edits_tracks_update") return {};
      return {};
    });

    await expect(
      new GooglePlayMcpListingCollector(
        invoker(callTool),
      ).promoteBundleToOpenTesting(input),
    ).rejects.toMatchObject({
      kind: "reconciliation_required",
      retryable: false,
    });
  });

  it.each([
    ["wrong status", { ...promotedTrack.releases[0], status: "draft" }],
    ["wrong name", { ...promotedTrack.releases[0], name: "Other release" }],
    [
      "more than one version",
      { ...promotedTrack.releases[0], versionCodes: ["239", "240"] },
    ],
    ["wrong version", { ...promotedTrack.releases[0], versionCodes: ["239"] }],
    [
      "wrong notes",
      {
        ...promotedTrack.releases[0],
        releaseNotes: [{ language: "en-US", text: "Different notes" }],
      },
    ],
  ])("rejects a preview with %s before commit", async (_, release) => {
    let trackReads = 0;
    const callTool = vi.fn(async (name: string) => {
      if (name === "edits_insert") return { id: "edit-1" };
      if (name === "edits_bundles_list") {
        return { bundles: [{ versionCode: 240 }] };
      }
      if (name === "edits_tracks_get") {
        trackReads += 1;
        return trackReads === 1
          ? { track: "beta", releases: [] }
          : { track: "beta", releases: [release] };
      }
      return {};
    });

    await expect(
      new GooglePlayMcpListingCollector(
        invoker(callTool),
      ).promoteBundleToOpenTesting(input),
    ).rejects.toMatchObject({ kind: "reconciliation_required" });
    expect(callTool).not.toHaveBeenCalledWith(
      "edits_commit",
      expect.anything(),
    );
    expect(callTool).toHaveBeenCalledWith("edits_delete", {
      packageName: input.packageName,
      editId: "edit-1",
    });
  });

  it("removes the promoted version from old releases without dropping other versions", async () => {
    let insertCount = 0;
    let updatedTrack: typeof promotedTrack | undefined;
    const callTool = vi.fn(async (name: string, arguments_: unknown) => {
      if (name === "edits_insert") {
        return { id: `edit-${String(++insertCount)}` };
      }
      if (name === "edits_bundles_list") {
        return { bundles: [{ versionCode: 240 }] };
      }
      if (name === "edits_tracks_get") {
        return (
          updatedTrack ?? {
            track: "beta",
            releases: [
              {
                name: "Previous cohort",
                status: "completed",
                versionCodes: ["239", "240"],
              },
              {
                name: "Only promoted build",
                status: "completed",
                versionCodes: ["240"],
              },
            ],
          }
        );
      }
      if (name === "edits_tracks_update") {
        updatedTrack = (arguments_ as { body: typeof promotedTrack }).body;
      }
      return {};
    });

    await expect(
      new GooglePlayMcpListingCollector(
        invoker(callTool),
      ).promoteBundleToOpenTesting(input),
    ).resolves.toMatchObject({ versionCode: 240, reconciled: true });
    expect(updatedTrack?.releases).toEqual([
      expect.objectContaining({
        name: "Previous cohort",
        versionCodes: ["239"],
      }),
      expect.objectContaining({
        name: input.releaseName,
        versionCodes: ["240"],
      }),
    ]);
  });
});
