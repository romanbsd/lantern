/// <reference lib="dom" />

// @vitest-environment jsdom

import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { ApplicationSetup } from "@lantern/db";
import { ApplicationConfigurationSchema } from "@lantern/contracts";
import { submitLanternCommand } from "../src/lantern-command-endpoint.js";
import { OperatorSetup } from "../src/components/OperatorSetup.js";
import SetupPage from "../src/app/(operator)/applications/[applicationId]/setup/page.js";

const { applicationSetup, requireOperatorUser, notFound } = vi.hoisted(() => ({
  applicationSetup: vi.fn(),
  requireOperatorUser: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  notFound,
}));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternDashboardStore: () => ({ applicationSetup }),
}));

vi.mock("../src/lantern-command-endpoint.js", () => ({
  submitLanternCommand: vi.fn(),
}));

const applicationId = "11111111-1111-4111-8111-111111111111";

const setup: ApplicationSetup = {
  id: applicationId,
  name: "Spore",
  slug: "spore",
  status: "active",
  onboardingState: "active",
  configuration: ApplicationConfigurationSchema.parse({
    productSummary: "A test application.",
  }),
  controls: {
    modelActionsEnabled: true,
    externalActionsEnabled: true,
    publishingEnabled: true,
  },
  monthlyLimitMicros: "4500000000",
  readiness: {
    activation: { target: "activation", ready: true, issues: [] },
  },
  integrationConnections: [],
  schedules: [],
};

function renderSetup(value: ApplicationSetup = setup, section?: string) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  flushSync(() => {
    root.render(
      <OperatorSetup
        setup={value}
        {...(section === undefined ? {} : { section })}
      />,
    );
  });
  return { container, root };
}

