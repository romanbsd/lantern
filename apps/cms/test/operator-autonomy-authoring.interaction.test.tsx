// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OperatorAutonomyAuthoring } from "../src/components/OperatorAutonomyAuthoring";
import { submitLanternCommand } from "../src/lantern-command-endpoint";
import {
  CapabilityAutonomyPolicyRevisionSchema,
  type PayloadOperatorCommand,
} from "@lantern/contracts";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("../src/lantern-command-endpoint", () => ({
  submitLanternCommand: vi.fn(),
}));
const submit = vi.mocked(submitLanternCommand);
const applicationId = "11111111-1111-4111-8111-111111111111";
let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  submit.mockReset();
  refresh.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <OperatorAutonomyAuthoring
        applicationId={applicationId}
        capability="social.publish"
        actionType="mastodon_post"
        activeRevision={null}
      />,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
function button(text: string) {
  const result = Array.from(container.querySelectorAll("button")).find(
    (item) => item.textContent === text,
  );
  if (!result) throw new Error(`Missing ${text}`);
  return result;
}
function field(name: string, value: string) {
  const element = container.querySelector<
    HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
  >(`[name="${name}"]`);
  if (!element) throw new Error(`Missing ${name}`);
  element.value = value;
}
async function click(text: string) {
  await act(async () => button(text).click());
}
async function review() {
  field("effective", "2026-01-01T00:00:00.000Z");
  field("expires", "2099-01-01T00:00:00.000Z");
  field("reason", "Reviewed bounded pilot");
  await click("Review draft");
}
function response(
  command: PayloadOperatorCommand,
  overrides: Record<string, unknown> = {},
) {
  if (command.type !== "capability_autonomy.draft.create")
    throw new Error("Wrong command");
  const revision = CapabilityAutonomyPolicyRevisionSchema.parse({
    id: "22222222-2222-4222-8222-222222222222",
    applicationId,
    version: 1,
    status: "draft",
    policy: command.input.policy,
    policySha256: "a".repeat(64),
    requestId: command.input.requestId,
    requestSha256: "b".repeat(64),
    supersedesRevisionId: null,
    createdBy: { kind: "human", id: "operator" },
    creationReason: command.input.reason,
    createdAt: "2026-10-05T00:00:00.000Z",
    activatedBy: null,
    activationReason: null,
    activatedAt: null,
    retiredBy: null,
    retirementReason: null,
    retiredAt: null,
    ...overrides,
  });
  return Response.json({ result: { revision, replayed: false } });
}

