/// <reference lib="dom" />
// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { ApplicationSetup } from "@lantern/db";
import { ApplicationConfigurationSchema } from "@lantern/contracts";
import { submitLanternCommand } from "../src/lantern-command-endpoint.js";
import { ApplicationProfileForm } from "../src/components/ApplicationProfileForm.js";
import {
  applicationProfileFields,
  applyApplicationProfileFields,
  parseApplicationProfileJson,
} from "../src/operator-ui/application-profile.js";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("../src/lantern-command-endpoint.js", () => ({
  submitLanternCommand: vi.fn(),
}));

const applicationId = "11111111-1111-4111-8111-111111111111";
const configuration = ApplicationConfigurationSchema.parse({
  productSummary: "Original product summary",
  platforms: ["android", "ios"],
  packageIdentifiers: {
    iosBundleId: "com.example.original",
    androidPackageName: "com.example.original",
  },
  goals: [
    {
      slug: "first-goal",
      title: "First goal",
      description: "First description",
      targetMetric: "retention",
    },
    {
      slug: "second-goal",
      title: "Second goal",
      description: "Keep this goal unchanged",
    },
  ],
  policyVersions: { product: "product-v3", safety: "safety-v2" },
  rolePackVersions: { marketing: "marketing-v4", growth: "growth-v1" },
  lifecycleStage: "prelaunch",
  repositories: [{ kind: "source", url: "https://example.com/repo" }],
  analytics: { ga4PropertyId: "properties/123" },
});

const setup: ApplicationSetup = {
  id: applicationId,
  name: "Spore",
  slug: "spore",
  status: "active",
  onboardingState: "active",
  configuration,
  controls: {
    modelActionsEnabled: true,
    externalActionsEnabled: true,
    publishingEnabled: true,
  },
  monthlyLimitMicros: "4500000000",
  readiness: { activation: { target: "activation", ready: true, issues: [] } },
  integrationConnections: [],
  schedules: [],
  repositoryBindings: [],
  repositoryConnections: [],
};

function renderForm(value: ApplicationSetup = setup) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  flushSync(() => root.render(<ApplicationProfileForm setup={value} />));
  return { container, root };
}

