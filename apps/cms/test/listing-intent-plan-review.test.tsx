/// <reference lib="dom" />
// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import {
  ExperimentSchema,
  ListingIntentPlanSchema,
  ListingIntentReadoutSchema,
} from "@lantern/contracts";
import { ListingIntentPlanReview } from "../src/components/ListingIntentPlanReview.js";
import { submitLanternCommand } from "../src/lantern-command-endpoint.js";
const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("../src/lantern-command-endpoint.js", () => ({
  submitLanternCommand: vi.fn(),
}));
const app = "11111111-1111-4111-8111-111111111111";
const exp = "22222222-2222-4222-8222-222222222222";
const uuid = "33333333-3333-4333-8333-333333333333";
function fixture(bound = false) {
  const plan = ListingIntentPlanSchema.parse({
    revision: 1,
    method: "median_daily_ratio",
    applicationId: app,
    companyId: uuid,
    experimentId: exp,
    experimentSha256: "a".repeat(64),
    decisionEvidenceId: uuid,
    preparationEvidenceId: uuid,
    sourceProtocolId: uuid,
    evidenceHashes: {
      decisionSha256: "a".repeat(64),
      preparationSha256: "b".repeat(64),
      sourceProtocolSha256: "c".repeat(64),
    },
    sourceAttestationPolicy: "operator_declared_unfiltered_application",
    packageName: "org.example.app",
    sourceRevision: "play-listing-intent-csv-v1",
    timezone: "America/Los_Angeles",
    baseline: {
      reportingDay: "2026-10-20",
      visitorDays: "140",
      medianDailyRatio: 0.2,
      observationIds: Array(21).fill(uuid),
      artifactIds: Array(21).fill(uuid),
    },
    target: 0.22,
    minimumVisitorDays: 100,
    durationDays: 28,
    reportingGraceDays: 7,
    windowStartsAfter: "separately_approved_verified_publication",
    publicationTarget: {
      proposalId: uuid,
      targetContentSha256: "b".repeat(64),
      baseSnapshotId: uuid,
      externalAppId: "org.example.app",
    },
    planSha256: "c".repeat(64),
    preparedAt: "2026-10-21T00:00:00Z",
    ...(bound
      ? {
          binding: {
            requestId: uuid,
            boundAt: "2026-10-22T00:00:00Z",
            boundBy: "operator",
          },
        }
      : {}),
  });
  const experiment = ExperimentSchema.parse({
    id: exp,
    applicationId: app,
    hypothesisId: uuid,
    title: "Prospective intent",
    status: "draft",
    audience: "Listing visitors",
    channel: "google_play",
    message: "Grow planning and journal",
    mechanism: "Bounded intent observation",
    assetIds: [],
    primaryMetric: "store_listing_install_click_through_rate",
    baseline: 0.2,
    target: 0.22,
    minimumSample: 100,
    timeboxDays: 28,
    budgetLimitMicros: "0",
    autonomyLevel: "L1",
    guardrails: ["No causal claim"],
    result: null,
    confidence: null,
    decision: "pending",
    learning: null,
    createdAt: "2026-10-21T00:00:00Z",
    updatedAt: "2026-10-21T00:00:00Z",
    listingIntentPlan: plan,
  });
  return experiment;
}
let root: Root, container: HTMLDivElement;
beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  vi.mocked(submitLanternCommand).mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
async function render(experiment = fixture()) {
  await act(async () =>
    root.render(
      createElement(ListingIntentPlanReview, {
        applicationId: app,
        experiment,
      }),
    ),
  );
}
async function click() {
  await act(async () => container.querySelector("button")!.click());
}
describe("Listing intent operator review", () => {
  it("prepares locally and blocks duplicate submissions while the response is pending", async () => {
    let resolve!: (response: Response) => void;
    vi.mocked(submitLanternCommand).mockReturnValueOnce(
      new Promise<Response>((r) => {
        resolve = r;
      }),
    );
    const experiment = fixture();
    delete experiment.listingIntentPlan;
    await render(experiment);
    expect(container.textContent).toContain(
      "Exact short description: Grow planning and journal",
    );
    await act(async () => {
      container.querySelector("button")!.click();
      container.querySelector("button")!.click();
    });
    expect(submitLanternCommand).toHaveBeenCalledTimes(1);
    expect(vi.mocked(submitLanternCommand).mock.calls[0]![0]).toMatchObject({
      type: "experiment.listing_intent_plan.prepare",
      applicationId: app,
      experimentId: exp,
    });
    await act(async () => resolve(new Response("{}", { status: 200 })));
    expect(refresh).toHaveBeenCalledOnce();
    expect(container.textContent).toContain(
      "Review its saved criteria and exact target before binding",
    );
  });
  it("retains exact binding identity across an ambiguous retry and never grants publication approval", async () => {
    vi.mocked(submitLanternCommand).mockRejectedValueOnce(
      new Error("network timeout"),
    );
    await render();
    expect(container.textContent).toContain(
      "28 complete days in America/Los_Angeles",
    );
    expect(container.textContent).toContain("100 visitor-days");
    await click();
    const command = vi.mocked(submitLanternCommand).mock.calls[0]![0];
    expect(command).toMatchObject({
      type: "experiment.listing_intent_plan.bind",
      input: {
        planSha256: "c".repeat(64),
        listingProposalId: uuid,
        targetContentSha256: "b".repeat(64),
      },
    });
    expect(sessionStorage.length).toBe(1);
    vi.mocked(submitLanternCommand).mockResolvedValueOnce(
      new Response("{}", { status: 200 }),
    );
    await click();
    expect(vi.mocked(submitLanternCommand).mock.calls[1]![0]).toEqual(command);
    expect(sessionStorage.length).toBe(0);
    expect(container.textContent).toContain(
      "Publication approval uses the separate listing workflow",
    );
  });
  it("refuses a cached request for another application without dispatch", async () => {
    const key = `listing-intent:${app}:${exp}:${"c".repeat(64)}`;
    sessionStorage.setItem(
      key,
      JSON.stringify({
        type: "experiment.listing_intent_plan.bind",
        applicationId: uuid,
        experimentId: exp,
        input: {
          requestId: uuid,
          planSha256: "c".repeat(64),
          listingProposalId: uuid,
          targetContentSha256: "b".repeat(64),
        },
      }),
    );
    await render();
    await click();
    expect(submitLanternCommand).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "does not match",
    );
  });
  it("shows a bound readout with missing coverage and bounded learning", async () => {
    const experiment = fixture(true);
    experiment.listingIntentReadout = ListingIntentReadoutSchema.parse({
      revision: 1,
      status: "completed",
      planSha256: "c".repeat(64),
      bindRequestId: uuid,
      publication: {
        proposalId: uuid,
        externalActionId: uuid,
        approvalId: uuid,
        evidenceId: uuid,
        snapshotId: uuid,
        publishedAt: "2026-10-22T13:00:00Z",
      },
      window: {
        startDay: "2026-10-23",
        endDay: "2026-11-19",
        reportingDeadlineDay: "2026-11-27",
        durationDays: 28,
      },
      days: [],
      coveredDays: 0,
      missingDays: ["2026-10-23"],
      visitorDays: "0",
      medianDailyRatio: null,
      blocker: "Missing closed-day reports",
      outcome: "inconclusive",
      completedAt: "2026-11-28T00:00:00Z",
      learning: "Coverage unavailable; no causal claim.",
      evidenceIds: [uuid],
    });
    await render(experiment);
    expect(container.querySelector("button")).toBeNull();
    expect(container.textContent).toContain("inconclusive");
    expect(container.textContent).toContain(
      "review the bounded outcome, limitations and learning",
    );
    expect(container.textContent).not.toContain(
      "request separate exact publication approval",
    );
    expect(container.textContent).toContain("Missing days: 2026-10-23");
    expect(
      container.querySelector(
        `a[href='/applications/${app}/evidence/${uuid}']`,
      ),
    ).not.toBeNull();
  });
  it.each(["blocked", "collecting"] as const)(
    "shows the current %s next step without asking for duplicate approval",
    async (phase) => {
      const experiment = fixture(true);
      const publication = {
        proposalId: uuid,
        externalActionId: uuid,
        approvalId: uuid,
        evidenceId: uuid,
        snapshotId: uuid,
        publishedAt: "2026-10-22T13:00:00Z",
      };
      experiment.listingIntentReadout = ListingIntentReadoutSchema.parse({
        revision: 1,
        status: phase,
        planSha256: "c".repeat(64),
        bindRequestId: uuid,
        publication: phase === "collecting" ? publication : null,
        window:
          phase === "collecting"
            ? {
                startDay: "2026-10-23",
                endDay: "2026-11-19",
                reportingDeadlineDay: "2026-11-27",
                durationDays: 28,
              }
            : null,
        days: [],
        coveredDays: 0,
        missingDays:
          phase === "collecting"
            ? Array.from({ length: 28 }, (_, i) =>
                new Date(Date.UTC(2026, 9, 23 + i)).toISOString().slice(0, 10),
              )
            : [],
        visitorDays: "0",
        medianDailyRatio: null,
        blocker: phase === "blocked" ? "Uncertain publication" : null,
        outcome: null,
        completedAt: null,
        learning: null,
        evidenceIds: [uuid],
      });
      await render(experiment);
      expect(container.querySelector("button")).toBeNull();
      expect(container.textContent).toContain(
        phase === "blocked"
          ? "resolve any uncertain outcome"
          : "collect the remaining closed-day reports",
      );
      expect(container.textContent).not.toContain(
        "request separate exact publication approval",
      );
      expect(submitLanternCommand).not.toHaveBeenCalled();
    },
  );
});