describe("OperatorSetup", () => {
  beforeEach(() => {
    applicationSetup.mockReset();
    requireOperatorUser.mockReset();
    notFound.mockClear();
    vi.mocked(submitLanternCommand).mockReset();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("keeps Archive disabled until the operator confirms", () => {
    const { container } = renderSetup();
    const archive = container.querySelector<HTMLButtonElement>(
      `[data-command="archive-${applicationId}"]`,
    )!;

    expect(archive.disabled).toBe(true);
    expect(container.textContent).toContain("Customer voice privacy request");
    expect(container.textContent).toContain("Redact from operational use");
    expect(container.textContent).toContain("Apply privacy request");

    const confirm = container.querySelector<HTMLInputElement>(
      'input[name="confirm-archive"]',
    )!;
    confirm.click();
    flushSync(() => {});

    expect(archive.disabled).toBe(false);
  });

  it("keeps privacy submit disabled until the operator confirms", () => {
    const { container } = renderSetup();
    const apply = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Apply privacy request",
    ) as HTMLButtonElement;

    expect(apply.disabled).toBe(true);
    const confirm = container.querySelector<HTMLInputElement>(
      'input[name="confirm-privacy"]',
    )!;
    confirm.click();
    flushSync(() => {});
    expect(apply.disabled).toBe(false);
  });

  it("opens only the requested setup section", () => {
    const closed = renderToStaticMarkup(<OperatorSetup setup={setup} />);
    expect(closed).not.toContain('open=""');

    const opened = renderToStaticMarkup(
      <OperatorSetup setup={setup} section="profile" />,
    );
    expect(opened).toContain('open=""');
    expect(opened).toContain("Application profile");
  });

  it("authenticates and reads the page-scoped setup model", async () => {
    applicationSetup.mockResolvedValue(setup);

    const page = await SetupPage({
      params: Promise.resolve({ applicationId }),
      searchParams: Promise.resolve({}),
    });
    const html = renderToStaticMarkup(page);

    expect(requireOperatorUser).toHaveBeenCalledWith(
      `/applications/${applicationId}/setup`,
    );
    expect(applicationSetup).toHaveBeenCalledWith(applicationId);
    expect(html).toContain("Archive");
    expect(html).toContain("Customer voice privacy request");
  });

  it("returns a scoped 404 when the application does not exist", async () => {
    applicationSetup.mockResolvedValue(null);

    await expect(
      SetupPage({
        params: Promise.resolve({ applicationId }),
        searchParams: Promise.resolve({}),
      }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(notFound).toHaveBeenCalled();
  });

  it("rejects invalid profile JSON and money before sending commands", () => {
    const { container } = renderSetup();
    const profile = container.querySelector<HTMLTextAreaElement>(
      `textarea[name="command-configuration-${applicationId}"]`,
    )!;
    changeInput(profile, "{not json");
    container
      .querySelector<HTMLFormElement>(
        `form[data-section="command-configuration-${applicationId}"]`,
      )!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    flushSync(() => {});
    expect(container.textContent).toContain("JSON");

    const budget = container.querySelector<HTMLInputElement>(
      `input[name="command-budget-${applicationId}"]`,
    )!;
    changeInput(budget, "1.0000001");
    container
      .querySelector<HTMLFormElement>(
        `form[data-section="command-budget-${applicationId}"]`,
      )!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    flushSync(() => {});
    expect(container.textContent).toContain("six decimal places");
    expect(vi.mocked(submitLanternCommand)).not.toHaveBeenCalled();
  });

  it("fills collector connection defaults and lists a disabled connection", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const { container } = renderSetup({
      ...setup,
      status: "draft",
      onboardingState: "draft",
      readiness: {
        activation: {
          target: "activation",
          ready: false,
          issues: [
            {
              code: "missing_host",
              path: "publicHost",
              message: "Public host is required.",
            },
          ],
        },
      },
      integrationConnections: [
        {
          id: "e1111111-1111-4111-8111-111111111111",
          scope: "application",
          provider: "google-analytics-data",
          displayName: "Spore GA4",
          accountIdentity: "properties/1",
          secretRef: null,
          enabled: false,
          healthStatus: "unchecked",
          lastCheckedAt: null,
        },
      ],
    });
    expect(container.textContent).toContain("Public host is required.");
    expect(
      container.querySelector(`[data-command="activate-${applicationId}"]`),
    ).toHaveProperty("disabled", true);
    expect(container.textContent).toContain("Enable");

    const provider = container.querySelector<HTMLInputElement>(
      `#integration-provider-${applicationId}`,
    )!;
    for (const value of [
      "google-analytics-data",
      "google-search-console",
      "apple-app-store-connect",
      "apptweak",
      "google-play-console",
      "google-play-cloud-storage",
      "customer-voice-feed",
      "google-pagespeed-insights",
    ]) {
      changeInput(provider, value);
    }

    container
      .querySelector(`[data-command="memory-rebuild-${applicationId}"]`)!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await Promise.resolve();
    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toMatchObject({
      type: "memory.projection.rebuild",
    });
  });

  it("retains the AppTweak idempotency key across an ambiguous retry", async () => {
    vi.mocked(submitLanternCommand)
      .mockRejectedValueOnce(new Error("connection closed"))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
      );
    const { container } = renderSetup({
      ...setup,
      integrationConnections: [
        {
          id: "e1111111-1111-4111-8111-111111111111",
          scope: "application",
          provider: "apptweak",
          displayName: "Lantern AppTweak",
          accountIdentity: "accounts/lantern",
          secretRef: "LANTERN_APPTWEAK_API_KEY",
          enabled: true,
          healthStatus: "healthy",
          lastCheckedAt: "2026-09-08T10:00:00.000Z",
        },
      ],
    });
    changeInput(
      container.querySelector<HTMLInputElement>(
        `#apptweak-keywords-${applicationId}`,
      )!,
      "Microdosing, mushroom growing",
    );
    const form = container.querySelector<HTMLFormElement>(
      `form[data-section="apptweak-keywords-${applicationId}"]`,
    )!;
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() =>
      expect(container.textContent).toContain("connection closed"),
    );
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() =>
      expect(container.textContent).toContain("ASO keyword collection queued"),
    );

    const calls = vi.mocked(submitLanternCommand).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0]?.[0]).toMatchObject({
      type: "apptweak_keyword_metrics_collection.queue",
      applicationId,
      input: {
        accountIdentity: "accounts/lantern",
        keywords: ["Microdosing", "mushroom growing"],
        maxCreditCost: 401,
      },
    });
    expect(calls[1]?.[0]).toMatchObject({
      input: {
        idempotencyKey: (calls[0]?.[0] as { input: { idempotencyKey: string } })
          .input.idempotencyKey,
      },
    });
  });

  it("queues a public market map and retains its idempotency key on retry", async () => {
    vi.mocked(submitLanternCommand)
      .mockRejectedValueOnce(new Error("connection closed"))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
      );
    const { container } = renderSetup({
      ...setup,
      integrationConnections: [
        {
          id: "e2222222-2222-4222-8222-222222222222",
          scope: "application",
          provider: "app-market-mcp",
          displayName: "Public Apple market",
          accountIdentity: "apple-public-market",
          secretRef: null,
          enabled: true,
          healthStatus: "healthy",
          lastCheckedAt: "2026-09-08T10:00:00.000Z",
        },
      ],
    });
    changeInput(
      container.querySelector<HTMLInputElement>(
        `#app-market-keyword-${applicationId}`,
      )!,
      "mushroom growing",
    );
    const form = container.querySelector<HTMLFormElement>(
      `form[data-section="app-market-${applicationId}"]`,
    )!;
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() =>
      expect(container.textContent).toContain("connection closed"),
    );
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Market map collection queued"),
    );

    const calls = vi.mocked(submitLanternCommand).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0]?.[0]).toMatchObject({
      type: "app_market_collection.queue",
      applicationId,
      input: {
        connectionId: "e2222222-2222-4222-8222-222222222222",
        country: "US",
        operation: { kind: "market_map", keyword: "mushroom growing" },
      },
    });
    expect(calls[1]?.[0]).toMatchObject({
      input: {
        idempotencyKey: (calls[0]?.[0] as { input: { idempotencyKey: string } })
          .input.idempotencyKey,
      },
    });
  });

  it("installs a seven-template market scan plan with a stable retry request", async () => {
    vi.mocked(submitLanternCommand)
      .mockRejectedValueOnce(new Error("connection closed"))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
      );
    const { container } = renderSetup({
      ...setup,
      integrationConnections: [
        {
          id: "e2222222-2222-4222-8222-222222222222",
          scope: "application",
          provider: "app-market-mcp",
          displayName: "Public Apple market",
          accountIdentity: "apple-public-market",
          secretRef: null,
          enabled: true,
          healthStatus: "healthy",
          lastCheckedAt: "2026-09-08T10:00:00.000Z",
        },
      ],
    });
    changeInput(
      container.querySelector(`#app-market-plan-market-${applicationId}`)!,
      "mushroom growing",
    );
    changeInput(
      container.querySelector(`#app-market-plan-keywords-${applicationId}`)!,
      "mushroom growing, grow mushrooms",
    );
    changeInput(
      container.querySelector(`#app-market-plan-apps-${applicationId}`)!,
      "123, 456",
    );
    changeInput(
      container.querySelector(`#app-market-plan-studio-${applicationId}`)!,
      "789",
    );
    const form = container.querySelector<HTMLFormElement>(
      `form[data-section="app-market-scan-plan-${applicationId}"]`,
    )!;
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() =>
      expect(container.textContent).toContain("connection closed"),
    );
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() =>
      expect(container.textContent).toContain(
        "Seven market scan templates installed",
      ),
    );

    const calls = vi.mocked(submitLanternCommand).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0]?.[0]).toMatchObject({
      type: "app_market_scan_plan.install",
      applicationId,
      input: {
        connectionId: "e2222222-2222-4222-8222-222222222222",
        country: "US",
        marketKeyword: "mushroom growing",
        keywords: ["mushroom growing", "grow mushrooms"],
        appIds: ["123", "456"],
        studioId: "789",
      },
    });
    expect(calls[1]?.[0]).toMatchObject({
      input: {
        requestId: (calls[0]?.[0] as { input: { requestId: string } }).input
          .requestId,
      },
    });
  });

  it("omits Archive for a retired application", () => {
    const html = renderToStaticMarkup(
      <OperatorSetup setup={{ ...setup, status: "retired" }} />,
    );
    expect(html).not.toContain("Archive");
  });

  it("previews PostHog contract schedules and retains the apply key after ambiguity", async () => {
    const connectionId = "e3333333-3333-4333-8333-333333333333";
    const configured = {
      ...setup,
      configuration: ApplicationConfigurationSchema.parse({
        productSummary: "A test application.",
        analytics: {
          posthogEventSchema: {
            version: "spore-v1",
            events: ["onboarding_completed", "session_started"],
            funnels: [
              {
                key: "activation",
                steps: ["onboarding_completed", "session_started"],
              },
            ],
          },
        },
      }),
      integrationConnections: [
        {
          id: connectionId,
          scope: "application" as const,
          provider: "posthog",
          displayName: "PostHog",
          accountIdentity: "12345",
          secretRef: "LANTERN_POSTHOG_API_KEY_JSON",
          enabled: true,
          healthStatus: "unchecked",
          lastCheckedAt: null,
        },
      ],
    };
    const preview = {
      applicationId,
      eventSchemaVersion: "spore-v1",
      eventSchemaSha256: "a".repeat(64),
      planSha256: "b".repeat(64),
      changes: [
        {
          event: "onboarding_completed",
          name: "PostHog onboarding_completed",
          action: "create",
          cronExpression: "17 2 * * *",
          scheduleId: null,
        },
        {
          event: "onboarding_completed",
          funnelKey: "activation",
          name: "PostHog funnel activation",
          action: "create",
          cronExpression: "12 4 * * *",
          scheduleId: null,
        },
      ],
    };
    vi.mocked(submitLanternCommand)
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ result: preview }), { status: 200 }),
      )
      .mockRejectedValueOnce(new Error("connection closed after dispatch"))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ result: { scheduleIds: [connectionId] } }),
          {
            status: 200,
          },
        ),
      );
    const { container } = renderSetup(configured, "schedules");
    changeInput(
      container.querySelector<HTMLTextAreaElement>(
        `#posthog-plan-consent-${applicationId}`,
      )!,
      "Only consented aggregate events are measured.",
    );
    changeInput(
      container.querySelector<HTMLTextAreaElement>(
        `#posthog-plan-coverage-${applicationId}`,
      )!,
      "Some sessions may be missing.",
    );
    const form = container
      .querySelector(`#posthog-plan-consent-${applicationId}`)!
      .closest("form")!;
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Inspect every event"),
    );
    expect(container.textContent).toContain("funnel activation");
    const section = container.querySelector(
      '[aria-label="PostHog contract collection"]',
    )!;
    const apply = Array.from(section.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("Activate or reconcile"),
    )!;
    expect(apply.disabled).toBe(true);
    const confirm = section.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    )!;
    confirm.click();
    flushSync(() => {});
    expect(apply.disabled).toBe(false);
    apply.click();
    await vi.waitFor(() =>
      expect(container.textContent).toContain(
        "connection closed after dispatch",
      ),
    );
    apply.click();
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Daily collection reconciled"),
    );
    const calls = vi.mocked(submitLanternCommand).mock.calls;
    expect(calls.map((call) => call[0].type)).toEqual([
      "posthog_contract_schedules.preview",
      "posthog_contract_schedules.apply",
      "posthog_contract_schedules.apply",
    ]);
    expect(calls[1]?.[0]).toMatchObject({
      applicationId,
      input: { expectedPlanSha256: preview.planSha256 },
    });
    expect(calls[2]?.[0]).toEqual(calls[1]?.[0]);
    expect(calls[2]?.[1]).toBe(calls[1]?.[1]);
  });
});

function changeInput(
  element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
) {
  const descriptor = Object.getOwnPropertyDescriptor(
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : element instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype,
    "value",
  );
  descriptor?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}
