// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApplicationIdSchema,
  CapabilityAutonomyPolicyRevisionSchema,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { OperatorAutonomyRevisions } from "../src/components/OperatorAutonomyRevisions";
import { autonomyActivationReviews } from "../src/autonomy-activation-reviews";
import { submitLanternCommand } from "../src/lantern-command-endpoint";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("../src/lantern-command-endpoint", () => ({
  submitLanternCommand: vi.fn(),
}));
const submit = vi.mocked(submitLanternCommand);
const applicationId = "11111111-1111-4111-8111-111111111111";
const draft = CapabilityAutonomyPolicyRevisionSchema.parse({
  id: "22222222-2222-4222-8222-222222222222",
  applicationId,
  version: 1,
  status: "draft",
  policy: {
    capability: "social.publish",
    actionType: "mastodon_post",
    autonomyLevel: "propose",
    maxRiskClass: 0,
    reversibleOnly: true,
    permittedAudienceClasses: ["internal"],
    maxAudienceSize: null,
    timeWindows: null,
    maxSpendPerActionMicros: "0",
    rollingSpendCeiling: null,
    evidence: { minimumCount: 1, maxAgeSeconds: 3600 },
    effectiveFrom: "2026-01-01T00:00:00.000Z",
    expiresAt: "2099-01-01T00:00:00.000Z",
  },
  policySha256: "a".repeat(64),
  requestId: "33333333-3333-4333-8333-333333333333",
  requestSha256: "b".repeat(64),
  supersedesRevisionId: null,
  createdBy: { kind: "human", id: "operator" },
  creationReason: "Pilot",
  createdAt: "2026-10-05T00:00:00.000Z",
  activatedBy: null,
  activationReason: null,
  activatedAt: null,
  retiredBy: null,
  retirementReason: null,
  retiredAt: null,
});
const active = {
  ...draft,
  status: "active" as const,
  activatedBy: { kind: "human" as const, id: "operator" },
  activationReason: "Activate",
  activatedAt: draft.createdAt,
};
let container: HTMLDivElement;
let root: Root;
async function render(current: typeof active | null = null, drafts = [draft]) {
  await act(async () =>
    root.render(
      <OperatorAutonomyRevisions
        applicationId={applicationId}
        capability="social.publish"
        actionType="mastodon_post"
        activeRevision={current}
        activationReviews={autonomyActivationReviews(
          applicationId,
          "social.publish",
          "mastodon_post",
          current,
          drafts,
        )}
      />,
    ),
  );
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  submit.mockReset();
  refresh.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await render();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
function button(text: string) {
  const found = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === text,
  );
  if (!found) throw new Error(`Missing ${text}`);
  return found;
}
async function click(text: string) {
  await act(async () => button(text).click());
}
async function prepare(target = draft.id, reason = "Reviewed pilot") {
  container.querySelector<HTMLSelectElement>("select")!.value = target;
  container.querySelector<HTMLTextAreaElement>("textarea")!.value = reason;
  await act(async () =>
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
}
function receipt(
  command: PayloadOperatorCommand,
  overrides: Record<string, unknown> = {},
) {
  if (
    command.type !== "capability_autonomy.revision.activate" &&
    command.type !== "capability_autonomy.revision.retire"
  )
    throw new Error("Wrong command");
  const activation = command.type === "capability_autonomy.revision.activate";
  return Response.json({
    result: {
      requestId: command.input.requestId,
      replayed: false,
      revision: activation
        ? { ...active, activationReason: command.input.reason }
        : {
            ...active,
            status: "retired",
            retirementReason: command.input.reason,
            retiredBy: active.activatedBy,
            retiredAt: draft.createdAt,
          },
      ...(activation
        ? {
            supersededRevisionId: null,
            authorityIncreases: ["no_active_revision"],
          }
        : { previousStatus: "active" }),
      ...overrides,
    },
  });
}

describe("reviewed policy revision controls", () => {
  it("shows server-computed authority and immutable review before sending the exact activation", async () => {
    await prepare();
    expect(submit).not.toHaveBeenCalled();
    expect(container.textContent).toContain("no_active_revision");
    expect(container.textContent).toContain(draft.policySha256);
    expect(container.textContent).toContain("dispatch gates still apply");
    submit.mockImplementationOnce(async (command) => receipt(command));
    await click("Confirm reviewed revision change");
    expect(submit.mock.calls[0]![0]).toMatchObject({
      type: "capability_autonomy.revision.activate",
      revisionId: draft.id,
      applicationId,
      input: { expectedActiveRevisionId: null, reason: "Reviewed pilot" },
    });
    expect(refresh).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("Verified command receipt");
  });
  it("retires only the current active target without restoring an older policy", async () => {
    await render(active, []);
    await prepare("retire");
    submit.mockImplementationOnce(async (command) => receipt(command));
    await click("Confirm reviewed revision change");
    expect(submit.mock.calls[0]![0]).toMatchObject({
      type: "capability_autonomy.revision.retire",
      revisionId: active.id,
    });
    expect(container.textContent).toContain("does not restore its predecessor");
    expect(refresh).toHaveBeenCalledOnce();
  });
  it("blocks stale initial confirmation and permits a fresh review", async () => {
    await prepare();
    await render(active, []);
    expect(button("Confirm reviewed revision change").disabled).toBe(true);
    expect(container.textContent).toContain("Reviewed state changed");
    await click("Edit revision review");
    await prepare("retire");
    expect(button("Confirm reviewed revision change").disabled).toBe(false);
  });
  it("blocks retirement of a replaced active target", async () => {
    await render(active, []);
    await prepare("retire");
    await render({ ...active, id: "44444444-4444-4444-8444-444444444444" }, []);
    expect(button("Confirm reviewed revision change").disabled).toBe(true);
    expect(submit).not.toHaveBeenCalled();
  });
  it.each([
    500,
    "network",
    "malformed",
    "wrong_request",
    "wrong_revision",
    "wrong_increases",
    "wrong_policy",
    "foreign_application",
  ])("preserves full recovery intent after %s", async (failure) => {
    await prepare();
    submit.mockImplementationOnce(async (command) => {
      if (failure === "network") throw new Error("Lost response");
      if (failure === 500) return new Response("failed", { status: 500 });
      if (failure === "malformed") return Response.json({ result: {} });
      if (failure === "wrong_request")
        return receipt(command, { requestId: crypto.randomUUID() });
      if (failure === "wrong_revision")
        return receipt(command, {
          revision: { ...active, id: crypto.randomUUID() },
        });
      if (failure === "wrong_policy")
        return receipt(command, {
          revision: {
            ...active,
            policy: { ...active.policy, maxRiskClass: 1 },
          },
        });
      if (failure === "foreign_application")
        return receipt(command, {
          revision: { ...active, applicationId: crypto.randomUUID() },
        });
      return receipt(command, { authorityIncreases: [] });
    });
    await click("Confirm reviewed revision change");
    const original = submit.mock.calls[0]![0];
    expect(container.textContent).toContain("Outcome unknown");
    expect(container.textContent).toContain(JSON.stringify(original, null, 2));
    await render(active, []);
    submit.mockImplementationOnce(async (command) =>
      receipt(command, { replayed: true }),
    );
    await click("Retry saved revision request");
    expect(submit.mock.calls[1]![0]).toEqual(original);
    expect(container.textContent).toContain("historical replay");
    expect(refresh).toHaveBeenCalledOnce();
  });
  it.each([400, 403, 409])(
    "clears deterministic refusal %s and refreshes",
    async (status) => {
      await prepare();
      submit.mockResolvedValueOnce(new Response("rejected", { status }));
      await click("Confirm reviewed revision change");
      expect(container.textContent).toContain(`rejected (${status})`);
      expect(refresh).toHaveBeenCalledOnce();
      expect(button("Review revision change").disabled).toBe(false);
    },
  );
  it("preserves an unresolved request when a later retry is refused before its receipt can be read", async () => {
    await prepare();
    submit.mockRejectedValueOnce(new Error("Lost response"));
    await click("Confirm reviewed revision change");
    const original = submit.mock.calls[0]![0];
    submit.mockResolvedValueOnce(new Response("Unauthorized", { status: 403 }));
    await click("Retry saved revision request");
    expect(container.textContent).toContain("Earlier outcome remains unknown");
    expect(container.textContent).toContain(JSON.stringify(original, null, 2));
    expect(button("Review revision change").disabled).toBe(true);
    expect(submit.mock.calls[1]![0]).toEqual(original);
  });
  it("refuses blank reasons and missing targets without dispatch", async () => {
    await prepare(draft.id, " ");
    expect(container.textContent).toContain("Enter an audit reason");
    await prepare("retire");
    expect(container.textContent).toContain("Select a current active revision");
    expect(submit).not.toHaveBeenCalled();
  });
  it("prevents duplicate dispatch while a response is in flight", async () => {
    await prepare();
    let resolve!: (response: Response) => void;
    submit.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    await click("Confirm reviewed revision change");
    await click("Confirm reviewed revision change");
    expect(submit).toHaveBeenCalledOnce();
    await act(async () => resolve(receipt(submit.mock.calls[0]![0])));
  });
  it.each(["request", "reason", "previous_status"])(
    "keeps retirement %s mismatch unresolved",
    async (mismatch) => {
      await render(active, []);
      await prepare("retire");
      submit.mockImplementationOnce(async (command) => {
        const result = await receipt(command).json();
        if (mismatch === "request")
          result.result.requestId = crypto.randomUUID();
        if (mismatch === "reason")
          result.result.revision.retirementReason = "Different intent";
        if (mismatch === "previous_status")
          result.result.previousStatus = "draft";
        return Response.json(result);
      });
      await click("Confirm reviewed revision change");
      expect(container.textContent).toContain("Outcome unknown");
      expect(refresh).not.toHaveBeenCalled();
    },
  );
});

describe("authoritative activation review projection", () => {
  it("rejects a foreign active context even with an empty draft history", () => {
    expect(() =>
      autonomyActivationReviews(
        applicationId,
        "social.publish",
        "mastodon_post",
        {
          ...active,
          applicationId: ApplicationIdSchema.parse(crypto.randomUUID()),
        },
        [],
      ),
    ).toThrow("scope mismatch");
  });
  it("filters non-drafts and uses canonical authority comparison", () => {
    expect(
      autonomyActivationReviews(
        applicationId,
        "social.publish",
        "mastodon_post",
        active,
        [active, draft],
      ),
    ).toEqual([
      {
        revision: draft,
        expectedActiveRevisionId: active.id,
        authorityIncreases: [],
      },
    ]);
  });
  it.each(["applicationId", "capability", "actionType"])(
    "rejects foreign %s scope",
    (field) => {
      const foreign =
        field === "applicationId"
          ? {
              ...draft,
              applicationId: ApplicationIdSchema.parse(crypto.randomUUID()),
            }
          : { ...draft, policy: { ...draft.policy, [field]: "foreign" } };
      expect(() =>
        autonomyActivationReviews(
          applicationId,
          "social.publish",
          "mastodon_post",
          null,
          [foreign],
        ),
      ).toThrow("scope mismatch");
    },
  );
});
