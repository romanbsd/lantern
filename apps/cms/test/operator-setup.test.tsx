/// <reference lib="dom" />

// @vitest-environment jsdom

import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { ApplicationSetup } from "@lantern/db";
import { publicForumSourceProfile } from "@lantern/adapters/public-forum-source-profile";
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
  repositoryBindings: [],
  repositoryConnections: [],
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
  it("saves a disabled, application-scoped public forum reader with exact read permissions", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const { container } = renderSetup();
    const provider = container.querySelector<HTMLInputElement>(
      `#integration-provider-${applicationId}`,
    )!;
    changeInput(provider, "public-forum");
    expect(
      container.querySelector<HTMLInputElement>(
        `#integration-account-${applicationId}`,
      )?.value,
    ).toBe("https://permies.com");
    expect(container.textContent).toContain("exact HTTPS origin");
    expect(container.textContent).toContain("saved disabled");
    provider.form?.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    await Promise.resolve();
    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toMatchObject({
      type: "integration_connection.create",
      applicationId,
      input: {
        enabled: false,
        scope: "application",
        provider: "public-forum",
        capabilities: ["marketing.scout"],
        grantedScopes: ["public_forum.read"],
        secretRef: null,
        accountIdentity: "https://permies.com",
        manifestRevision: publicForumSourceProfile.revision,
      },
    });
  });

  it("reviews public forum repair inertly and applies the exact scoped patch only on request", async () => {
    vi.mocked(submitLanternCommand)
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Temporary relay failure" }), {
          status: 503,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
      );
    const connectionId = "e2222222-2222-4222-8222-222222222222";
    const { container } = renderSetup({
      ...setup,
      integrationConnections: [
        {
          id: connectionId,
          scope: "application",
          provider: "public-forum",
          displayName: "Existing forum connection",
          accountIdentity: "https://legacy.example",
          secretRef: "OLD_FORUM_SECRET",
          enabled: false,
          healthStatus: "misconfigured",
          lastCheckedAt: "2026-11-01T00:00:00.000Z",
        },
      ],
    });
    const review = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Review public forum repair",
    )!;
    review.click();
    flushSync(() => {});
    expect(container.textContent).toContain(publicForumSourceProfile.origin);
    expect(container.textContent).toContain("marketing.scout");
    expect(container.textContent).toContain("public_forum.read");
    expect(container.textContent).toContain("Secret: none");
    expect(container.textContent).toContain(publicForumSourceProfile.revision);
    expect(container.textContent).toContain("health unchecked");
    expect(vi.mocked(submitLanternCommand)).not.toHaveBeenCalled();

    const apply = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Apply repair",
    ) as HTMLButtonElement;
    apply.click();
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Temporary relay failure"),
    );
    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toEqual({
      type: "integration_connection.update",
      applicationId,
      connectionId,
      input: {
        accountIdentity: publicForumSourceProfile.origin,
        capabilities: ["marketing.scout"],
        grantedScopes: ["public_forum.read"],
        secretRef: null,
        manifestRevision: publicForumSourceProfile.revision,
      },
    });
    const firstKey = vi.mocked(submitLanternCommand).mock.calls[0]?.[1];
    expect(firstKey).toBeDefined();
    apply.click();
    await vi.waitFor(() =>
      expect(vi.mocked(submitLanternCommand)).toHaveBeenCalledTimes(2),
    );
    expect(vi.mocked(submitLanternCommand).mock.calls[1]?.[1]).toBe(firstKey);
  });

  it("refuses enabled and portfolio forum repair and leaves other providers unchanged", () => {
    const { container } = renderSetup({
      ...setup,
      integrationConnections: [
        {
          id: "f2222222-2222-4222-8222-222222222222",
          scope: "application",
          provider: "public-forum",
          displayName: "Forum",
          accountIdentity: publicForumSourceProfile.origin,
          secretRef: null,
          enabled: true,
          healthStatus: "healthy",
          lastCheckedAt: null,
        },
        {
          id: "a2222222-2222-4222-8222-222222222222",
          scope: "application",
          provider: "app-market-mcp",
          displayName: "Other provider",
          accountIdentity: "apple-public-market",
          secretRef: null,
          enabled: false,
          healthStatus: "unchecked",
          lastCheckedAt: null,
        },
        {
          id: "b2222222-2222-4222-8222-222222222222",
          scope: "portfolio",
          provider: "public-forum",
          displayName: "Shared forum",
          accountIdentity: publicForumSourceProfile.origin,
          secretRef: null,
          enabled: false,
          healthStatus: "unchecked",
          lastCheckedAt: null,
        },
      ],
    });
    const reviews = Array.from(container.querySelectorAll("button")).filter(
      (button) => button.textContent === "Review public forum repair",
    );
    expect(reviews).toHaveLength(1);
    reviews[0]!.click();
    flushSync(() => {});
    expect(container.textContent).toContain(
      "Disable this application-scoped public forum connection before reviewing its repair.",
    );
    expect(container.textContent).not.toContain("Repair preview");
    expect(vi.mocked(submitLanternCommand)).not.toHaveBeenCalled();
  });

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

  it("shows unchecked connection health and queues a scoped health check", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const connectionId = "e2222222-2222-4222-8222-222222222222";
    const { container } = renderSetup({
      ...setup,
      integrationConnections: [
        {
          id: connectionId,
          scope: "application",
          provider: "app-market-mcp",
          displayName: "Public Apple market",
          accountIdentity: "apple-public-market",
          secretRef: null,
          enabled: true,
          healthStatus: "unchecked",
          lastCheckedAt: null,
        },
      ],
    });
    expect(container.textContent).toContain("Health: unchecked");
    const check = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "Check health",
    )!;
    check.click();
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Health check queued."),
    );
    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toMatchObject({
      type: "integration_connection.check",
      applicationId,
      input: { connectionId },
    });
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

  it("does not claim an AppTweak collection was queued after an HTTP rejection", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValueOnce(
      new Response(JSON.stringify({ message: "Connection is not healthy" }), {
        status: 409,
      }),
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
      "mushroom growing",
    );
    container
      .querySelector<HTMLFormElement>(
        `form[data-section="apptweak-keywords-${applicationId}"]`,
      )!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Connection is not healthy"),
    );
    expect(container.textContent).not.toContain(
      "ASO keyword collection queued.",
    );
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

  it("shows a market queue rejection instead of false success", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "ApplicationNotActive" }), {
        status: 409,
      }),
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
    container
      .querySelector<HTMLFormElement>(
        `form[data-section="app-market-${applicationId}"]`,
      )!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() =>
      expect(container.textContent).toContain("ApplicationNotActive"),
    );
    expect(container.textContent).not.toContain(
      "Market map collection queued.",
    );
  });

  it("selects a newly added public market connection without another operator click", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const { container, root } = renderSetup();
    flushSync(() => {
      root.render(
        <OperatorSetup
          setup={{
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
          }}
        />,
      );
    });
    changeInput(
      container.querySelector<HTMLInputElement>(
        `#app-market-keyword-${applicationId}`,
      )!,
      "mushroom growing",
    );
    container
      .querySelector<HTMLFormElement>(
        `form[data-section="app-market-${applicationId}"]`,
      )!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Market map collection queued."),
    );
    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toMatchObject({
      input: { connectionId: "e2222222-2222-4222-8222-222222222222" },
    });
  });

  it("falls back when the selected public market connection disappears on refresh", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const connection = {
      id: "e2222222-2222-4222-8222-222222222222",
      scope: "application" as const,
      provider: "app-market-mcp",
      displayName: "Public Apple market",
      accountIdentity: "apple-public-market",
      secretRef: null,
      enabled: true,
      healthStatus: "healthy" as const,
      lastCheckedAt: "2026-09-08T10:00:00.000Z",
    };
    const { container, root } = renderSetup({
      ...setup,
      integrationConnections: [connection],
    });
    const replacementId = "e3333333-3333-4333-8333-333333333333";
    flushSync(() => {
      root.render(
        <OperatorSetup
          setup={{
            ...setup,
            integrationConnections: [{ ...connection, id: replacementId }],
          }}
        />,
      );
    });
    changeInput(
      container.querySelector<HTMLInputElement>(
        `#app-market-keyword-${applicationId}`,
      )!,
      "mushroom growing",
    );
    container
      .querySelector<HTMLFormElement>(
        `form[data-section="app-market-${applicationId}"]`,
      )!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Market map collection queued."),
    );
    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toMatchObject({
      input: { connectionId: replacementId },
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

  it("does not claim a market scan plan was installed after an HTTP rejection", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "ApplicationNotActive" }), {
        status: 409,
      }),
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
    container
      .querySelector<HTMLFormElement>(
        `form[data-section="app-market-scan-plan-${applicationId}"]`,
      )!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() =>
      expect(container.textContent).toContain("ApplicationNotActive"),
    );
    expect(container.textContent).not.toContain(
      "Seven market scan templates installed.",
    );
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
  describe("GitHub repositories", () => {
    const connectionId = "e3333333-3333-4333-8333-333333333333";
    const bindingId = "b4444444-4444-4444-8444-444444444444";
    const repositoryIdentity = "github://installations/42/repositories/1001";
    const binding: ApplicationSetup["repositoryBindings"][number] = {
      id: bindingId,
      connectionId,
      connectionDisplayName: "Spore GitHub",
      repositoryIdentity,
      owner: "spore",
      name: "app",
      allowedBaseBranches: ["main"],
      allowedWorkflows: ["ci"],
      issueProject: null,
      enabled: false,
      version: 3,
      updatedAt: "2026-09-20T10:00:00.000Z",
      collection: {
        provider: "github",
        stream: `repository_ci.github.${bindingId}`,
        status: "failed",
        watermarkAt: null,
        lastAttemptAt: "2026-09-20T11:00:00.000Z",
        lastSuccessAt: null,
        freshUntil: null,
        errorCode: "rate_limited",
        errorMessage: "slow down",
      },
      latestRun: {
        id: "c5555555-5555-4555-8555-555555555555",
        status: "failed",
        createdAt: "2026-09-20T11:00:00.000Z",
      },
    };
    const githubSetup: ApplicationSetup = {
      ...setup,
      integrationConnections: [
        {
          id: connectionId,
          scope: "application",
          provider: "github",
          displayName: "Spore GitHub",
          accountIdentity: repositoryIdentity,
          secretRef: "LANTERN_GITHUB_TOKEN_SECRET",
          enabled: true,
          healthStatus: "healthy",
          lastCheckedAt: null,
        },
      ],
      repositoryConnections: [
        { id: connectionId, displayName: "Spore GitHub", repositoryIdentity },
      ],
      repositoryBindings: [binding],
    };

    function section(container: HTMLElement) {
      return container.querySelector<HTMLElement>(
        'section[aria-label="GitHub repositories"]',
      )!;
    }

    function button(root: HTMLElement, label: string) {
      return Array.from(root.querySelectorAll("button")).find(
        (candidate) => candidate.textContent === label,
      ) as HTMLButtonElement;
    }

    it("shows binding policy and collection status without secret references", () => {
      const repositories = section(renderSetup(githubSetup).container);
      const text = repositories.textContent ?? "";
      expect(text).toContain("spore/app");
      expect(text).toContain(repositoryIdentity);
      expect(text).toContain("disabled · v3");
      expect(text).toContain("failed");
      expect(text).toContain("rate_limited");
      expect(repositories.innerHTML).not.toContain(
        "LANTERN_GITHUB_TOKEN_SECRET",
      );
      expect(button(repositories, "Collect now").disabled).toBe(true);
    });

    it("retains the create request id across an ambiguous retry and resets it after success", async () => {
      vi.mocked(submitLanternCommand)
        .mockRejectedValueOnce(new Error("connection closed"))
        .mockResolvedValue(
          new Response(JSON.stringify({ ok: true }), { status: 200 }),
        );
      const repositories = section(
        renderSetup({ ...githubSetup, repositoryBindings: [] }).container,
      );
      const prefix = `#repository-new-${applicationId}`;
      changeInput(repositories.querySelector(`${prefix}-owner`)!, " spore ");
      changeInput(repositories.querySelector(`${prefix}-name`)!, "app");
      changeInput(
        repositories.querySelector(`${prefix}-branches`)!,
        "release, main",
      );
      const form = repositories.querySelector("form")!;
      const submit = () =>
        form.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
      submit();
      await vi.waitFor(() =>
        expect(repositories.textContent).toContain("connection closed"),
      );
      submit();
      await vi.waitFor(() =>
        expect(repositories.textContent).toContain(
          "Repository binding created.",
        ),
      );
      submit();
      await vi.waitFor(() =>
        expect(vi.mocked(submitLanternCommand)).toHaveBeenCalledTimes(3),
      );

      const commands = vi
        .mocked(submitLanternCommand)
        .mock.calls.map((call) => call[0] as { input: { requestId: string } });
      expect(commands[0]).toEqual({
        type: "repository_ci.binding.create",
        applicationId,
        input: {
          requestId: commands[0]!.input.requestId,
          connectionId,
          repositoryIdentity,
          owner: "spore",
          name: "app",
          allowedBaseBranches: ["release", "main"],
          allowedWorkflows: [],
          issueProject: null,
        },
      });
      expect(commands[1]).toEqual(commands[0]);
      expect(commands[2]!.input.requestId).not.toBe(
        commands[0]!.input.requestId,
      );
    });

    it("starts a new request id when the operator changes the payload", async () => {
      vi.mocked(submitLanternCommand).mockResolvedValue(
        new Response(JSON.stringify({ message: "stale" }), { status: 409 }),
      );
      const repositories = section(renderSetup(githubSetup).container);
      const form = repositories.querySelector<HTMLFormElement>(
        `[data-repository-binding="${bindingId}"] form`,
      )!;
      const submit = () =>
        form.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
      submit();
      await vi.waitFor(() =>
        expect(repositories.textContent).toContain("stale"),
      );
      changeInput(
        repositories.querySelector(`#repository-${bindingId}-workflows`)!,
        "ci, release",
      );
      submit();
      await vi.waitFor(() =>
        expect(vi.mocked(submitLanternCommand)).toHaveBeenCalledTimes(2),
      );

      const commands = vi
        .mocked(submitLanternCommand)
        .mock.calls.map((call) => call[0] as { input: { requestId: string } });
      expect(commands[0]).toMatchObject({
        type: "repository_ci.binding.update",
        applicationId,
        bindingId,
        input: { expectedVersion: 3, allowedWorkflows: ["ci"] },
      });
      expect(commands[1]).toMatchObject({
        input: { allowedWorkflows: ["ci", "release"] },
      });
      expect(commands[1]!.input.requestId).not.toBe(
        commands[0]!.input.requestId,
      );
    });

    it("enables with the expected version and queues bounded collection", async () => {
      vi.mocked(submitLanternCommand).mockResolvedValue(
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
      );
      const repositories = section(
        renderSetup({
          ...githubSetup,
          repositoryBindings: [
            binding,
            {
              ...binding,
              id: "b6666666-6666-4666-8666-666666666666",
              enabled: true,
            },
          ],
        }).container,
      );
      const [disabled, enabled] = Array.from(
        repositories.querySelectorAll<HTMLElement>("[data-repository-binding]"),
      );
      button(disabled!, "Enable").click();
      await vi.waitFor(() =>
        expect(disabled!.textContent).toContain("Repository enabled."),
      );
      button(enabled!, "Collect now").click();
      await vi.waitFor(() =>
        expect(enabled!.textContent).toContain("Collection queued."),
      );

      const commands = vi.mocked(submitLanternCommand).mock.calls;
      expect(commands[0]?.[0]).toMatchObject({
        type: "repository_ci.binding.enabled",
        bindingId,
        input: { expectedVersion: 3, enabled: true },
      });
      expect(commands[1]?.[0]).toMatchObject({
        type: "repository_ci.collection.queue",
        bindingId: "b6666666-6666-4666-8666-666666666666",
        input: {
          pageSize: 50,
          pageLimit: 5,
          itemLimit: 200,
          freshnessHours: 24,
        },
      });
    });

    it("re-seeds the edit form from a refreshed version and keeps the save status", async () => {
      vi.mocked(submitLanternCommand).mockResolvedValue(
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
      );
      const { container, root } = renderSetup(githubSetup);
      const repositories = section(container);
      const workflows = () =>
        repositories.querySelector<HTMLInputElement>(
          `#repository-${bindingId}-workflows`,
        )!;
      changeInput(workflows(), "release, ci");
      repositories
        .querySelector<HTMLFormElement>(
          `[data-repository-binding="${bindingId}"] form`,
        )!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
      await vi.waitFor(() =>
        expect(repositories.textContent).toContain("Repository policy saved."),
      );

      flushSync(() => {
        root.render(
          <OperatorSetup
            setup={{
              ...githubSetup,
              repositoryBindings: [
                { ...binding, version: 4, allowedWorkflows: ["ci", "release"] },
              ],
            }}
          />,
        );
      });

      expect(workflows().value).toBe("ci, release");
      expect(repositories.textContent).toContain("Repository policy saved.");
      expect(repositories.textContent).toContain("v4");
    });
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
