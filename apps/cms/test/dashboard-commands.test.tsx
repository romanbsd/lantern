/// <reference lib="dom" />

// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type {
  ApplicationLearning,
  ApplicationMeasurement,
  ApplicationSetup,
} from "@lantern/db";
import {
  ApplicationConfigurationSchema,
  OpportunityPlanningSnapshotSchema,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { submitLanternCommand } from "../src/lantern-command-endpoint.js";
import { CreateApplicationControls } from "../src/components/DashboardCommands.js";
import { OperatorLearning } from "../src/components/OperatorLearning.js";
import { OperatorMeasurement } from "../src/components/OperatorMeasurement.js";
import { OperatorSetup } from "../src/components/OperatorSetup.js";

const refreshMock = vi.fn();

const configuration = ApplicationConfigurationSchema.parse({
  productSummary: "A test application.",
});
const planningOpportunityId = "11111111-2222-4222-8222-222222222222";
const opportunityPlanning = OpportunityPlanningSnapshotSchema.parse({
  policy: null,
  rankings: [
    {
      opportunityId: planningOpportunityId,
      opportunity: {
        id: planningOpportunityId,
        applicationId: "11111111-1111-4111-8111-111111111111",
        observedAt: "2026-09-05T08:00:00.000Z",
        observationIds: ["22222222-2222-4222-8222-222222222222"],
        audience: "Curious beginners",
        topic: "First-week guidance",
        whyNow: "Recent reviews show early confusion.",
        productConnection: "Improves onboarding.",
        suggestedHypothesis: "A guided week improves activation.",
        estimatedHalfLifeDays: 30,
        confidence: 0.8,
        risk: "low",
      },
      evaluation: null,
      disposition: null,
    },
  ],
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    refresh: refreshMock,
  }),
}));

vi.mock("../src/lantern-command-endpoint.js", () => ({
  submitLanternCommand: vi.fn(),
}));

async function renderCommands() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  flushSync(() => {
    root.render(<CreateApplicationControls />);
  });
  await waitForNextTick();
  return { container, root };
}

function learningForAlpha(
  planning: ApplicationLearning["opportunityPlanning"] = {
    policy: null,
    rankings: [],
  },
): ApplicationLearning {
  return {
    id: "app-1",
    name: "Alpha",
    opportunityPlanning: planning,
    lifecycle: {
      experiments: { draft: 0, running: 0, concluded: 0 },
      latestLearning: null,
    },
    productFeedback: [],
    learningPromotions: [],
    experimentDecisions: [],
    experimentDecisionMaterializations: [],
    decisionWorkspace: {
      experiments: [],
      measurementPlans: [],
      admittedMeasurements: [],
    },
    memoryQuality: {
      windowDays: 30,
      recallCount: 0,
      candidateCount: 0,
      returnedCount: 0,
      staleCandidateCount: 0,
      supersededCandidateCount: 0,
      policyFilteredCandidateCount: 0,
      assessedReturnedCount: 0,
      irrelevantReturnedCount: 0,
      contradictoryReturnedCount: 0,
      staleCandidateRate: null,
      supersededCandidateRate: null,
      policyFilteredCandidateRate: null,
      assessmentCoverageRate: null,
      irrelevantReturnedRate: null,
      contradictoryReturnedRate: null,
    },
  };
}

async function renderLearning(learning: ApplicationLearning) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  flushSync(() => {
    root.render(<OperatorLearning learning={learning} />);
  });
  await waitForNextTick();
  return { container, root };
}

const emptyChartWindow = {
  applicationId: "app-1",
  range: {
    start: "2026-08-10T00:00:00.000Z",
    end: "2026-09-07T00:00:00.000Z",
    timezone: "UTC",
  },
  spend: null,
  metrics: [],
  collectors: [],
} as const;

function measurementForAlpha(
  connections: ApplicationMeasurement["integrationConnections"],
): ApplicationMeasurement {
  return {
    playListingObservationPlan: {
      plan: null,
      evidenceId: null,
      sourceAgeDays: null,
      notReadyReasons: ["no_csv_observations"],
    },
    id: "11111111-1111-4111-8111-111111111111",
    name: "Alpha",
    collections: [],
    integrationConnections: connections,
  };
}

async function renderMeasurement(measurement: ApplicationMeasurement) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  flushSync(() => {
    root.render(
      <OperatorMeasurement
        measurement={measurement}
        chartWindow={emptyChartWindow}
      />,
    );
  });
  await waitForNextTick();
  return { container, root };
}

function setupForAlpha(
  overrides: Partial<ApplicationSetup> = {},
): ApplicationSetup {
  return {
    id: "app-1",
    name: "Alpha",
    slug: "alpha",
    status: "active",
    onboardingState: "active",
    configuration,
    controls: {
      modelActionsEnabled: true,
      externalActionsEnabled: false,
      publishingEnabled: true,
    },
    monthlyLimitMicros: "4500000000",
    readiness: {
      activation: { target: "activation", ready: true, issues: [] },
    },
    integrationConnections: [],
    schedules: [],
    repositoryBindings: [],
    repositoryConnections: [],
    ...overrides,
  };
}

async function renderSetup(value: ApplicationSetup = setupForAlpha()) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  flushSync(() => {
    root.render(<OperatorSetup setup={value} />);
  });
  await waitForNextTick();
  return { container, root };
}

function confirmNamed(container: HTMLElement, name: string) {
  const input = container.querySelector<HTMLInputElement>(
    `input[name="${name}"]`,
  )!;
  input.click();
}

