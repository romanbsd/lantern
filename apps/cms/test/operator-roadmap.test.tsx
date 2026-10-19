/// <reference lib="dom" />

// @vitest-environment jsdom

import { flushSync } from "react-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApplicationRoadmap, ApplicationRoadmapItem } from "@lantern/db";
import {
  GoalCommitmentSchema,
  ProductFeedbackSchema,
  RoadmapDecisionSchema,
  RoadmapItemSchema,
} from "@lantern/contracts";
import {
  OperatorRoadmap,
  OperatorRoadmapItem,
} from "../src/components/OperatorRoadmap.js";
import RoadmapPage from "../src/app/(operator)/applications/[applicationId]/roadmap/page.js";
import RoadmapItemPage from "../src/app/(operator)/applications/[applicationId]/roadmap/[roadmapItemId]/page.js";
import { submitLanternCommand } from "../src/lantern-command-endpoint.js";

const {
  applicationRoadmap,
  applicationRoadmapItem,
  requireOperatorUser,
  refresh,
  notFound,
} = vi.hoisted(() => ({
  applicationRoadmap: vi.fn(),
  applicationRoadmapItem: vi.fn(),
  requireOperatorUser: vi.fn(),
  refresh: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
  notFound,
}));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternDashboardStore: () => ({
    applicationRoadmap,
    applicationRoadmapItem,
  }),
}));
vi.mock("../src/lantern-command-endpoint.js", () => ({
  submitLanternCommand: vi.fn(),
}));

const applicationId = "11111111-1111-4111-8111-111111111111";
const otherApplicationId = "22222222-2222-4222-8222-222222222222";
const roadmapItemId = "33333333-3333-4333-8333-333333333333";
const evidenceId = "44444444-4444-4444-8444-444444444444";
const acceptedDecisionId = "55555555-5555-4555-8555-555555555555";
const refusedDecisionId = "66666666-6666-4666-8666-666666666666";

const acceptedDecision = RoadmapDecisionSchema.parse({
  id: acceptedDecisionId,
  applicationId,
  roadmapItemId,
  requestId: "77777777-7777-4777-8777-777777777777",
  requestSha256: "a".repeat(64),
  action: "commit",
  citedEvidenceId: evidenceId,
  supersedesDecisionId: refusedDecisionId,
  rationale: "Backed by activation drop-off metric",
  verdict: "accepted",
  reasonCodes: [],
  policyVersion: "1.0.0",
  createdBy: "payload-user:7",
  createdAt: "2026-09-06T10:05:00.000Z",
});

const refusedDecision = RoadmapDecisionSchema.parse({
  id: refusedDecisionId,
  applicationId,
  roadmapItemId,
  requestId: "88888888-8888-4888-8888-888888888888",
  requestSha256: "b".repeat(64),
  action: "propose",
  citedEvidenceId: evidenceId,
  supersedesDecisionId: null,
  rationale: "Initial proposal",
  verdict: "refused",
  reasonCodes: ["roadmap_item_already_decided"],
  policyVersion: "1.0.0",
  createdBy: "payload-user:7",
  createdAt: "2026-09-06T10:01:00.000Z",
});

const roadmapItem = RoadmapItemSchema.parse({
  id: roadmapItemId,
  applicationId,
  requestId: "99999999-9999-4999-8999-999999999999",
  requestSha256: "c".repeat(64),
  title: "Reduce onboarding drop-off",
  problem: "Users abandon onboarding before activation",
  originEvidenceId: evidenceId,
  originOpportunityId: null,
  createdBy: "payload-user:7",
  createdAt: "2026-09-06T10:00:00.000Z",
});

const evidenceOptions = [
  {
    id: evidenceId,
    source: "app_store_review",
    observedAt: "2026-09-06T09:00:00.000Z",
  },
];

