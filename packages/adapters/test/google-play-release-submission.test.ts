import { describe, expect, it, vi } from "vitest";
import { googlePlayMcpReleaseSubmissionMethods } from "@lantern/contracts";
import {
  GooglePlayMcpListingCollector,
  type GooglePlayMcpInvoker,
} from "../src/google-play-mcp.js";

function invoker(
  callTool: GooglePlayMcpInvoker["callTool"],
): GooglePlayMcpInvoker {
  return {
    listTools: vi.fn(async () =>
      googlePlayMcpReleaseSubmissionMethods.map((name) => ({ name })),
    ),
    callTool,
  };
}

const input = {
  packageName: "com.example.spore",
  mediaFile: "bundle.aab",
  artifactId: "99999999-9999-4999-8999-999999999999",
  artifactSha256: "a".repeat(64),
  artifactByteSize: 1024,
  expectedVersionCode: 240,
  track: "internal",
  releaseName: "2.4.0 (240)",
};
const existingRelease = {
  name: "2.3.0",
  status: "completed",
  versionCodes: ["230"],
};

describe("GooglePlayMcpListingCollector.submitBundle", () => {
  it("uploads, writes a draft track, commits, and verifies a fresh edit", async () => {
    let edit = 0;
    const callTool = vi.fn(
      async (name: string, arguments_: Record<string, unknown>) => {
        if (name === "edits_insert") return { id: `edit-${String(++edit)}` };
        if (name === "edits_bundles_upload")
          return { versionCode: 240, sha256: input.artifactSha256 };
        if (name === "edits_bundles_list") {
          return { bundles: [{ versionCode: 240 }] };
        }
        if (name === "edits_tracks_get") {
          if (arguments_.editId === "edit-1") {
            return { track: "internal", releases: [existingRelease] };
          }
          return {
            track: "internal",
            releases: [
              existingRelease,
              {
                name: input.releaseName,
                status: "draft",
                versionCodes: ["240"],
              },
            ],
          };
        }
        return {};
      },
    );

    await expect(
      new GooglePlayMcpListingCollector(invoker(callTool)).submitBundle(input),
    ).resolves.toMatchObject({
      kind: "release_submission",
      committedEditId: "edit-1",
      versionCode: 240,
      releaseStatus: "draft",
      reconciled: true,
    });
    expect(callTool.mock.calls.map(([name]) => name)).toEqual([
      "edits_insert",
      "edits_bundles_upload",
      "edits_tracks_get",
      "edits_tracks_update",
      "edits_validate",
      "edits_commit",
      "edits_insert",
      "edits_bundles_list",
      "edits_tracks_get",
      "edits_delete",
    ]);
    expect(callTool).toHaveBeenCalledWith("edits_bundles_upload", {
      packageName: input.packageName,
      editId: "edit-1",
      mediaFile: "bundle.aab",
    });
    expect(callTool).toHaveBeenCalledWith(
      "edits_tracks_update",
      expect.objectContaining({
        track: "internal",
        body: {
          track: "internal",
          releases: [
            existingRelease,
            {
              name: input.releaseName,
              status: "draft",
              versionCodes: ["240"],
            },
          ],
        },
      }),
    );
  });

  it("cleans a definitive pre-commit failure and permits retry", async () => {
    const callTool = vi.fn(async (name: string) => {
      if (name === "edits_insert") return { id: "edit-1" };
      if (name === "edits_bundles_upload") throw new Error("provider down");
      return {};
    });
    await expect(
      new GooglePlayMcpListingCollector(invoker(callTool)).submitBundle(input),
    ).rejects.toMatchObject({ kind: "unavailable", retryable: true });
    expect(callTool).toHaveBeenCalledWith("edits_delete", {
      packageName: input.packageName,
      editId: "edit-1",
    });
  });

  it("refuses an uploaded bundle whose version or digest differs from approval", async () => {
    const callTool = vi.fn(async (name: string) => {
      if (name === "edits_insert") return { id: "edit-1" };
      if (name === "edits_bundles_upload") {
        return { versionCode: 241, sha256: "f".repeat(64) };
      }
      return {};
    });
    await expect(
      new GooglePlayMcpListingCollector(invoker(callTool)).submitBundle(input),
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

  it("requires reconciliation when commit outcome is ambiguous", async () => {
    const callTool = vi.fn(async (name: string) => {
      if (name === "edits_insert") return { id: "edit-1" };
      if (name === "edits_bundles_upload")
        return { versionCode: 240, sha256: input.artifactSha256 };
      if (name === "edits_tracks_get")
        return { track: "internal", releases: [] };
      if (name === "edits_commit") throw new Error("socket closed");
      return {};
    });
    await expect(
      new GooglePlayMcpListingCollector(invoker(callTool)).submitBundle(input),
    ).rejects.toMatchObject({
      kind: "reconciliation_required",
      retryable: false,
    });
    expect(callTool).not.toHaveBeenCalledWith("edits_delete", {
      packageName: input.packageName,
      editId: "edit-1",
    });
  });

  it("refuses a version already present on the track before commit", async () => {
    const callTool = vi.fn(async (name: string) => {
      if (name === "edits_insert") return { id: "edit-1" };
      if (name === "edits_bundles_upload")
        return { versionCode: 240, sha256: input.artifactSha256 };
      if (name === "edits_tracks_get") {
        return {
          track: "internal",
          releases: [{ status: "draft", versionCodes: ["240"] }],
        };
      }
      return {};
    });
    await expect(
      new GooglePlayMcpListingCollector(invoker(callTool)).submitBundle(input),
    ).rejects.toMatchObject({ kind: "contract", retryable: false });
    expect(callTool).not.toHaveBeenCalledWith(
      "edits_commit",
      expect.anything(),
    );
    expect(callTool).toHaveBeenCalledWith("edits_delete", {
      packageName: input.packageName,
      editId: "edit-1",
    });
  });

  it("requires reconciliation when fresh readback lacks the submitted version", async () => {
    let edit = 0;
    const callTool = vi.fn(async (name: string) => {
      if (name === "edits_insert") return { id: `edit-${String(++edit)}` };
      if (name === "edits_bundles_upload")
        return { versionCode: 240, sha256: input.artifactSha256 };
      if (name === "edits_bundles_list") return { bundles: [] };
      if (name === "edits_tracks_get") {
        return { track: "internal", releases: [] };
      }
      return {};
    });
    await expect(
      new GooglePlayMcpListingCollector(invoker(callTool)).submitBundle(input),
    ).rejects.toMatchObject({
      kind: "reconciliation_required",
      retryable: false,
    });
    expect(callTool).toHaveBeenCalledWith("edits_delete", {
      packageName: input.packageName,
      editId: "edit-2",
    });
  });
});