function changeSelect(element: HTMLSelectElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(
    HTMLSelectElement.prototype,
    "value",
  );
  descriptor?.set?.call(element, value);
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

function changeInput(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) {
  const descriptor = Object.getOwnPropertyDescriptor(
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype,
    "value",
  );
  descriptor?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

function changeCheckbox(element: HTMLInputElement, checked: boolean) {
  const descriptor = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "checked",
  );
  descriptor?.set?.call(element, checked);
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

function submitForm(form: HTMLFormElement) {
  const submitEvent = new Event("submit", { bubbles: true, cancelable: true });
  form.dispatchEvent(submitEvent);
  return waitForNextTick();
}

function clickButton(element: HTMLElement) {
  element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  return waitForNextTick();
}

function waitForNextTick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function waitForCommandCall() {
  for (let attempt = 0; attempt < 10; attempt++) {
    if (vi.mocked(submitLanternCommand).mock.calls.length > 0) {
      return;
    }
    await waitForNextTick();
  }
  throw new Error("submitLanternCommand was not called");
}

beforeEach(() => {
  refreshMock.mockClear();
  vi.mocked(submitLanternCommand).mockReset();
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("DashboardCommands", () => {
  it("stages an application connection disabled without dispatching a health check", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      Response.json({ ok: true }),
    );
    const { container, root } = await renderSetup();
    const button = Array.from(container.querySelectorAll("button")).find(
      (entry) => entry.textContent?.trim() === "Save disabled connection",
    );
    expect(button).toBeDefined();
    await submitForm(button!.closest("form")!);
    await waitForCommandCall();
    expect(submitLanternCommand).toHaveBeenCalledTimes(1);
    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toMatchObject({
      type: "integration_connection.create",
      applicationId: "app-1",
      input: { enabled: false, scope: "application" },
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);
    root.unmount();
  });

  it("installs the standard weekly opportunity review cadence", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const { container } = await renderSetup();
    const button = container.querySelector<HTMLButtonElement>(
      '[data-command="install-opportunity-review-app-1"]',
    );
    expect(button).not.toBeNull();
    await clickButton(button!);
    await waitForCommandCall();
    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toEqual({
      type: "opportunity_review_cadence.install",
      applicationId: "app-1",
      input: { requestId: expect.any(String) as string },
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it("submits an idempotent customer voice privacy request", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const { container } = await renderSetup();
    const form = container.querySelector<HTMLFormElement>(
      'form[aria-label="Apply customer voice privacy request"]',
    )!;
    changeInput(
      form.querySelector<HTMLInputElement>("#customer-voice-evidence-app-1")!,
      "82828282-8282-4282-8282-828282828282",
    );
    changeSelect(
      form.querySelector<HTMLSelectElement>(
        "#customer-voice-privacy-action-app-1",
      )!,
      "delete",
    );
    changeInput(
      form.querySelector<HTMLTextAreaElement>(
        "#customer-voice-privacy-reason-app-1",
      )!,
      "Customer requested deletion",
    );
    confirmNamed(container, "confirm-privacy");
    await submitForm(form);
    await waitForCommandCall();

    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toEqual({
      type: "customer_voice.privacy_request",
      applicationId: "app-1",
      input: {
        requestId: expect.stringMatching(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
        ),
        evidenceId: "82828282-8282-4282-8282-828282828282",
        action: "delete",
        reason: "Customer requested deletion",
      },
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it("submits identity-free product feedback and versioned triage", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const { container } = await renderLearning(learningForAlpha());
    const submit = container.querySelector<HTMLFormElement>(
      'form[aria-label="Submit product feedback"]',
    )!;
    changeInput(
      submit.querySelector<HTMLTextAreaElement>(
        "#product-feedback-text-app-1",
      )!,
      "Please add calendar export",
    );
    changeSelect(
      submit.querySelector<HTMLSelectElement>(
        "#product-feedback-category-app-1",
      )!,
      "feature_request",
    );
    changeSelect(
      submit.querySelector<HTMLSelectElement>(
        "#product-feedback-platform-app-1",
      )!,
      "ios",
    );
    changeInput(
      submit.querySelector<HTMLInputElement>(
        "#product-feedback-version-app-1",
      )!,
      "2.4.0",
    );
    await submitForm(submit);
    await waitForCommandCall();
    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toMatchObject({
      type: "product_feedback.submit",
      applicationId: "app-1",
      input: {
        text: "Please add calendar export",
        category: "feature_request",
        platform: "ios",
        locale: null,
        appVersion: "2.4.0",
      },
    });
    expect(
      vi.mocked(submitLanternCommand).mock.calls[0]?.[0],
    ).not.toHaveProperty("input.email");

    vi.mocked(submitLanternCommand).mockClear();
    const triage = container.querySelector<HTMLFormElement>(
      'form[aria-label="Triage product feedback"]',
    )!;
    changeInput(
      triage.querySelector<HTMLInputElement>("#product-feedback-id-app-1")!,
      "33333333-3333-4333-8333-333333333333",
    );
    changeInput(
      triage.querySelector<HTMLInputElement>(
        "#product-feedback-expected-version-app-1",
      )!,
      "3",
    );
    changeSelect(
      triage.querySelector<HTMLSelectElement>(
        "#product-feedback-status-app-1",
      )!,
      "planned",
    );
    changeSelect(
      triage.querySelector<HTMLSelectElement>(
        "#product-feedback-priority-app-1",
      )!,
      "high",
    );
    changeInput(
      triage.querySelector<HTMLTextAreaElement>(
        "#product-feedback-triage-reason-app-1",
      )!,
      "Validated need",
    );
    await submitForm(triage);
    await waitForCommandCall();
    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toMatchObject({
      type: "product_feedback.triage",
      feedbackId: "33333333-3333-4333-8333-333333333333",
      input: {
        expectedVersion: 3,
        status: "planned",
        priority: "high",
        reason: "Validated need",
      },
    });
  });

  it("keeps a rejected customer voice privacy request visible for correction", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(
        JSON.stringify({
          message: "Current customer voice evidence was not found",
        }),
        { status: 404 },
      ),
    );
    const { container } = await renderSetup();
    const form = container.querySelector<HTMLFormElement>(
      'form[aria-label="Apply customer voice privacy request"]',
    )!;
    changeInput(
      form.querySelector<HTMLInputElement>("#customer-voice-evidence-app-1")!,
      "85858585-8585-4585-8585-858585858585",
    );
    changeInput(
      form.querySelector<HTMLTextAreaElement>(
        "#customer-voice-privacy-reason-app-1",
      )!,
      "Customer requested suppression",
    );
    confirmNamed(container, "confirm-privacy");
    await submitForm(form);
    await waitForCommandCall();

    expect(form.textContent).toContain(
      "Current customer voice evidence was not found",
    );
    expect(refreshMock).not.toHaveBeenCalled();
    expect(
      form.querySelector<HTMLInputElement>("#customer-voice-evidence-app-1")
        ?.value,
    ).toBe("85858585-8585-4585-8585-858585858585");
  });

  it("queues a competitor claim as a sourced, expiring observation", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const { container } = await renderSetup();
    const form = container.querySelector<HTMLFormElement>(
      'form[aria-label="Record competitor source claim"]',
    )!;
    changeInput(
      form.querySelector<HTMLInputElement>("#market-claim-competitor-app-1")!,
      "Cap Club",
    );
    changeInput(
      form.querySelector<HTMLInputElement>("#market-claim-product-app-1")!,
      "Daily Dose",
    );
    changeInput(
      form.querySelector<HTMLTextAreaElement>("#market-claim-text-app-1")!,
      "The source says users can track daily microdoses.",
    );
    changeInput(
      form.querySelector<HTMLInputElement>("#market-claim-url-app-1")!,
      "https://competitor.example/features",
    );
    changeInput(
      form.querySelector<HTMLInputElement>("#market-claim-title-app-1")!,
      "Features",
    );
    // datetime-local can hold a DOM value before React receives a change event.
    form.querySelector<HTMLInputElement>(
      "#market-claim-observed-app-1",
    )!.value = "2026-09-05T08:00";
    form.querySelector<HTMLInputElement>(
      "#market-claim-published-app-1",
    )!.value = "2026-09-04T08:00";
    await submitForm(form);
    await waitForCommandCall();

    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toEqual({
      type: "market_claim.queue",
      applicationId: "app-1",
      input: {
        competitorName: "Cap Club",
        productName: "Daily Dose",
        claim: "The source says users can track daily microdoses.",
        sourceUrl: "https://competitor.example/features",
        sourceTitle: "Features",
        observedAt: new Date("2026-09-05T08:00").toISOString(),
        sourcePublishedAt: new Date("2026-09-04T08:00").toISOString(),
        confidence: 0.7,
        freshnessDays: 30,
      },
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it("pauses and manually runs a durable schedule", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const { container } = await renderSetup(
      setupForAlpha({
        schedules: [
          {
            id: "71717171-7171-4717-8717-717171717171",
            name: "Daily research",
            capability: "marketing.research",
            cronExpression: "0 9 * * *",
            timezone: "UTC",
            enabled: true,
            version: 3,
            nextRunAt: "2026-09-05T09:00:00.000Z",
            lastRunId: null,
            skippedOccurrences: "0",
          },
        ],
      }),
    );
    const scheduleSection = container.querySelector<HTMLElement>(
      'section[aria-label="Application schedules"]',
    )!;
    const buttons = Array.from(scheduleSection.querySelectorAll("button"));
    await clickButton(
      buttons.find((button) => button.textContent === "Pause")!,
    );
    await waitForCommandCall();
    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toEqual({
      type: "schedule.update",
      applicationId: "app-1",
      scheduleId: "71717171-7171-4717-8717-717171717171",
      expectedVersion: 3,
      input: { enabled: false },
    });

    expect(scheduleSection.textContent).toContain("Enabled");
    await clickButton(
      buttons.find((button) => button.textContent === "Run now…")!,
    );
    // Run now asks first; nothing is queued until confirmed.
    expect(vi.mocked(submitLanternCommand)).toHaveBeenCalledTimes(1);
    expect(scheduleSection.textContent).toContain("Run Daily research now?");
    await clickButton(
      Array.from(scheduleSection.querySelectorAll("button")).find(
        (button) => button.textContent === "Confirm run",
      )!,
    );
    expect(vi.mocked(submitLanternCommand).mock.calls[1]?.[0]).toMatchObject({
      type: "schedule.run_now",
      applicationId: "app-1",
      scheduleId: "71717171-7171-4717-8717-717171717171",
      input: { requestId: expect.any(String) as string },
    });
    expect(refreshMock).toHaveBeenCalledTimes(2);
  });

  it("keeps the Run now request id only while the outcome is unknown", async () => {
    vi.mocked(submitLanternCommand)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "Upstream unavailable" }), {
          status: 503,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: "Kill switch is off" }), {
          status: 409,
        }),
      )
      .mockResolvedValue(
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
      );
    const { container } = await renderSetup(
      setupForAlpha({
        schedules: [
          {
            id: "71717171-7171-4717-8717-717171717171",
            name: "Daily research",
            capability: "marketing.research",
            cronExpression: "0 9 * * *",
            timezone: "UTC",
            enabled: true,
            version: 3,
            nextRunAt: "2026-09-05T09:00:00.000Z",
            lastRunId: null,
            skippedOccurrences: "0",
          },
        ],
      }),
    );
    const section = container.querySelector<HTMLElement>(
      'section[aria-label="Application schedules"]',
    )!;
    const byText = (text: string) =>
      Array.from(section.querySelectorAll("button")).find(
        (button) => button.textContent === text,
      )!;
    const runOnce = async () => {
      await clickButton(byText("Run now…"));
      await clickButton(byText("Confirm run"));
    };
    const requestIdOf = (call: number) =>
      (
        vi.mocked(submitLanternCommand).mock.calls[call]?.[0] as {
          input: { requestId: string };
        }
      ).input.requestId;

    await runOnce();
    expect(section.textContent).toContain("Failed to fetch");
    await runOnce();
    expect(section.textContent).toContain("Upstream unavailable");
    await runOnce();
    expect(section.textContent).toContain("Kill switch is off");
    expect(refreshMock).not.toHaveBeenCalled();
    await runOnce();
    await runOnce();

    expect(submitLanternCommand).toHaveBeenCalledTimes(5);
    // Unknown outcomes (lost response, 5xx) reuse the id the server dedupes on.
    expect(requestIdOf(1)).toBe(requestIdOf(0));
    expect(requestIdOf(2)).toBe(requestIdOf(0));
    // A 4xx is definite; the next Run now is a new logical run.
    expect(requestIdOf(3)).not.toBe(requestIdOf(0));
    // So is confirmed success.
    expect(requestIdOf(4)).not.toBe(requestIdOf(3));
    expect(refreshMock).toHaveBeenCalledTimes(2);
  });

  it("confirms before resuming a paused schedule and allows cancel", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const { container } = await renderSetup(
      setupForAlpha({
        schedules: [
          {
            id: "71717171-7171-4717-8717-717171717171",
            name: "Daily research",
            capability: "marketing.research",
            cronExpression: "0 9 * * *",
            timezone: "UTC",
            enabled: false,
            version: 3,
            nextRunAt: "2026-09-05T09:00:00.000Z",
            lastRunId: null,
            skippedOccurrences: "0",
          },
        ],
      }),
    );
    const section = container.querySelector<HTMLElement>(
      'section[aria-label="Application schedules"]',
    )!;
    const byText = (text: string) =>
      Array.from(section.querySelectorAll("button")).find(
        (button) => button.textContent === text,
      )!;
    expect(section.textContent).toContain("Paused");
    expect(byText("Run now…").disabled).toBe(true);

    await clickButton(byText("Resume…"));
    await clickButton(byText("Cancel"));
    expect(submitLanternCommand).not.toHaveBeenCalled();

    await clickButton(byText("Resume…"));
    await clickButton(byText("Confirm resume"));
    await waitForCommandCall();
    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toEqual({
      type: "schedule.update",
      applicationId: "app-1",
      scheduleId: "71717171-7171-4717-8717-717171717171",
      expectedVersion: 3,
      input: { enabled: true },
    });
  });

  it("queues a bounded GA4 conversion report with explicit coverage caveats", async () => {
    let acknowledge!: (response: Response) => void;
    vi.mocked(submitLanternCommand).mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          acknowledge = resolve;
        }),
    );
    const { container } = await renderMeasurement(
      measurementForAlpha([
        {
          id: "e1111111-1111-4111-8111-111111111111",
          scope: "application",
          provider: "google-analytics-data",
          displayName: "Spore GA4",
          accountIdentity: "properties/508823119",
          secretRef: "SPORE_GA4_SERVICE_ACCOUNT_JSON",
          enabled: true,
          healthStatus: "healthy",
          lastCheckedAt: "2026-09-03T00:00:00.000Z",
        },
      ]),
    );
    const form = container.querySelector<HTMLFormElement>(
      'form[aria-label="Collect GA4 for google-analytics-data"]',
    )!;
    changeSelect(
      form.querySelector<HTMLSelectElement>(
        "#ga4-report-e1111111-1111-4111-8111-111111111111",
      )!,
      "conversions",
    );
    await waitForNextTick();
    changeInput(
      form.querySelector<HTMLInputElement>(
        "#ga4-streams-e1111111-1111-4111-8111-111111111111",
      )!,
      "12345, 67890",
    );
    changeInput(
      form.querySelector<HTMLInputElement>(
        "#ga4-conversions-e1111111-1111-4111-8111-111111111111",
      )!,
      "purchase, onboarding_completed",
    );
    changeInput(
      form.querySelector<HTMLInputElement>(
        "#ga4-coverage-e1111111-1111-4111-8111-111111111111",
      )!,
      "0.75",
    );
    await submitForm(form);
    await waitForCommandCall();

    expect(form.textContent).toContain("Submitting request…");
    expect(
      Array.from(
        form.querySelectorAll<
          HTMLInputElement | HTMLSelectElement | HTMLButtonElement
        >("input,select,button"),
      ).every((control) => control.disabled),
    ).toBe(true);
    await submitForm(form);
    expect(submitLanternCommand).toHaveBeenCalledOnce();
    const queued = vi.mocked(submitLanternCommand).mock.calls[0]![0];
    if (queued.type !== "ga4_collection.queue")
      throw new Error("Unexpected fixture command");
    acknowledge(
      Response.json({
        result: {
          id: "20202020-2020-4020-8020-202020202020",
          applicationId: queued.applicationId,
          capability: "measurement.collect.ga4",
          input: queued.input,
        },
      }),
    );
    await waitForNextTick();

    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toEqual({
      type: "ga4_collection.queue",
      requestId: expect.any(String),
      applicationId: "11111111-1111-4111-8111-111111111111",
      input: {
        connectionId: "e1111111-1111-4111-8111-111111111111",
        stream: "conversions",
        metrics: ["keyEvents", "totalUsers"],
        dimensions: ["eventName", "streamId"],
        dataStreamIds: ["12345", "67890"],
        conversionEvents: ["onboarding_completed", "purchase"],
        lookbackDays: 28,
        overlapDays: 3,
        freshnessHours: 48,
        rowLimit: 1_000,
        identityCoverage: 0.75,
        attributionConfidence: 0.6,
        consentCaveat:
          "GA4 contains only events the application sent under its telemetry consent policy; unobserved users are not represented.",
        coverageCaveat:
          "Configured identity coverage estimate: 0.75. Cross-device behavior may remain fragmented.",
      },
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it("queues a bounded confidential Search Console query report", async () => {
    vi.mocked(submitLanternCommand).mockImplementation(async (command) =>
      Response.json({
        result: {
          id: "30303030-3030-4030-8030-303030303030",
          applicationId:
            "applicationId" in command ? command.applicationId : null,
          capability: "measurement.collect.search_console",
          input: "input" in command ? command.input : null,
        },
      }),
    );
    const connectionId = "e2222222-2222-4222-8222-222222222222";
    const { container } = await renderMeasurement(
      measurementForAlpha([
        {
          id: connectionId,
          scope: "application",
          provider: "google-search-console",
          displayName: "Spore Search Console",
          accountIdentity: "sc-domain:spore.example",
          secretRef: "SPORE_SEARCH_CONSOLE_SERVICE_ACCOUNT_JSON",
          enabled: true,
          healthStatus: "healthy",
          lastCheckedAt: "2026-09-03T00:00:00.000Z",
        },
      ]),
    );
    const form = container.querySelector<HTMLFormElement>(
      'form[aria-label="Collect Search Console for google-search-console"]',
    )!;
    changeSelect(
      form.querySelector<HTMLSelectElement>(
        `#search-console-report-${connectionId}`,
      )!,
      "queries",
    );
    changeSelect(
      form.querySelector<HTMLSelectElement>(
        `#search-console-type-${connectionId}`,
      )!,
      "image",
    );
    changeInput(
      form.querySelector<HTMLInputElement>(
        `#search-console-coverage-${connectionId}`,
      )!,
      "0.72",
    );
    await submitForm(form);
    await waitForCommandCall();

    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toEqual({
      type: "search_console_collection.queue",
      requestId: expect.any(String),
      applicationId: "11111111-1111-4111-8111-111111111111",
      input: {
        connectionId,
        stream: "queries",
        metrics: ["clicks", "ctr", "impressions", "position"],
        dimensions: ["country", "device", "page", "query"],
        searchType: "image",
        aggregationType: "auto",
        rowLimit: 1_000,
        expectedSiteUrl: "sc-domain:spore.example",
        lookbackDays: 28,
        overlapDays: 5,
        reportingLagDays: 3,
        freshnessHours: 72,
        coverageConfidence: 0.72,
        attributionConfidence: 0.9,
        privacyCaveat:
          "Search queries may contain sensitive user intent; raw responses are confidential and must remain application-scoped.",
        coverageCaveat:
          "Search Console returns top rows only; this bounded queries report requests at most 1000 rows. Missing rows are unknown, not zero.",
      },
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it("queues a bounded Apple purchases report", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const connectionId = "e3333333-3333-4333-8333-333333333333";
    const accountIdentity =
      "apps/1234567890/analyticsReportRequests/01234567-89ab-cdef-0123-456789abcdef";
    const { container } = await renderMeasurement(
      measurementForAlpha([
        {
          id: connectionId,
          scope: "application",
          provider: "apple-app-store-connect",
          displayName: "Spore App Store",
          accountIdentity,
          secretRef: "SPORE_APP_STORE_CONNECT_JSON",
          enabled: true,
          healthStatus: "healthy",
          lastCheckedAt: "2026-09-03T00:00:00.000Z",
        },
      ]),
    );
    const form = container.querySelector<HTMLFormElement>(
      'form[aria-label="Collect store reports for apple-app-store-connect"]',
    )!;
    changeSelect(
      form.querySelector<HTMLSelectElement>(`#store-report-${connectionId}`)!,
      "purchases",
    );
    changeInput(
      form.querySelector<HTMLInputElement>(`#store-coverage-${connectionId}`)!,
      "0.82",
    );
    await submitForm(form);
    await waitForCommandCall();

    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toEqual({
      type: "store_report_collection.queue",
      applicationId: "11111111-1111-4111-8111-111111111111",
      input: {
        connectionId,
        provider: "apple-app-store-connect",
        expectedAccountIdentity: accountIdentity,
        reportKind: "purchases",
        lookbackDays: 28,
        overlapDays: 5,
        reportingLagDays: 3,
        freshnessHours: 72,
        rowLimit: 1_250,
        segmentLimit: 20,
        compressedByteLimit: 320 * 1_024,
        decompressedByteLimit: 2 * 1_024 * 1_024,
        coverageConfidence: 0.82,
        attributionConfidence: 0.9,
        privacyCaveat:
          "Apple may suppress or noise low-volume analytics to preserve user privacy.",
        coverageCaveat:
          "Apple reports can arrive late or be corrected; missing rows are unknown, not zero.",
      },
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it("queues Google Play quality collection with the exact package binding", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const connectionId = "e4444444-4444-4444-8444-444444444444";
    const { container } = await renderMeasurement(
      measurementForAlpha([
        {
          id: connectionId,
          scope: "application",
          provider: "google-play-console",
          displayName: "Spore Google Play",
          accountIdentity: "applications/com.example.spore",
          secretRef: "SPORE_GOOGLE_PLAY_JSON",
          enabled: true,
          healthStatus: "healthy",
          lastCheckedAt: "2026-09-03T00:00:00.000Z",
        },
      ]),
    );
    const form = container.querySelector<HTMLFormElement>(
      'form[aria-label="Collect store reports for google-play-console"]',
    )!;
    await submitForm(form);
    await waitForCommandCall();

    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toMatchObject({
      type: "store_report_collection.queue",
      applicationId: "11111111-1111-4111-8111-111111111111",
      input: {
        provider: "google-play-console",
        expectedAccountIdentity: "applications/com.example.spore",
        reportKind: "quality",
        privacyCaveat: expect.stringContaining("raw reviews"),
        coverageCaveat: expect.stringContaining("unknown, not zero"),
      },
    });

    const customerVoiceForm = container.querySelector<HTMLFormElement>(
      'form[aria-label="Collect customer voice for google-play-console"]',
    )!;
    changeInput(
      customerVoiceForm.querySelector<HTMLInputElement>(
        `#customer-voice-sensitive-${connectionId}`,
      )!,
      "microdose, diagnosis",
    );
    await submitForm(customerVoiceForm);
    await waitForCommandCall();
    expect(vi.mocked(submitLanternCommand).mock.calls[1]?.[0]).toMatchObject({
      type: "customer_voice_collection.queue",
      applicationId: "11111111-1111-4111-8111-111111111111",
      input: {
        provider: "google-play-console",
        expectedAccountIdentity: "applications/com.example.spore",
        sensitiveTerms: ["microdose", "diagnosis"],
        pageLimit: 5,
        itemLimit: 500,
      },
    });
  });

  it("queues a configured first-party feedback feed without a false health action", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const connectionId = "e4545454-4545-4454-8454-454545454545";
    const endpoint = "https://feedback.example.com/lantern/v1/customer-voice";
    const { container } = await renderMeasurement(
      measurementForAlpha([
        {
          id: connectionId,
          scope: "application",
          provider: "customer-voice-feed",
          displayName: "Spore feedback feed",
          accountIdentity: endpoint,
          secretRef: "SPORE_FEEDBACK_FEED_TOKEN",
          enabled: true,
          healthStatus: "unchecked",
          lastCheckedAt: null,
        },
      ]),
    );
    const form = container.querySelector<HTMLFormElement>(
      'form[aria-label="Collect customer voice for customer-voice-feed"]',
    )!;
    changeSelect(
      form.querySelector<HTMLSelectElement>(
        `#customer-voice-kind-${connectionId}`,
      )!,
      "support_summary",
    );
    changeInput(
      form.querySelector<HTMLInputElement>(
        `#customer-voice-terms-${connectionId}`,
      )!,
      "https://feedback.example.com/privacy",
    );
    changeInput(
      form.querySelector<HTMLInputElement>(
        `#customer-voice-sensitive-${connectionId}`,
      )!,
      "diagnosis",
    );
    await submitForm(form);
    await waitForCommandCall();
    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toMatchObject({
      type: "customer_voice_collection.queue",
      applicationId: "11111111-1111-4111-8111-111111111111",
      input: {
        provider: "customer-voice-feed",
        expectedAccountIdentity: endpoint,
        sourceKind: "support_summary",
        termsReference: "https://feedback.example.com/privacy",
        sensitiveTerms: ["diagnosis"],
      },
    });
    expect(
      Array.from(container.querySelectorAll("button")).some(
        (button) => button.textContent === "Check health",
      ),
    ).toBe(false);
  });

  it("queues Chatwoot support themes without exposing a health action", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const connectionId = "e5656565-5656-4565-8565-565656565656";
    const accountIdentity = "https://support.example.com/api/v1/accounts/42";
    const { container } = await renderMeasurement(
      measurementForAlpha([
        {
          id: connectionId,
          scope: "application",
          provider: "chatwoot",
          displayName: "Spore support themes",
          accountIdentity,
          secretRef: "SPORE_CHATWOOT_API_TOKEN",
          enabled: true,
          healthStatus: "unchecked",
          lastCheckedAt: null,
        },
      ]),
    );
    const form = container.querySelector<HTMLFormElement>(
      'form[aria-label="Collect customer voice for chatwoot"]',
    )!;
    changeSelect(
      form.querySelector<HTMLSelectElement>(
        `#chatwoot-status-${connectionId}`,
      )!,
      "open",
    );
    changeInput(
      form.querySelector<HTMLInputElement>(`#chatwoot-labels-${connectionId}`)!,
      "billing, app_crash, billing",
    );
    changeInput(
      form.querySelector<HTMLInputElement>(`#chatwoot-terms-${connectionId}`)!,
      "https://support.example.com/privacy",
    );

    await submitForm(form);
    await waitForCommandCall();

    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toMatchObject({
      type: "customer_voice_collection.queue",
      applicationId: "11111111-1111-4111-8111-111111111111",
      input: {
        provider: "chatwoot",
        expectedAccountIdentity: accountIdentity,
        conversationStatus: "open",
        themeLabels: ["billing", "app_crash"],
        termsReference: "https://support.example.com/privacy",
      },
    });
    expect(container.textContent).toContain(
      "Message bodies, contacts, senders, and attachments are ignored.",
    );
    expect(
      Array.from(container.querySelectorAll("button")).some(
        (button) => button.textContent === "Check health",
      ),
    ).toBe(false);
  });

  it("queues Google Play earnings export with the exact bucket and package binding", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const connectionId = "e5555555-5555-4555-8555-555555555555";
    const accountIdentity =
      "buckets/pubsite_prod_rev_0123456789/applications/com.example.spore";
    const { container } = await renderMeasurement(
      measurementForAlpha([
        {
          id: connectionId,
          scope: "application",
          provider: "google-play-cloud-storage",
          displayName: "Spore Google Play exports",
          accountIdentity,
          secretRef: "SPORE_GOOGLE_PLAY_EXPORT_JSON",
          enabled: true,
          healthStatus: "healthy",
          lastCheckedAt: "2026-09-03T00:00:00.000Z",
        },
      ]),
    );
    const form = container.querySelector<HTMLFormElement>(
      'form[aria-label="Collect store reports for google-play-cloud-storage"]',
    )!;
    changeSelect(
      form.querySelector<HTMLSelectElement>(`#store-report-${connectionId}`)!,
      "purchases",
    );
    await submitForm(form);
    await waitForCommandCall();

    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toMatchObject({
      type: "store_report_collection.queue",
      applicationId: "11111111-1111-4111-8111-111111111111",
      input: {
        provider: "google-play-cloud-storage",
        expectedAccountIdentity: accountIdentity,
        reportKind: "purchases",
        privacyCaveat: expect.stringContaining("financial"),
        coverageCaveat: expect.stringContaining("unknown, not zero"),
      },
    });
  });

  it("rejects out-of-range GA4 coverage before queuing", async () => {
    const { container } = await renderMeasurement(
      measurementForAlpha([
        {
          id: "e1111111-1111-4111-8111-111111111111",
          scope: "application",
          provider: "google-analytics-data",
          displayName: "Spore GA4",
          accountIdentity: "properties/508823119",
          secretRef: "SPORE_GA4_SERVICE_ACCOUNT_JSON",
          enabled: true,
          healthStatus: "healthy",
          lastCheckedAt: "2026-09-03T00:00:00.000Z",
        },
      ]),
    );
    const form = container.querySelector<HTMLFormElement>(
      'form[aria-label="Collect GA4 for google-analytics-data"]',
    )!;
    changeInput(
      form.querySelector<HTMLInputElement>(
        "#ga4-coverage-e1111111-1111-4111-8111-111111111111",
      )!,
      "1.5",
    );
    await submitForm(form);
    await waitForNextTick();

    expect(vi.mocked(submitLanternCommand)).not.toHaveBeenCalled();
    expect(container.textContent).toContain(
      "Coverage and attribution confidence must be between 0 and 1.",
    );
  });

  it("keeps collector command errors on the measurement page", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      Response.json(
        { readiness: { issues: [{ message: "Property is unauthorized" }] } },
        { status: 422 },
      ),
    );
    const { container } = await renderMeasurement(
      measurementForAlpha([
        {
          id: "e1111111-1111-4111-8111-111111111111",
          scope: "application",
          provider: "google-analytics-data",
          displayName: "Spore GA4",
          accountIdentity: "properties/508823119",
          secretRef: "SPORE_GA4_SERVICE_ACCOUNT_JSON",
          enabled: true,
          healthStatus: "healthy",
          lastCheckedAt: "2026-09-03T00:00:00.000Z",
        },
      ]),
    );
    await submitForm(
      container.querySelector<HTMLFormElement>(
        'form[aria-label="Collect GA4 for google-analytics-data"]',
      )!,
    );
    await waitForCommandCall();

    expect(container.textContent).toContain("outcome not confirmed");
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it("surfaces collector network and unreadable HTTP failures", async () => {
    vi.mocked(submitLanternCommand).mockRejectedValue(
      new Error("network request failed"),
    );
    const connection = {
      id: "e1111111-1111-4111-8111-111111111111",
      scope: "application" as const,
      provider: "google-analytics-data",
      displayName: "Spore GA4",
      accountIdentity: "properties/508823119",
      secretRef: "SPORE_GA4_SERVICE_ACCOUNT_JSON",
      enabled: true,
      healthStatus: "healthy",
      lastCheckedAt: "2026-09-03T00:00:00.000Z",
    };
    const first = await renderMeasurement(measurementForAlpha([connection]));
    await submitForm(
      first.container.querySelector<HTMLFormElement>(
        'form[aria-label="Collect GA4 for google-analytics-data"]',
      )!,
    );
    await waitForNextTick();
    await waitForNextTick();
    expect(first.container.textContent).toContain("outcome not confirmed");

    document.body.innerHTML = "";
    vi.mocked(submitLanternCommand).mockReset();
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response("nope", { status: 500 }),
    );
    const second = await renderMeasurement(measurementForAlpha([connection]));
    await submitForm(
      second.container.querySelector<HTMLFormElement>(
        'form[aria-label="Collect GA4 for google-analytics-data"]',
      )!,
    );
    await waitForCommandCall();
    expect(second.container.textContent).toContain("outcome not confirmed");

    document.body.innerHTML = "";
    vi.mocked(submitLanternCommand).mockReset();
    vi.mocked(submitLanternCommand).mockResolvedValue(
      Response.json({ message: "queue is paused" }, { status: 409 }),
    );
    const third = await renderMeasurement(measurementForAlpha([connection]));
    await submitForm(
      third.container.querySelector<HTMLFormElement>(
        'form[aria-label="Collect GA4 for google-analytics-data"]',
      )!,
    );
    await waitForCommandCall();
    expect(third.container.textContent).toContain("outcome not confirmed");

    document.body.innerHTML = "";
    vi.mocked(submitLanternCommand).mockReset();
    vi.mocked(submitLanternCommand).mockResolvedValue(
      Response.json({ error: "provider unavailable" }, { status: 503 }),
    );
    const fourth = await renderMeasurement(measurementForAlpha([connection]));
    await submitForm(
      fourth.container.querySelector<HTMLFormElement>(
        'form[aria-label="Collect GA4 for google-analytics-data"]',
      )!,
    );
    await waitForCommandCall();
    expect(fourth.container.textContent).toContain("outcome not confirmed");

    document.body.innerHTML = "";
    vi.mocked(submitLanternCommand).mockReset();
    vi.mocked(submitLanternCommand).mockRejectedValue("nope");
    const fifth = await renderMeasurement(measurementForAlpha([connection]));
    await submitForm(
      fifth.container.querySelector<HTMLFormElement>(
        'form[aria-label="Collect GA4 for google-analytics-data"]',
      )!,
    );
    await waitForNextTick();
    await waitForNextTick();
    expect(fifth.container.textContent).toContain("outcome not confirmed");
  });

  it("checks collector health and can disable the connection", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const { container } = await renderMeasurement(
      measurementForAlpha([
        {
          id: "e1111111-1111-4111-8111-111111111111",
          scope: "application",
          provider: "google-analytics-data",
          displayName: "Spore GA4",
          accountIdentity: "properties/508823119",
          secretRef: "SPORE_GA4_SERVICE_ACCOUNT_JSON",
          enabled: true,
          healthStatus: "healthy",
          lastCheckedAt: "2026-09-03T00:00:00.000Z",
        },
      ]),
    );
    const buttons = Array.from(container.querySelectorAll("button"));
    await clickButton(
      buttons.find((button) => button.textContent === "Check health")!,
    );
    await waitForCommandCall();
    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toEqual({
      type: "integration_connection.check",
      applicationId: "11111111-1111-4111-8111-111111111111",
      input: { connectionId: "e1111111-1111-4111-8111-111111111111" },
    });

    await clickButton(
      buttons.find((button) => button.textContent === "Disable")!,
    );
    expect(vi.mocked(submitLanternCommand).mock.calls[1]?.[0]).toEqual({
      type: "integration_connection.enabled",
      applicationId: "11111111-1111-4111-8111-111111111111",
      connectionId: "e1111111-1111-4111-8111-111111111111",
      input: { enabled: false },
    });
    expect(refreshMock).toHaveBeenCalledTimes(2);
  });

  it("enables a disabled collector connection", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const { container } = await renderMeasurement(
      measurementForAlpha([
        {
          id: "e1111111-1111-4111-8111-111111111111",
          scope: "application",
          provider: "google-analytics-data",
          displayName: "Spore GA4",
          accountIdentity: "properties/508823119",
          secretRef: "SPORE_GA4_SERVICE_ACCOUNT_JSON",
          enabled: false,
          healthStatus: "unchecked",
          lastCheckedAt: "not-a-date",
        },
      ]),
    );
    const buttons = Array.from(container.querySelectorAll("button"));
    await clickButton(
      buttons.find((button) => button.textContent === "Enable")!,
    );
    await waitForCommandCall();
    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toMatchObject({
      type: "integration_connection.enabled",
      input: { enabled: true },
    });
  });

  it("rejects out-of-range Search Console and store coverage", async () => {
    const searchId = "e2222222-2222-4222-8222-222222222222";
    const storeId = "e3333333-3333-4333-8333-333333333333";
    const { container } = await renderMeasurement(
      measurementForAlpha([
        {
          id: searchId,
          scope: "application",
          provider: "google-search-console",
          displayName: "Spore Search Console",
          accountIdentity: "sc-domain:spore.example",
          secretRef: "SPORE_SEARCH_CONSOLE_SERVICE_ACCOUNT_JSON",
          enabled: true,
          healthStatus: "healthy",
          lastCheckedAt: null,
        },
        {
          id: storeId,
          scope: "application",
          provider: "apple-app-store-connect",
          displayName: "Spore App Store",
          accountIdentity: "apps/1/analyticsReportRequests/",
          secretRef: "SPORE_APP_STORE_CONNECT_JSON",
          enabled: true,
          healthStatus: "healthy",
          lastCheckedAt: null,
        },
      ]),
    );
    const searchForm = container.querySelector<HTMLFormElement>(
      'form[aria-label="Collect Search Console for google-search-console"]',
    )!;
    changeInput(
      searchForm.querySelector<HTMLInputElement>(
        `#search-console-coverage-${searchId}`,
      )!,
      "-1",
    );
    await submitForm(searchForm);
    const storeForm = container.querySelector<HTMLFormElement>(
      'form[aria-label="Collect store reports for apple-app-store-connect"]',
    )!;
    changeInput(
      storeForm.querySelector<HTMLInputElement>(`#store-coverage-${storeId}`)!,
      "2",
    );
    await submitForm(storeForm);
    await waitForNextTick();

    expect(vi.mocked(submitLanternCommand)).not.toHaveBeenCalled();
    expect(
      Array.from(container.querySelectorAll("p[role='status']")).filter(
        (element) =>
          element.textContent?.includes(
            "Coverage and attribution confidence must be between 0 and 1.",
          ),
      ),
    ).toHaveLength(2);
  });

  it("queues a Search Console pages report by default", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const connectionId = "e2222222-2222-4222-8222-222222222222";
    const { container } = await renderMeasurement(
      measurementForAlpha([
        {
          id: connectionId,
          scope: "application",
          provider: "google-search-console",
          displayName: "Spore Search Console",
          accountIdentity: "sc-domain:spore.example",
          secretRef: "SPORE_SEARCH_CONSOLE_SERVICE_ACCOUNT_JSON",
          enabled: true,
          healthStatus: "healthy",
          lastCheckedAt: null,
        },
      ]),
    );
    await submitForm(
      container.querySelector<HTMLFormElement>(
        'form[aria-label="Collect Search Console for google-search-console"]',
      )!,
    );
    await waitForCommandCall();
    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toMatchObject({
      type: "search_console_collection.queue",
      input: {
        stream: "pages",
        dimensions: ["country", "device", "page"],
        privacyCaveat: expect.stringContaining("aggregated"),
      },
    });
  });

  it("submits exact application.create command body", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const { container } = await renderCommands();
    const form = container.querySelector(
      'form[data-section="command-create-application"]',
    ) as HTMLFormElement;
    const slugInput = container.querySelector<HTMLInputElement>(
      'input[name="create-slug"]',
    )!;
    const nameInput = container.querySelector<HTMLInputElement>(
      'input[name="create-name"]',
    )!;
    const budgetInput = container.querySelector<HTMLInputElement>(
      'input[name="create-monthly-limit"]',
    )!;
    const summaryInput = container.querySelector<HTMLTextAreaElement>(
      'textarea[name="create-product-summary"]',
    )!;
    changeInput(slugInput, "gamma");
    changeInput(nameInput, "Gamma App");
    changeInput(budgetInput, "12.500001");
    changeInput(summaryInput, "Gamma summary");

    await submitForm(form);
    await waitForCommandCall();

    const command = vi.mocked(submitLanternCommand).mock
      .calls[0]?.[0] as PayloadOperatorCommand;
    expect(command).toEqual({
      type: "application.create",
      input: {
        slug: "gamma",
        name: "Gamma App",
        monthlyLimitMicros: "12500001",
        timezone: "UTC",
        configuration: {
          publicHost: null,
          locale: "en",
          productSummary: "Gamma summary",
          supportAutomation: {
            enabled: false,
            endpointIds: [],
            maxAcknowledgementsPerDay: 20,
          },
          analytics: {
            ga4PropertyId: null,
            searchConsoleSiteUrl: null,
            firstPartyAnalyticsId: null,
          },
          contentPolicy: {
            allowedTopics: [],
            forbiddenTopics: [],
          },
          contentReviewPolicy: {
            brandVoice: {
              requiredPhrases: [],
              prohibitedPhrases: [],
            },
            prohibitedClaims: [],
            claimSensitivePhrases: [],
            disclaimerRules: [],
            channelRules: [],
            requiredReviewers: { low: 1, medium: 1, high: 2 },
            modelReviewRequiredFor: ["high"],
          },
          platforms: [],
          packageIdentifiers: {
            iosBundleId: null,
            androidPackageName: null,
          },
          locales: { primary: "en", supported: ["en"] },
          hosts: { primary: null, additional: [] },
          repositories: [],
          releaseArtifacts: { allowedDownloadHosts: [] },
          stores: {
            appleAppId: null,
            googlePlayPackage: null,
            googlePlayOpenTestingTrack: null,
          },
          lifecycleStage: "idea",
          goals: [],
          policyVersions: {},
          rolePackVersions: {},
        },
      },
    });
    expect(form).toBeTruthy();
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it("rejects invalid money input before sending a command", async () => {
    const { container } = await renderCommands();
    const slugInput = container.querySelector<HTMLInputElement>(
      'input[name="create-slug"]',
    )!;
    const nameInput = container.querySelector<HTMLInputElement>(
      'input[name="create-name"]',
    )!;
    const summaryInput = container.querySelector<HTMLTextAreaElement>(
      'textarea[name="create-product-summary"]',
    )!;
    const monthlyInput = container.querySelector<HTMLInputElement>(
      'input[name="create-monthly-limit"]',
    )!;

    changeInput(slugInput, "alpha");
    changeInput(nameInput, "Alpha App");
    changeInput(summaryInput, "summary");
    changeInput(monthlyInput, "1.0000001");

    await submitForm(
      container.querySelector(
        'form[data-section="command-create-application"]',
      ) as HTMLFormElement,
    );

    expect(vi.mocked(submitLanternCommand)).not.toHaveBeenCalled();
    const status = container
      .querySelector('form[data-section="command-create-application"]')
      ?.querySelector("p[aria-live='polite']");
    expect(status?.textContent).toContain("at most six decimal places");
  });

  it("submits exact budget update command body", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const { container } = await renderSetup();
    const budgetInput = container.querySelector<HTMLInputElement>(
      'input[name="command-budget-app-1"]',
    )!;
    changeInput(budgetInput, "12.5");
    await submitForm(
      container.querySelector<HTMLFormElement>(
        'form[data-section="command-budget-app-1"]',
      ) as HTMLFormElement,
    );
    await waitForCommandCall();

    const command = vi.mocked(submitLanternCommand).mock
      .calls[0]?.[0] as PayloadOperatorCommand;
    expect(command).toEqual({
      type: "application.budget_limit.update",
      applicationId: "app-1",
      input: { monthlyLimitMicros: "12500000" },
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it("validates and submits an application profile update", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const profileApplicationId = "11111111-1111-4111-8111-111111111111";
    const { container } = await renderSetup(
      setupForAlpha({ id: profileApplicationId }),
    );
    const profile = container.querySelector<HTMLTextAreaElement>(
      `textarea[name="command-configuration-${profileApplicationId}"]`,
    )!;
    changeInput(
      profile,
      JSON.stringify({ productSummary: "Updated generic profile." }),
    );
    await submitForm(
      container.querySelector<HTMLFormElement>(
        `form[data-section="command-configuration-${profileApplicationId}"]`,
      )!,
    );
    await waitForCommandCall();

    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toEqual({
      type: "application.configuration.update",
      applicationId: profileApplicationId,
      input: {
        configuration: ApplicationConfigurationSchema.parse({
          productSummary: "Updated generic profile.",
        }),
      },
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it("submits exact controls update command body", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const { container } = await renderSetup();
    const modelCheckbox = container.querySelector<HTMLInputElement>(
      'input[name="command-control-model-app-1"]',
    )!;
    const externalCheckbox = container.querySelector<HTMLInputElement>(
      'input[name="command-control-external-app-1"]',
    )!;
    const publishingCheckbox = container.querySelector<HTMLInputElement>(
      'input[name="command-control-publishing-app-1"]',
    )!;
    await clickButton(modelCheckbox);
    await clickButton(externalCheckbox);
    await clickButton(publishingCheckbox);
    confirmNamed(container, "confirm-controls");
    await submitForm(
      container.querySelector<HTMLFormElement>(
        'form[data-section="command-controls-app-1"]',
      ) as HTMLFormElement,
    );
    await waitForCommandCall();

    const command = vi.mocked(submitLanternCommand).mock
      .calls[0]?.[0] as PayloadOperatorCommand;
    expect(command).toEqual({
      type: "application.controls.update",
      applicationId: "app-1",
      input: {
        modelActionsEnabled: false,
        externalActionsEnabled: true,
        publishingEnabled: false,
      },
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it("submits an explicit application lifecycle command", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const { container } = await renderSetup();
    const pause = container.querySelector<HTMLButtonElement>(
      'button[data-command="pause-app-1"]',
    )!;

    await clickButton(pause);
    await waitForCommandCall();

    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toEqual({
      type: "application.lifecycle.transition",
      applicationId: "app-1",
      input: { action: "pause" },
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it("submits ranking policy and opportunity evaluation commands", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const opportunityId = planningOpportunityId;
    const { container } = await renderLearning(
      learningForAlpha(opportunityPlanning),
    );

    changeInput(
      container.querySelector<HTMLInputElement>(
        'input[aria-label="Impact weight"]',
      )!,
      "4",
    );
    await submitForm(
      container.querySelector<HTMLFormElement>(
        'form[aria-label="Configure ranking policy for Alpha"]',
      )!,
    );
    await waitForCommandCall();
    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        type: "opportunity_ranking.policy.configure",
        applicationId: "app-1",
        input: expect.objectContaining({
          requestId: expect.any(String),
          weights: expect.objectContaining({ impact: 4 }),
        }),
      }),
    );

    vi.mocked(submitLanternCommand).mockClear();
    changeInput(
      container.querySelector<HTMLInputElement>(
        'input[aria-label="impact for First-week guidance"]',
      )!,
      "0.9",
    );
    await submitForm(
      container.querySelector<HTMLFormElement>(
        'form[aria-label="Evaluate First-week guidance"]',
      )!,
    );
    await waitForCommandCall();
    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toEqual({
      type: "opportunity.evaluate",
      applicationId: "app-1",
      opportunityId,
      input: {
        requestId: expect.any(String),
        impact: 0.9,
        effort: 0.5,
        fit: 0.5,
      },
    });
  });

  it("rejects an all-zero ranking policy before sending a command", async () => {
    const { container } = await renderLearning(
      learningForAlpha(opportunityPlanning),
    );
    for (const input of container.querySelectorAll<HTMLInputElement>(
      'input[id^="ranking-weight-"]',
    )) {
      changeInput(input, "0");
    }
    await submitForm(
      container.querySelector<HTMLFormElement>(
        'form[aria-label="Configure ranking policy for Alpha"]',
      )!,
    );

    expect(submitLanternCommand).not.toHaveBeenCalled();
    expect(container.textContent).toContain(
      "At least one ranking weight must be positive",
    );
  });

  it("rejects an out-of-range opportunity assessment before sending a command", async () => {
    const { container } = await renderLearning(
      learningForAlpha(opportunityPlanning),
    );
    changeInput(
      container.querySelector<HTMLInputElement>(
        'input[aria-label="impact for First-week guidance"]',
      )!,
      "2",
    );
    await submitForm(
      container.querySelector<HTMLFormElement>(
        'form[aria-label="Evaluate First-week guidance"]',
      )!,
    );

    expect(submitLanternCommand).not.toHaveBeenCalled();
    expect(container.textContent).toContain(
      "Too big: expected number to be <=1",
    );
  });

  it("requires an explicit reason and submits an opportunity disposition", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const opportunityId = planningOpportunityId;
    const { container } = await renderLearning(
      learningForAlpha(opportunityPlanning),
    );
    const accepted = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "Accepted",
    )!;
    await clickButton(accepted);
    expect(submitLanternCommand).not.toHaveBeenCalled();
    expect(container.textContent).toContain("A decision reason is required.");

    changeInput(
      container.querySelector<HTMLTextAreaElement>(
        `textarea[id="decision-reason-${opportunityId}"]`,
      )!,
      "Evidence is strong enough for hypothesis design.",
    );
    await clickButton(accepted);
    await waitForCommandCall();
    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toEqual({
      type: "opportunity.disposition.record",
      applicationId: "app-1",
      opportunityId,
      input: {
        requestId: expect.any(String),
        status: "accepted",
        reason: "Evidence is strong enough for hypothesis design.",
      },
    });
  });

  it("renders an error message on non-2xx command response", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ error: "denied" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      }),
    );

    const { container } = await renderSetup();
    const budgetInput = container.querySelector<HTMLInputElement>(
      'input[name="command-budget-app-1"]',
    )!;
    changeInput(budgetInput, "1");
    await submitForm(
      container.querySelector<HTMLFormElement>(
        'form[data-section="command-budget-app-1"]',
      ) as HTMLFormElement,
    );
    await waitForCommandCall();

    expect(refreshMock).not.toHaveBeenCalled();
    const statusElements = Array.from(
      container.querySelectorAll("p[role='status'][aria-live='polite']"),
    );
    expect(
      statusElements.some((element) => element.textContent?.includes("denied")),
    ).toBe(true);
  });

  it("renders an error on command network rejection", async () => {
    vi.mocked(submitLanternCommand).mockRejectedValue(
      new Error("network request failed"),
    );

    const { container } = await renderCommands();
    const createForm = container.querySelector<HTMLFormElement>(
      'form[data-section="command-create-application"]',
    )!;
    const monthlyInput = container.querySelector<HTMLInputElement>(
      'input[name="create-monthly-limit"]',
    )!;
    const slugInput = container.querySelector<HTMLInputElement>(
      'input[name="create-slug"]',
    )!;
    const nameInput = container.querySelector<HTMLInputElement>(
      'input[name="create-name"]',
    )!;
    const summaryInput = container.querySelector<HTMLTextAreaElement>(
      'textarea[name="create-product-summary"]',
    )!;

    changeInput(slugInput, "failed");
    changeInput(nameInput, "Failed App");
    changeInput(monthlyInput, "11");
    changeInput(summaryInput, "network");
    await submitForm(createForm);

    await waitForCommandCall();

    const status = createForm.querySelector(
      "p[role='status'][aria-live='polite']",
    );
    expect(status?.textContent).toContain("network request failed");
    expect(refreshMock).not.toHaveBeenCalled();
  });
});