const feedbackOption = ProductFeedbackSchema.parse({
  id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  applicationId,
  currentEvidenceId: evidenceId,
  category: "usability",
  platform: null,
  locale: null,
  appVersion: null,
  status: "considering",
  priority: "normal",
  version: 3,
  triageReason: null,
  submittedBy: "operator-1",
  occurredAt: "2026-09-06T10:00:00.000Z",
  createdAt: "2026-09-06T10:00:00.000Z",
  updatedAt: "2026-09-06T10:00:00.000Z",
  lifecycle: "active",
  text: "The weekly view is hard to discover",
  redactions: {},
});
const goalOption = GoalCommitmentSchema.parse({
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  applicationId,
  requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  requestSha256: "a".repeat(64),
  goalSlug: "activation",
  goalTitle: "Improve activation",
  goalDescription: "Make the weekly view easier to discover",
  goalTargetMetric: "signup_rate",
  configurationSha256: "b".repeat(64),
  series: {
    id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    provider: "posthog",
    stream: "events",
    metric: "signup_rate",
    unit: "ratio",
    definitionSha256: "c".repeat(64),
  },
  targetDirection: "increase",
  targetValue: "0.5",
  evaluationWindowDays: 30,
  baseline: null,
  citedEvidenceId: evidenceId,
  supersedesCommitmentId: null,
  createdBy: "operator-1",
  createdAt: "2026-09-06T10:00:00.000Z",
});

const emptyRoadmap: ApplicationRoadmap = {
  id: applicationId,
  name: "Spore",
  items: [],
  evidenceOptions: [],
};

const populatedRoadmap: ApplicationRoadmap = {
  id: applicationId,
  name: "Spore",
  items: [
    { item: roadmapItem, activeDecision: acceptedDecision },
    {
      item: RoadmapItemSchema.parse({
        ...roadmapItem,
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        title: "Improve retention",
      }),
      activeDecision: null,
    },
  ],
  evidenceOptions,
};

const emptyItemDetail: ApplicationRoadmapItem = {
  applicationId,
  applicationName: "Spore",
  item: roadmapItem,
  decisions: [],
  evidenceOptions,
  supportLineage: null,
};

const populatedItemDetail: ApplicationRoadmapItem = {
  applicationId,
  applicationName: "Spore",
  item: roadmapItem,
  decisions: [acceptedDecision, refusedDecision],
  evidenceOptions,
  supportLineage: null,
};

