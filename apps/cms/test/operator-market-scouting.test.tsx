/// <reference lib="dom" />
// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolvePublicForumSourceAuthority } from "@lantern/adapters/public-forum-source-authority";
import { publicForumSourceProfile } from "@lantern/adapters/public-forum-source-profile";
import { OperatorMarketScouting } from "../src/components/OperatorMarketScouting.js";

const { submitLanternCommand } = vi.hoisted(() => ({
  submitLanternCommand: vi.fn(),
}));

vi.mock("../src/lantern-command-endpoint.js", () => ({
  submitLanternCommand,
}));

const applicationId = "20000000-0000-4000-8000-000000000001";
let root: Root | null = null;
let container: HTMLDivElement | null = null;
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

afterEach(() => {
  root?.unmount();
  root = null;
  container?.remove();
  container = null;
  vi.resetAllMocks();
});

describe("OperatorMarketScouting", () => {
  it("renders a typed UTC daily view and explicit forum access blockers", async () => {
    submitLanternCommand.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        result: {
          applicationId,
          activeCycleCount: 0,
          policy: null,
          schedule: null,
          nextDueAt: null,
          readiness: {
            activatable: false,
            blockers: ["policy_not_configured"],
            sources: [],
          },
          forumConnections: [],
          latestAttemptAt: null,
          latestSuccessAt: null,
          latest: null,
          sources: [],
          history: [],
          findings: [],
          dailySummary: {
            day: "2026-11-08",
            coverage: "complete",
            state: "not_configured",
            activeCycleCount: 0,
            cycleCount: 0,
            successfulSourceCount: 0,
            blockedSourceCount: 0,
            failedSourceCount: 0,
            newEvidenceCount: 0,
            duplicateEvidenceCount: 0,
            findingCount: 0,
            costStatus: "unknown",
            costMicros: null,
            latestAttemptAt: null,
            latestSuccessAt: null,
            latestSourceAt: null,
            nextDueAt: null,
            nextAction:
              "Configure the public forum sources available to this application.",
          },
        },
      }),
    });

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      flushSync(() =>
        root?.render(<OperatorMarketScouting applicationId={applicationId} />),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const rendered = container.textContent ?? "";
    expect(rendered).toContain(
      "Configure the public forum sources available to this application.",
    );
    expect(rendered).toContain("UTC daily view · 2026-11-08");
    expect(rendered).toContain("0");
    expect(rendered.match(/Access needed/g)).toHaveLength(3);
    expect(rendered).toContain("approved commercial Data API access");
    expect(rendered).toContain("scoped developer API read connection");
    expect(container.querySelectorAll('a[target="_blank"]')).toHaveLength(2);
    expect(submitLanternCommand).toHaveBeenCalledWith({
      type: "market_scouting.status",
      applicationId,
    });
  });

  it("previews exact limits and keeps one activation request ID across an ambiguous response", async () => {
    const forumConnectionId = "40000000-0000-4000-8000-000000000001";
    const expectedConfig = {
      schemaVersion: 1,
      cadenceHours: 6,
      sources: [
        {
          sourceId: publicForumSourceProfile.sourceId,
          channel: "forums",
          provider: "public-forum",
          connectionId: forumConnectionId,
          allowedHosts: [...publicForumSourceProfile.allowedHosts],
          discoveryUrls: [...publicForumSourceProfile.discoveryUrls],
          queries: ["mushroom cultivation problem"],
          maxSearches: 12,
          maxPageReads: 20,
          maxCandidates: 50,
        },
      ],
      limits: {
        maxSearches: 12,
        maxPageReads: 20,
        maxCandidates: 50,
        maxCycleCostMicros: "500000",
        maxDailyCostMicros: "1000000",
      },
    };
    let activationAttempts = 0;
    submitLanternCommand.mockImplementation(async (command) => {
      if (command.type === "market_scouting.status") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            result: {
              applicationId,
              activeCycleCount: 0,
              policy: null,
              schedule: null,
              nextDueAt: null,
              readiness: {
                activatable: false,
                blockers: ["policy_not_configured"],
                sources: [],
              },
              forumConnections: [
                {
                  id: forumConnectionId,
                  displayName: "Public forum",
                  accountIdentity: "https://permies.com",
                  enabled: true,
                  healthStatus: "healthy",
                },
              ],
              latestAttemptAt: null,
              latestSuccessAt: null,
              latest: null,
              sources: [],
              history: [],
              findings: [],
              dailySummary: {
                day: "2026-11-08",
                coverage: "complete",
                state: "not_configured",
                activeCycleCount: 0,
                cycleCount: 0,
                successfulSourceCount: 0,
                blockedSourceCount: 0,
                failedSourceCount: 0,
                newEvidenceCount: 0,
                duplicateEvidenceCount: 0,
                findingCount: 0,
                costStatus: "unknown",
                costMicros: null,
                latestAttemptAt: null,
                latestSuccessAt: null,
                latestSourceAt: null,
                nextDueAt: null,
                nextAction: "Configure scouting.",
              },
            },
          }),
        };
      }
      if (command.type === "market_scouting.preview") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            result: {
              applicationId,
              companyId: "30000000-0000-4000-8000-000000000001",
              policyDigest: "a".repeat(64),
              previewDigest: "b".repeat(64),
              expectedRevision: null,
              expectedLifecycle: null,
              config: expectedConfig,
              sources: [
                {
                  sourceId: publicForumSourceProfile.sourceId,
                  channel: "forums",
                  provider: "public-forum",
                  connectionId: forumConnectionId,
                  readiness: "configured",
                  authorityRevision: publicForumSourceProfile.revision,
                  reason: null,
                },
              ],
              cadenceHours: 6,
              limits: expectedConfig.limits,
              activatable: true,
              blockers: [],
              createdAt: "2026-11-08T06:00:00.000Z",
            },
          }),
        };
      }
      if (command.type === "market_scouting.activate") {
        activationAttempts += 1;
        if (activationAttempts === 1)
          return { ok: false, status: 503, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => ({ result: {} }) };
      }
      throw new Error(`Unexpected command ${command.type}`);
    });

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      flushSync(() =>
        root?.render(<OperatorMarketScouting applicationId={applicationId} />),
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    const query = container.querySelector("textarea");
    expect(query).toBeTruthy();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set;
      setter?.call(query, "mushroom cultivation problem");
      query?.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    await act(async () => {
      container
        ?.querySelector<HTMLButtonElement>('button[type="submit"]')
        ?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.textContent).toContain("maximum $0.50 per cycle");
    const setQuery = (value: string) => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set;
      setter?.call(query, value);
      query?.dispatchEvent(new Event("input", { bubbles: true }));
    };
    await act(async () => {
      setQuery("different query");
      await Promise.resolve();
    });
    expect(container.textContent).not.toContain("Activate scheduled scouting");
    await act(async () => {
      setQuery("mushroom cultivation problem");
      await Promise.resolve();
    });
    await act(async () => {
      container
        ?.querySelector<HTMLButtonElement>('button[type="submit"]')
        ?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.textContent).toContain("Activate scheduled scouting");
    const activateButton = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.includes("Activate scheduled scouting"),
    );
    expect(activateButton).toBeTruthy();
    await act(async () => {
      activateButton?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.textContent).toContain("Retry same activation request");
    const firstActivation = submitLanternCommand.mock.calls.find(
      ([command]) => command.type === "market_scouting.activate",
    )?.[0];
    const previewCommand = submitLanternCommand.mock.calls.find(
      ([command]) => command.type === "market_scouting.preview",
    )?.[0];
    expect(previewCommand?.type).toBe("market_scouting.preview");
    if (previewCommand?.type !== "market_scouting.preview")
      throw new Error("Expected the operator to submit a scouting preview");
    expect(
      resolvePublicForumSourceAuthority({
        source: previewCommand.input.config.sources[0]!,
        connectionOrigin: "https://permies.com",
      }),
    ).toMatchObject({
      status: "eligible",
      sourceId: publicForumSourceProfile.sourceId,
      sourceRevision: publicForumSourceProfile.revision,
      discoveryUrls: [...publicForumSourceProfile.discoveryUrls],
    });
    expect(firstActivation).toMatchObject({
      type: "market_scouting.activate",
      applicationId,
      input: {
        config: expectedConfig,
        previewDigest: "b".repeat(64),
      },
    });
    await act(async () => {
      [...container!.querySelectorAll("button")]
        .find((button) =>
          button.textContent?.includes("Retry same activation request"),
        )
        ?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    const activationCalls = submitLanternCommand.mock.calls.filter(
      ([command]) => command.type === "market_scouting.activate",
    );
    expect(activationCalls).toHaveLength(2);
    expect(activationCalls[0]?.[0]).toEqual(activationCalls[1]?.[0]);
  });
});