function changeValue(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) {
  const setter = Object.getOwnPropertyDescriptor(
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype,
    "value",
  )?.set;
  flushSync(() => {
    setter?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function click(element: HTMLButtonElement) {
  flushSync(() => element.click());
}

async function settle() {
  await vi.waitFor(() => expect(submitLanternCommand).toHaveBeenCalled());
  await Promise.resolve();
}

describe("ApplicationProfileForm", () => {
  beforeEach(() => {
    refresh.mockReset();
    vi.mocked(submitLanternCommand).mockReset();
  });
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("edits common fields while preserving other goals and configuration", () => {
    const fields = applicationProfileFields(configuration);
    const next = ApplicationConfigurationSchema.parse(
      applyApplicationProfileFields(configuration, {
        ...fields,
        productSummary: "Updated summary",
        lifecycleStage: "growth",
        platforms: ["android"],
        androidPackageName: "com.example.updated",
        goalTitle: "Updated first goal",
        productPolicyRevision: "product-v4",
        marketingRoleRevision: "marketing-v5",
      }),
    );

    expect(next.productSummary).toBe("Updated summary");
    expect(next.lifecycleStage).toBe("growth");
    expect(next.platforms).toEqual(["android"]);
    expect(next.packageIdentifiers).toEqual({
      iosBundleId: "com.example.original",
      androidPackageName: "com.example.updated",
    });
    expect(next.goals[0]).toEqual({
      slug: "first-goal",
      title: "Updated first goal",
      description: "First description",
      targetMetric: "retention",
    });
    expect(next.goals[1]).toEqual(configuration.goals[1]);
    expect(next.policyVersions).toEqual({
      product: "product-v4",
      safety: "safety-v2",
    });
    expect(next.rolePackVersions).toEqual({
      marketing: "marketing-v5",
      growth: "growth-v1",
    });
    expect(next.repositories).toEqual(configuration.repositories);
    expect(next.analytics).toEqual(configuration.analytics);
    expect(next.supportAutomation).toEqual(configuration.supportAutomation);
  });

  it("synchronizes guided edits into advanced JSON and scopes the command to this application", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const { container } = renderForm();
    const summary = container.querySelector<HTMLTextAreaElement>(
      '[data-field="product-summary"]',
    )!;
    changeValue(summary, "A better product summary");
    const advanced = container.querySelector<HTMLTextAreaElement>(
      '[data-field="advanced-json"]',
    )!;
    const parsed = parseApplicationProfileJson(advanced.value);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.configuration.productSummary).toBe(
        "A better product summary",
      );
      expect(parsed.configuration.goals[1]).toEqual(configuration.goals[1]);
    }

    click(
      container.querySelector<HTMLButtonElement>(
        `[data-command="update-configuration-${applicationId}"]`,
      )!,
    );
    await settle();
    const [command, idempotencyKey] =
      vi.mocked(submitLanternCommand).mock.calls[0]!;
    expect(command).toMatchObject({
      type: "application.configuration.update",
      applicationId,
      input: { configuration: { productSummary: "A better product summary" } },
    });
    expect(idempotencyKey).toEqual(expect.any(String));
  });

  it("refuses invalid JSON until repaired or explicitly discarded", () => {
    const { container } = renderForm();
    const advanced = container.querySelector<HTMLTextAreaElement>(
      '[data-field="advanced-json"]',
    )!;
    changeValue(advanced, "{not json");
    expect(
      container.querySelector('[data-field="product-summary"]'),
    ).toBeNull();
    expect(container.textContent).toContain("Discard invalid JSON draft");
    expect(
      container.querySelector<HTMLButtonElement>(
        `[data-command="update-configuration-${applicationId}"]`,
      )!.disabled,
    ).toBe(true);
    expect(submitLanternCommand).not.toHaveBeenCalled();

    click(
      container.querySelector<HTMLButtonElement>(
        '[data-action="discard-invalid-profile-json"]',
      )!,
    );
    expect(
      container.querySelector('[data-field="product-summary"]'),
    ).not.toBeNull();
    expect(parseApplicationProfileJson(advanced.value)).toMatchObject({
      ok: true,
    });
  });

  it("does not invent a policy reference when none is configured", () => {
    const noPolicy = ApplicationConfigurationSchema.parse({
      ...configuration,
      policyVersions: { safety: "safety-v2" },
    });
    const fields = applicationProfileFields(noPolicy);
    expect(fields.productPolicyRevision).toBe("");
    const next = ApplicationConfigurationSchema.parse(
      applyApplicationProfileFields(noPolicy, fields),
    );
    expect(next.policyVersions).toEqual({ safety: "safety-v2" });
  });

  it("retains the exact payload and idempotency key after an ambiguous response and blocks edits", async () => {
    let rejectRequest: ((reason?: unknown) => void) | undefined;
    vi.mocked(submitLanternCommand).mockImplementation(
      () =>
        new Promise<Response>((_resolve, reject) => (rejectRequest = reject)),
    );
    const { container } = renderForm();
    click(
      container.querySelector<HTMLButtonElement>(
        `[data-command="update-configuration-${applicationId}"]`,
      )!,
    );
    await vi.waitFor(() =>
      expect(submitLanternCommand).toHaveBeenCalledTimes(1),
    );
    rejectRequest?.(new Error("connection dropped"));
    await vi.waitFor(() =>
      expect(container.textContent).toContain("outcome is unknown"),
    );

    const originalCall = vi.mocked(submitLanternCommand).mock.calls[0]!;
    const summary = container.querySelector<HTMLTextAreaElement>(
      '[data-field="product-summary"]',
    );
    expect(summary).not.toBeNull();
    expect(summary!.matches(":disabled")).toBe(true);
    expect(
      container.querySelector<HTMLTextAreaElement>(
        '[data-field="advanced-json"]',
      )!.disabled,
    ).toBe(true);
    click(
      container.querySelector<HTMLButtonElement>(
        `[data-command="update-configuration-${applicationId}"]`,
      )!,
    );
    await vi.waitFor(() =>
      expect(submitLanternCommand).toHaveBeenCalledTimes(2),
    );
    const retryCall = vi.mocked(submitLanternCommand).mock.calls[1]!;
    expect(retryCall[0]).toEqual(originalCall[0]);
    expect(retryCall[1]).toBe(originalCall[1]);
  });

  it.each([408, 503])(
    "retains a frozen save after an ambiguous HTTP %s response",
    async (status) => {
      vi.mocked(submitLanternCommand)
        .mockResolvedValueOnce(Response.json({ error: "timeout" }, { status }))
        .mockResolvedValueOnce(Response.json({ ok: true }));
      const { container } = renderForm();
      const save = container.querySelector<HTMLButtonElement>(
        `[data-command="update-configuration-${applicationId}"]`,
      )!;
      click(save);
      await vi.waitFor(() =>
        expect(container.textContent).toContain("previous outcome is unknown"),
      );
      expect(
        container.querySelector<HTMLTextAreaElement>(
          '[data-field="advanced-json"]',
        )!.disabled,
      ).toBe(true);
      const first = vi.mocked(submitLanternCommand).mock.calls[0];
      click(save);
      await vi.waitFor(() =>
        expect(container.textContent).toContain("Application profile saved."),
      );
      expect(vi.mocked(submitLanternCommand).mock.calls[1]).toEqual(first);
      expect(refresh).toHaveBeenCalledTimes(1);
    },
  );

  it("does not silently restore or delete a cleared existing first goal", () => {
    const next = applyApplicationProfileFields(configuration, {
      ...applicationProfileFields(configuration),
      goalSlug: "",
      goalTitle: "",
      goalDescription: "",
      goalTargetMetric: "",
    });
    expect(ApplicationConfigurationSchema.safeParse(next).success).toBe(false);
    expect((next as { goals: unknown[] }).goals[1]).toEqual(
      configuration.goals[1],
    );
  });

  it("blocks duplicate submissions while the first command is in flight", async () => {
    let resolveRequest: ((response: Response) => void) | undefined;
    vi.mocked(submitLanternCommand).mockImplementation(
      () => new Promise<Response>((resolve) => (resolveRequest = resolve)),
    );
    const { container } = renderForm();
    const save = container.querySelector<HTMLButtonElement>(
      `[data-command="update-configuration-${applicationId}"]`,
    )!;
    click(save);
    click(save);
    await vi.waitFor(() =>
      expect(submitLanternCommand).toHaveBeenCalledTimes(1),
    );
    resolveRequest?.(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Application profile saved."),
    );
  });
});