describe("guided capability policy authoring", () => {
  it("validates and reviews a safely defaulted exact-scope draft before dispatch", async () => {
    await review();
    expect(submit).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Proposed draft");
    expect(container.textContent).toContain("No activation");
    submit.mockImplementationOnce(async (command) => response(command));
    await click("Confirm draft");
    expect(submit.mock.calls[0]?.[0]).toMatchObject({
      type: "capability_autonomy.draft.create",
      applicationId,
      input: {
        reason: "Reviewed bounded pilot",
        policy: {
          capability: "social.publish",
          actionType: "mastodon_post",
          autonomyLevel: "propose",
          reversibleOnly: true,
          maxSpendPerActionMicros: "0",
          timeWindows: null,
        },
      },
    });
    expect(refresh).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("no authority was activated");
  });
  it.each(["expires", "windows", "spend", "reason", "evidenceCount"])(
    "refuses invalid %s without a request",
    async (name) => {
      await review();
      await click("Edit draft");
      field(name, name === "reason" ? " " : "invalid");
      await act(async () =>
        button("Review draft")
          .closest("form")
          ?.dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true }),
          ),
      );
      expect(container.textContent).toContain("Invalid policy");
      expect(submit).not.toHaveBeenCalled();
    },
  );
  it("retains the exact request after ambiguous failure and accepts a historical replay", async () => {
    await review();
    submit.mockRejectedValueOnce(new Error("Network lost"));
    await click("Confirm draft");
    const original = submit.mock.calls[0]?.[0];
    expect(container.textContent).not.toContain("Edit draft");
    expect(container.textContent).toContain("Saved command for recovery");
    if (original?.type !== "capability_autonomy.draft.create")
      throw new Error("Missing draft");
    expect(container.textContent).toContain(
      `Request ID: ${original.input.requestId}`,
    );
    expect(container.textContent).toContain(JSON.stringify(original, null, 2));
    submit.mockImplementationOnce(async (command) =>
      response(command, { status: "retired" }),
    );
    await click("Retry saved draft request");
    expect(submit.mock.calls[1]?.[0]).toEqual(original);
    expect(refresh).toHaveBeenCalledOnce();
  });
  it("preserves exact integer spend and canonical time windows in a bounded draft", async () => {
    field("level", "bounded_spend");
    field("spend", "123456789123456789");
    field("rolling", "246913578246913578");
    field("audienceSize", "200");
    field(
      "windows",
      JSON.stringify({
        timezone: "UTC",
        windows: [{ daysOfWeek: [1, 2], start: "09:00", end: "17:00" }],
      }),
    );
    await review();
    submit.mockImplementationOnce(async (command) => response(command));
    await click("Confirm draft");
    expect(submit.mock.calls[0]?.[0]).toMatchObject({
      input: {
        policy: {
          maxSpendPerActionMicros: "123456789123456789",
          rollingSpendCeiling: {
            ceilingMicros: "246913578246913578",
            periodDays: 7,
          },
          maxAudienceSize: 200,
          timeWindows: {
            timezone: "UTC",
            windows: [{ daysOfWeek: [1, 2], start: "09:00", end: "17:00" }],
          },
        },
      },
    });
    expect(refresh).toHaveBeenCalledOnce();
  });
  it("suppresses duplicate confirmation in flight", async () => {
    await review();
    let resolve: ((value: Response) => void) | undefined;
    submit.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    await act(async () => {
      button("Confirm draft").click();
      button("Confirm draft").click();
    });
    expect(submit).toHaveBeenCalledOnce();
    const command = submit.mock.calls[0]?.[0];
    if (!command) throw new Error("Missing request");
    await act(async () => resolve?.(response(command)));
  });
  it.each([200, 503])(
    "keeps saved intent for non-JSON status %s",
    async (status) => {
      await review();
      submit.mockResolvedValueOnce(
        new Response("<html>proxy</html>", { status }),
      );
      await click("Confirm draft");
      expect(button("Retry saved draft request").disabled).toBe(false);
      expect(refresh).not.toHaveBeenCalled();
    },
  );
  it("rejects a success body from another application", async () => {
    await review();
    submit.mockImplementationOnce(async (command) =>
      response(command, {
        applicationId: "33333333-3333-4333-8333-333333333333",
      }),
    );
    await click("Confirm draft");
    expect(container.textContent).toContain("Outcome unknown");
    expect(refresh).not.toHaveBeenCalled();
  });
  it("accepts reordered JSONB keys after schema hydration but refuses a changed policy", async () => {
    await review();
    submit.mockImplementationOnce(async (command) =>
      Response.json(reverseKeys(await response(command).json())),
    );
    await click("Confirm draft");
    expect(refresh).toHaveBeenCalledOnce();
    await review();
    submit.mockImplementationOnce(async (command) => {
      if (command.type !== "capability_autonomy.draft.create")
        throw new Error("Wrong command");
      return response(command, {
        policy: { ...command.input.policy, maxRiskClass: 1 },
      });
    });
    await click("Confirm draft");
    expect(button("Retry saved draft request").disabled).toBe(false);
    expect(refresh).toHaveBeenCalledOnce();
  });
  it("keeps ambiguous draft identity while allowing advisory preview", async () => {
    await review();
    submit.mockRejectedValueOnce(new Error("Lost save"));
    await click("Confirm draft");
    const original = submit.mock.calls[0]?.[0];
    submit.mockResolvedValueOnce(
      Response.json({
        result: {
          disposition: "deny",
          reasons: ["policy_missing"],
          policyRevisionId: null,
          policySha256: null,
          constraints: {},
        },
      }),
    );
    await click("Evaluate current policy");
    expect(container.textContent).toContain("Advisory result: deny");
    expect(container.textContent).toContain("draft may already exist");
    submit.mockImplementationOnce(async (command) => response(command));
    await click("Retry saved draft request");
    expect(submit.mock.calls[2]?.[0]).toEqual(original);
  });
  it("releases a deterministically rejected draft for new review", async () => {
    await review();
    submit.mockResolvedValueOnce(new Response("invalid", { status: 422 }));
    await click("Confirm draft");
    expect(button("Review draft").disabled).toBe(false);
    expect(container.textContent).not.toContain("Retry saved draft request");
  });
  it.each(["read_only", "draft", "external_mutation"])(
    "previews current policy for %s with no asserted evidence or caller clock",
    async (impactClass) => {
      field("previewImpact", impactClass);
      submit.mockResolvedValueOnce(
        Response.json({
          result: {
            disposition: "deny",
            reasons: ["policy_missing"],
            policyRevisionId: null,
            policySha256: null,
            constraints: {},
          },
        }),
      );
      await click("Evaluate current policy");
      expect(submit.mock.calls[0]?.[0]).toEqual({
        type: "capability_autonomy.preview",
        applicationId,
        input: {
          capability: "social.publish",
          actionType: "mastodon_post",
          impactClass,
          riskClass: 0,
          reversible: true,
          proposedSpendMicros: "0",
          audienceClass: "internal",
          audienceSize: 0,
          evidence: [],
        },
      });
      expect(container.textContent).toContain("policy_missing");
      expect(container.textContent).toContain("Not permission to execute");
      expect(refresh).not.toHaveBeenCalled();
    },
  );
  it("rejects invalid or failed preview output without an advisory success", async () => {
    submit.mockResolvedValueOnce(
      Response.json({
        result: {
          disposition: "authorize_without_approval",
          reasons: ["policy_missing"],
        },
      }),
    );
    await click("Evaluate current policy");
    expect(container.textContent).toContain("Preview failed");
    expect(container.textContent).not.toContain("Advisory result:");
  });
  it.each(["network", "proxy"])(
    "fails safely when preview has a %s error",
    async (failure) => {
      if (failure === "network")
        submit.mockRejectedValueOnce(new Error("Lost response"));
      else
        submit.mockResolvedValueOnce(
          new Response("<html>proxy</html>", { status: 503 }),
        );
      await click("Evaluate current policy");
      expect(container.textContent).toContain("Preview failed");
      expect(container.textContent).not.toContain("Advisory result:");
      expect(button("Evaluate current policy").disabled).toBe(false);
    },
  );
});

function reverseKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reverseKeys);
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .reverse()
        .map(([key, item]) => [key, reverseKeys(item)]),
    );
  return value;
}
