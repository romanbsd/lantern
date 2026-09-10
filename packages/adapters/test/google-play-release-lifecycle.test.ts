import { describe, expect, it, vi } from "vitest";
import { googlePlayMcpReleaseLifecycleMethods } from "@lantern/contracts";
import {
  GooglePlayMcpListingCollector,
  type GooglePlayMcpInvoker,
} from "../src/google-play-mcp.js";

function collector(
  response: unknown,
  tools: readonly string[] = googlePlayMcpReleaseLifecycleMethods,
) {
  const callTool = vi.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  const invoker: GooglePlayMcpInvoker = {
    listTools: vi.fn(async () => tools.map((name) => ({ name }))),
    callTool,
  };
  return { collector: new GooglePlayMcpListingCollector(invoker), callTool };
}

const input = {
  packageName: "com.example.spore",
  track: "beta",
  versionCode: 240,
};

describe("GooglePlayMcpListingCollector.observeReleaseLifecycle", () => {
  it.each([
    ["RELEASE_LIFECYCLE_STATE_DRAFT", "draft", false, false],
    [
      "RELEASE_LIFECYCLE_STATE_NOT_SENT_FOR_REVIEW",
      "not_sent_for_review",
      false,
      false,
    ],
    ["RELEASE_LIFECYCLE_STATE_IN_REVIEW", "in_review", false, false],
    [
      "RELEASE_LIFECYCLE_STATE_APPROVED_NOT_PUBLISHED",
      "approved_not_published",
      false,
      false,
    ],
    ["RELEASE_LIFECYCLE_STATE_NOT_APPROVED", "rejected", false, true],
    ["RELEASE_LIFECYCLE_STATE_PUBLISHED", "published", true, true],
    ["RELEASE_LIFECYCLE_STATE_UNSPECIFIED", "unknown", false, false],
  ] as const)(
    "normalizes %s without overstating tester availability",
    async (providerState, lifecycleState, testerVisible, terminal) => {
      const test = collector({
        releases: [
          {
            releaseName: "Spore 2.4.0",
            releaseLifecycleState: providerState,
            activeArtifacts: [{ versionCode: 240 }],
          },
        ],
      });

      await expect(
        test.collector.observeReleaseLifecycle(input),
      ).resolves.toMatchObject({
        lifecycleState,
        testerVisible,
        terminal,
        dataState: "observed",
        matchingReleaseCount: 1,
      });
      expect(test.callTool).toHaveBeenCalledWith(
        "applications_tracks_releases_list",
        { parent: "applications/com.example.spore/tracks/beta" },
      );
    },
  );

  it("represents a delayed or missing release as no-data, not published", async () => {
    const test = collector({ releases: [] });
    await expect(
      test.collector.observeReleaseLifecycle(input),
    ).resolves.toMatchObject({
      lifecycleState: "absent",
      dataState: "no_data",
      providerLifecycleState: null,
      releaseName: null,
      testerVisible: false,
      terminal: false,
    });
  });

  it("fails closed when the version appears in multiple lifecycle releases", async () => {
    const release = {
      releaseName: "Spore 2.4.0",
      releaseLifecycleState: "RELEASE_LIFECYCLE_STATE_IN_REVIEW",
      activeArtifacts: [{ versionCode: 240 }],
    };
    const test = collector({ releases: [release, release] });
    await expect(
      test.collector.observeReleaseLifecycle(input),
    ).rejects.toMatchObject({ retryable: false });
  });

  it("ignores other active versions on the same track", async () => {
    const test = collector({
      releases: [
        {
          releaseName: "Spore 2.3.0",
          releaseLifecycleState: "RELEASE_LIFECYCLE_STATE_PUBLISHED",
          activeArtifacts: [{ versionCode: 230 }],
        },
      ],
    });
    await expect(
      test.collector.observeReleaseLifecycle(input),
    ).resolves.toMatchObject({
      lifecycleState: "absent",
      trackReleaseCount: 1,
      matchingReleaseCount: 0,
      testerVisible: false,
    });
  });

  it("accepts provider omissions as explicit no-data defaults", async () => {
    const test = collector({});
    await expect(
      test.collector.observeReleaseLifecycle(input),
    ).resolves.toMatchObject({
      lifecycleState: "absent",
      dataState: "no_data",
      trackReleaseCount: 0,
      matchingReleaseCount: 0,
    });
  });

  it("accepts a matching release without an optional release name", async () => {
    const test = collector({
      releases: [
        {
          releaseLifecycleState: "RELEASE_LIFECYCLE_STATE_IN_REVIEW",
          activeArtifacts: [{ versionCode: 240 }],
        },
      ],
    });
    await expect(
      test.collector.observeReleaseLifecycle(input),
    ).resolves.toMatchObject({
      lifecycleState: "in_review",
      releaseName: null,
      providerLifecycleState: "RELEASE_LIFECYCLE_STATE_IN_REVIEW",
    });
  });

  it("treats a release without active artifacts as non-matching", async () => {
    const test = collector({
      releases: [
        {
          releaseName: "Spore 2.4.0",
          releaseLifecycleState: "RELEASE_LIFECYCLE_STATE_PUBLISHED",
        },
      ],
    });
    await expect(
      test.collector.observeReleaseLifecycle(input),
    ).resolves.toMatchObject({
      lifecycleState: "absent",
      dataState: "no_data",
      trackReleaseCount: 1,
    });
  });

  it("refuses to collect when the required official method is absent", async () => {
    const test = collector({}, []);
    await expect(
      test.collector.observeReleaseLifecycle(input),
    ).rejects.toMatchObject({ kind: "configuration", retryable: false });
    expect(test.callTool).not.toHaveBeenCalled();
  });

  it.each([
    null,
    { releases: "not-an-array" },
    {
      releases: [
        {
          releaseLifecycleState: "FUTURE_PROVIDER_STATE",
          activeArtifacts: [{ versionCode: 240 }],
        },
      ],
    },
    {
      releases: [
        {
          releaseLifecycleState: "RELEASE_LIFECYCLE_STATE_PUBLISHED",
          activeArtifacts: [{ versionCode: 0 }],
        },
      ],
    },
  ])(
    "fails closed on malformed provider lifecycle payload %#",
    async (response) => {
      const test = collector(response);
      await expect(
        test.collector.observeReleaseLifecycle(input),
      ).rejects.toMatchObject({ kind: "contract", retryable: false });
    },
  );

  it("classifies provider timeout as retryable", async () => {
    const test = collector(new Error("request timed out"));
    await expect(
      test.collector.observeReleaseLifecycle(input),
    ).rejects.toMatchObject({ kind: "timeout", retryable: true });
  });

  it("classifies an unknown provider failure as retryable unavailability", async () => {
    const test = collector("unused");
    vi.mocked(test.callTool).mockRejectedValueOnce("socket closed");
    await expect(
      test.collector.observeReleaseLifecycle(input),
    ).rejects.toMatchObject({ kind: "unavailable", retryable: true });
  });
});