describe("OperatorRoadmap", () => {
  it("shows recorded support provenance while withholding unavailable source details", () => {
    const available = renderItem({
      ...populatedItemDetail,
      supportLineage: {
        status: "available",
        materializationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        feedbackId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        clusterId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        recordedClusterVersion: 3,
        currentClusterVersion: 4,
        signalIds: ["dddddddd-dddd-4ddd-8ddd-dddddddddddd"],
        sourceEvidenceIds: [evidenceId],
      },
    });
    expect(available.container.textContent).toContain(
      "Recorded support lineage",
    );
    expect(available.container.textContent).toContain(
      "revision 3 was materialized",
    );
    expect(available.container.textContent).toContain(evidenceId);
    expect(available.container.textContent).toContain(
      "Validated support signals (1)",
    );
    expect(available.container.textContent).toContain(
      "Available source evidence (1)",
    );
    expect(available.container.textContent).toContain(
      "does not establish release attribution",
    );
    available.root.unmount();
    available.container.remove();
  });

  it.each([
    "ambiguous_receipt",
    "feedback_mismatch",
    "cluster_changed",
    "member_invalid",
    "member_limit_exceeded",
    "source_unavailable",
    "source_limit_exceeded",
  ] as const)(
    "uses reason-agnostic wording for unavailable lineage (%s)",
    (reason) => {
      const unavailable = renderItem({
        ...populatedItemDetail,
        supportLineage: {
          status: "unavailable",
          materializationId:
            reason === "ambiguous_receipt"
              ? null
              : "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          feedbackId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          clusterId:
            reason === "ambiguous_receipt"
              ? null
              : "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          recordedClusterVersion: reason === "ambiguous_receipt" ? null : 3,
          currentClusterVersion: reason === "ambiguous_receipt" ? null : 5,
          reason,
          signalIds: [],
          sourceEvidenceIds: [],
        },
      });
      expect(unavailable.container.textContent).toContain(
        "Current support provenance cannot be confirmed for this roadmap item.",
      );
      expect(unavailable.container.textContent).toContain(
        `Reason: ${reason.replaceAll("_", " ")}`,
      );
      expect(unavailable.container.textContent).not.toContain(
        "Current support sources are unavailable",
      );
      unavailable.root.unmount();
      unavailable.container.remove();
    },
  );

  it("bounds support lineage ID previews while retaining the exact total", () => {
    const sourceEvidenceIds = Array.from(
      { length: 500 },
      (_, index) =>
        `eeeeeeee-eeee-4eee-8eee-${index.toString(16).padStart(12, "0")}`,
    );
    const view = renderItem({
      ...populatedItemDetail,
      supportLineage: {
        status: "available",
        materializationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        feedbackId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        clusterId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        recordedClusterVersion: 3,
        currentClusterVersion: 4,
        signalIds: ["dddddddd-dddd-4ddd-8ddd-dddddddddddd"],
        sourceEvidenceIds,
      },
    });
    const text = view.container.textContent ?? "";
    expect(text).toContain("Available source evidence (500)");
    expect(text).toContain(
      "Showing first 20 of 500; 480 omitted from this preview.",
    );
    expect(text).toContain(sourceEvidenceIds[0]!);
    expect(text).toContain(sourceEvidenceIds[19]!);
    expect(text).not.toContain(sourceEvidenceIds[20]!);
    view.root.unmount();
    view.container.remove();
  });

  it("clears feedback-specific intent when choosing another source", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const otherFeedback = ProductFeedbackSchema.parse({
      ...feedbackOption,
      id: otherApplicationId,
      text: "A different usability problem",
    });
    flushSync(() =>
      root.render(
        <OperatorRoadmap
          roadmap={{
            ...populatedRoadmap,
            feedbackOptions: [feedbackOption, otherFeedback],
            goalCommitments: [goalOption],
          }}
        />,
      ),
    );
    const selection = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Canonical feedback"]',
    )!;
    await act(async () => changeInput(selection, feedbackOption.id));
    await act(async () => {
      changeInput(
        container.querySelector<HTMLSelectElement>(
          'select[aria-label="Acceptance target"]',
        )!,
        goalOption.id,
      );
      for (const label of [
        "Falsifiable prediction",
        "Alternatives",
        "Uncertainty",
      ])
        changeInput(
          container.querySelector<HTMLTextAreaElement>(
            `textarea[aria-label="${label}"]`,
          )!,
          "Intent for the first source only",
        );
    });
    await act(async () => changeInput(selection, otherFeedback.id));
    for (const label of [
      "Acceptance target",
      "Falsifiable prediction",
      "Alternatives",
      "Uncertainty",
    ])
      expect(
        container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!
          .value,
      ).toBe("");
    expect(submitLanternCommand).not.toHaveBeenCalled();
    root.unmount();
  });

  it("warns that the bounded goal choices may omit older targets", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    flushSync(() =>
      root.render(
        <OperatorRoadmap
          roadmap={{
            ...populatedRoadmap,
            feedbackOptions: [feedbackOption],
            goalCommitments: Array.from({ length: 500 }, (_, index) =>
              GoalCommitmentSchema.parse({
                ...goalOption,
                id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
              }),
            ),
          }}
        />,
      ),
    );
    await act(async () =>
      changeInput(
        container.querySelector<HTMLSelectElement>(
          'select[aria-label="Canonical feedback"]',
        )!,
        feedbackOption.id,
      ),
    );
    expect(container.textContent).toContain(
      "Choices show a bounded recent history",
    );
    root.unmount();
  });

  it("pins feedback, goal and request identity across an ambiguous proposal retry", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    flushSync(() =>
      root.render(
        <OperatorRoadmap
          roadmap={{
            ...populatedRoadmap,
            feedbackOptions: [feedbackOption],
            goalCommitments: [goalOption],
          }}
        />,
      ),
    );
    await act(async () => {
      changeInput(
        container.querySelector<HTMLSelectElement>(
          'select[aria-label="Canonical feedback"]',
        )!,
        feedbackOption.id,
      );
    });
    await act(async () => {
      changeInput(
        container.querySelector<HTMLSelectElement>(
          'select[aria-label="Acceptance target"]',
        )!,
        goalOption.id,
      );
      const inputs = container.querySelectorAll<HTMLInputElement>(
        'form[aria-label="Register a roadmap item"] input',
      );
      changeInput(inputs[0]!, "Improve the weekly view");
      changeInput(
        container.querySelector<HTMLTextAreaElement>(
          'form[aria-label="Register a roadmap item"] textarea:not([aria-label])',
        )!,
        "The weekly workflow is difficult to discover",
      );
      changeInput(
        container.querySelector<HTMLTextAreaElement>(
          'textarea[aria-label="Falsifiable prediction"]',
        )!,
        "A clearer weekly view improves activation",
      );
      changeInput(
        container.querySelector<HTMLTextAreaElement>(
          'textarea[aria-label="Alternatives"]',
        )!,
        "Keep the current workflow",
      );
      changeInput(
        container.querySelector<HTMLTextAreaElement>(
          'textarea[aria-label="Uncertainty"]',
        )!,
        "One report is not prevalence",
      );
    });
    vi.mocked(submitLanternCommand).mockRejectedValueOnce(
      new Error("Response lost"),
    );
    const form = container.querySelector<HTMLFormElement>(
      'form[aria-label="Register a roadmap item"]',
    )!;
    await submitForm(form);
    expect(container.textContent).toContain("Response lost");
    vi.mocked(submitLanternCommand).mockResolvedValueOnce(
      Response.json({
        result: { replayed: true, item: { id: roadmapItemId } },
      }),
    );
    await submitForm(form);
    const [first, second] = vi.mocked(submitLanternCommand).mock.calls;
    expect(first).toEqual(second);
    expect(first?.[0]).toMatchObject({
      type: "product_roadmap_item.create",
      applicationId,
      input: {
        originEvidenceId: evidenceId,
        feedbackProposal: {
          feedbackId: feedbackOption.id,
          feedbackVersion: 3,
          goalCommitmentId: goalOption.id,
          prediction: "A clearer weekly view improves activation",
          alternatives: ["Keep the current workflow"],
          uncertainty: "One report is not prevalence",
        },
      },
    });
    expect(container.textContent).toContain("already registered");
    root.unmount();
  });

  it("shows proposal uncertainty and the exact acceptance target without treating a proposal as a commit", () => {
    const proposal = {
      schemaVersion: "1.0.0" as const,
      feedbackId: feedbackOption.id,
      feedbackVersion: feedbackOption.version,
      goalCommitmentId: goalOption.id,
      priority: "high" as const,
      prediction: "<script>untrusted</script>",
      alternatives: ["Keep the current workflow"],
      uncertainty: "No causal evidence yet",
    };
    const html = renderToStaticMarkup(
      <OperatorRoadmapItem
        detail={{
          ...emptyItemDetail,
          item: { ...roadmapItem, feedbackProposal: proposal },
          acceptanceTarget: goalOption,
        }}
      />,
    );
    expect(html).toContain("signup_rate to 0.5 ratio in 30 days");
    expect(html).toContain("No causal evidence yet");
    expect(html).toContain("Alternative: Keep the current workflow");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>untrusted");
  });

  beforeEach(() => {
    applicationRoadmap.mockReset();
    applicationRoadmapItem.mockReset();
    requireOperatorUser.mockReset();
    refresh.mockReset();
    notFound.mockClear();
    vi.mocked(submitLanternCommand).mockReset();
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  it("shows the empty-list copy when no roadmap items exist", () => {
    const html = renderToStaticMarkup(
      <OperatorRoadmap roadmap={emptyRoadmap} />,
    );

    expect(html).toContain("No roadmap items yet.");
  });

  it("renders populated items with their accepted decision or lack thereof", () => {
    const html = renderToStaticMarkup(
      <OperatorRoadmap roadmap={populatedRoadmap} />,
    );

    expect(html).toContain("Reduce onboarding drop-off");
    expect(html).toContain("Accepted decision: commit");
    expect(html).toContain("Improve retention");
    expect(html).toContain("No accepted decision");
    expect(html).toContain(
      `/applications/${applicationId}/roadmap/${roadmapItemId}`,
    );
  });

  it("shows the empty-history copy when an item has no decisions", () => {
    const html = renderToStaticMarkup(
      <OperatorRoadmapItem detail={emptyItemDetail} />,
    );

    expect(html).toContain("No decisions recorded yet.");
  });

  it("shows an empty-evidence guard instead of the create form when no evidence exists", () => {
    const html = renderToStaticMarkup(
      <OperatorRoadmap roadmap={emptyRoadmap} />,
    );

    expect(html).toContain(
      "Record evidence for this application before registering a",
    );
    expect(html).not.toContain("Register item");
  });

  it("shows an empty-evidence guard instead of the decision form when no evidence exists", () => {
    const html = renderToStaticMarkup(
      <OperatorRoadmapItem
        detail={{ ...emptyItemDetail, evidenceOptions: [] }}
      />,
    );

    expect(html).toContain(
      "Record evidence for this application before requesting a",
    );
    expect(html).not.toContain("Submit decision");
  });

  it("distinguishes accepted from refused decisions and shows refusal reason codes", () => {
    const html = renderToStaticMarkup(
      <OperatorRoadmapItem detail={populatedItemDetail} />,
    );

    expect(html).toContain("accepted");
    expect(html).toContain("refused");
    expect(html).toContain("Refused: roadmap_item_already_decided");
  });

  it("shows the supersession chain and pre-fills supersedesDecisionId from the active decision", async () => {
    const html = renderToStaticMarkup(
      <OperatorRoadmapItem detail={populatedItemDetail} />,
    );
    expect(html).toContain(`Supersedes: ${refusedDecisionId}`);
    expect(html).toContain("already has an active accepted decision");
    expect(html).toContain(acceptedDecisionId);

    vi.mocked(submitLanternCommand).mockResolvedValue(
      Response.json(
        { result: { decision: { verdict: "accepted" }, replayed: false } },
        { status: 200 },
      ),
    );
    const { container, root } = renderItem(populatedItemDetail);
    fillDecisionForm(container);
    await submitForm(
      container.querySelector<HTMLFormElement>(
        'form[aria-label="Request a decision"]',
      )!,
    );

    expect(submitLanternCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "product_roadmap_decision.decide",
        input: expect.objectContaining({
          supersedesDecisionId: acceptedDecisionId,
        }),
      }),
      expect.any(String),
    );
    root.unmount();
  });

  it("labels a refused verdict as refused, never as committed", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      Response.json(
        {
          result: {
            decision: {
              verdict: "refused",
              reasonCodes: ["supersedes_target_not_active"],
            },
            replayed: false,
          },
        },
        { status: 200 },
      ),
    );
    const { container, root } = renderItem(emptyItemDetail);
    fillDecisionForm(container);
    await submitForm(
      container.querySelector<HTMLFormElement>(
        'form[aria-label="Request a decision"]',
      )!,
    );

    expect(container.textContent).toContain(
      "Decision refused — see decision history for reason codes.",
    );
    expect(container.textContent).not.toContain("Decision accepted.");
    root.unmount();
  });

  it("keeps the operator message and does not refresh on a transport failure", async () => {
    vi.mocked(submitLanternCommand).mockRejectedValue(
      new Error("network request failed"),
    );
    const { container, root } = renderItem(emptyItemDetail);
    fillDecisionForm(container);
    await submitForm(
      container.querySelector<HTMLFormElement>(
        'form[aria-label="Request a decision"]',
      )!,
    );

    expect(container.textContent).toContain("network request failed");
    expect(refresh).not.toHaveBeenCalled();
    root.unmount();
  });

  it("retains the idempotency key across a repeated submission after a failure", async () => {
    vi.mocked(submitLanternCommand).mockRejectedValue(
      new Error("network request failed"),
    );
    const { container, root } = renderItem(emptyItemDetail);
    fillDecisionForm(container);
    const form = container.querySelector<HTMLFormElement>(
      'form[aria-label="Request a decision"]',
    )!;
    await submitForm(form);
    await submitForm(form);

    const calls = vi.mocked(submitLanternCommand).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0]?.[1]).toBe(calls[1]?.[1]);
    expect(
      (calls[0]?.[0] as { input: { requestId: string } }).input.requestId,
    ).toBe((calls[1]?.[0] as { input: { requestId: string } }).input.requestId);
    root.unmount();
  });

  it("shows a client-side error and never submits when evidence is not selected", async () => {
    const { container, root } = renderItem(emptyItemDetail);
    const rationale = container.querySelector<HTMLTextAreaElement>(
      'form[aria-label="Request a decision"] textarea',
    )!;
    changeInput(rationale, "Backed by activation drop-off metric");
    await submitForm(
      container.querySelector<HTMLFormElement>(
        'form[aria-label="Request a decision"]',
      )!,
    );

    expect(submitLanternCommand).not.toHaveBeenCalled();
    expect(container.textContent).toMatch(/invalid/i);
    root.unmount();
  });

  it("authenticates and reads the roadmap scoped to the requested application", async () => {
    applicationRoadmap.mockResolvedValue(populatedRoadmap);

    const page = await RoadmapPage({
      params: Promise.resolve({ applicationId }),
    });
    const html = renderToStaticMarkup(page);

    expect(requireOperatorUser).toHaveBeenCalledWith(
      `/applications/${applicationId}/roadmap`,
    );
    expect(applicationRoadmap).toHaveBeenCalledWith(applicationId);
    expect(applicationRoadmap).not.toHaveBeenCalledWith(otherApplicationId);
    expect(html).toContain("Reduce onboarding drop-off");
  });

  it("returns a scoped 404 when the application has no roadmap", async () => {
    applicationRoadmap.mockResolvedValue(null);

    await expect(
      RoadmapPage({ params: Promise.resolve({ applicationId }) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(notFound).toHaveBeenCalled();
  });

  it("does not read the roadmap when authentication rejects", async () => {
    requireOperatorUser.mockRejectedValue(new Error("redirect"));

    await expect(
      RoadmapPage({ params: Promise.resolve({ applicationId }) }),
    ).rejects.toThrow("redirect");
    expect(applicationRoadmap).not.toHaveBeenCalled();
  });

  it("returns a scoped 404 when the roadmap item is missing or belongs to another application", async () => {
    applicationRoadmapItem.mockResolvedValue(null);

    await expect(
      RoadmapItemPage({
        params: Promise.resolve({ applicationId, roadmapItemId }),
      }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(applicationRoadmapItem).toHaveBeenCalledWith(
      applicationId,
      roadmapItemId,
    );
    expect(notFound).toHaveBeenCalled();
  });

  it("does not read the roadmap item when authentication rejects", async () => {
    requireOperatorUser.mockRejectedValue(new Error("redirect"));

    await expect(
      RoadmapItemPage({
        params: Promise.resolve({ applicationId, roadmapItemId }),
      }),
    ).rejects.toThrow("redirect");
    expect(applicationRoadmapItem).not.toHaveBeenCalled();
  });
});

function renderItem(detail: ApplicationRoadmapItem) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  flushSync(() => root.render(<OperatorRoadmapItem detail={detail} />));
  return { container, root };
}

function fillDecisionForm(container: HTMLElement) {
  const selects = container.querySelectorAll<HTMLSelectElement>(
    'form[aria-label="Request a decision"] select',
  );
  const evidence = selects[1]!; // [0] is the action select, [1] is cited evidence
  changeInput(evidence, evidenceId);
  const rationale = container.querySelector<HTMLTextAreaElement>(
    'form[aria-label="Request a decision"] textarea',
  )!;
  changeInput(rationale, "Backed by activation drop-off metric");
}

function changeInput(
  element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
) {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : element instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");
  descriptor?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

async function submitForm(form: HTMLFormElement) {
  await act(async () => {
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    await Promise.resolve();
  });
}
