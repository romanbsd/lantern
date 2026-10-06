// @vitest-environment jsdom
/// <reference lib="dom" />
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CapabilityKillControl } from "@lantern/contracts";
import {
  ApplicationIdSchema,
  CapabilityAutonomyPolicyRevisionSchema,
} from "@lantern/contracts";
import { OperatorAutonomy } from "../src/components/OperatorAutonomy.js";

const { submitLanternCommand, refresh } = vi.hoisted(() => ({
  submitLanternCommand: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("../src/lantern-command-endpoint.js", () => ({ submitLanternCommand }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const firstKill = "22222222-2222-4222-8222-222222222222";
const newerKill = "44444444-4444-4444-8444-444444444444";
const capability = "social.publish";
const control = (requestId: string, killed = true): CapabilityKillControl => ({
  applicationId,
  capability,
  killed,
  requestId,
  actor: { kind: "human", id: "operator" },
  reason: "Incident",
  createdAt: "2026-10-05T00:00:00.000Z",
  updatedAt: "2026-10-05T00:00:00.000Z",
});
let container: HTMLDivElement;
let root: Root;

function button(label: string) {
  const found = Array.from(container.querySelectorAll("button")).find(
    (candidate) => candidate.textContent === label,
  );
  if (!found) throw new Error(`Missing button ${label}`);
  return found;
}
async function click(label: string) {
  await act(async () => button(label).click());
}
async function render(killControl: CapabilityKillControl | null = null) {
  await act(async () =>
    root.render(
      <OperatorAutonomy
        applicationId={applicationId}
        capability={capability}
        actionType="mastodon_post"
        externalActionsEnabled={true}
        killControl={killControl}
        activeRevision={null}
        revisions={[]}
        hasMore={false}
        queryError={null}
      />,
    ),
  );
}
async function review(label: "pause" | "resume") {
  await act(async () => {
    const input = container.querySelector<HTMLInputElement>(
      "input[maxlength='1000']",
    );
    if (!input) throw new Error("Missing reason");
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, "Operator reviewed the incident");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    const form = button(`Review ${label}`).closest("form");
    if (!form) throw new Error("Missing review form");
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
  });
}
function successfulResponse(killed: boolean) {
  const command = submitLanternCommand.mock.calls.at(-1)?.[0];
  if (!command) throw new Error("Missing command");
  return Response.json({
    result: {
      control: control(command.input.requestId as string, killed),
      replayed: true,
    },
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", {
    randomUUID: () => "33333333-3333-4333-8333-333333333333",
  });
  submitLanternCommand.mockReset();
  refresh.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("operator capability controls", () => {
  it("shows recorded policy constraints and history without granting authority", async () => {
    const revision = CapabilityAutonomyPolicyRevisionSchema.parse({
      id: newerKill,
      applicationId,
      version: 1,
      status: "active",
      policy: {
        capability,
        actionType: "mastodon_post",
        autonomyLevel: "bounded_spend",
        maxRiskClass: 1,
        reversibleOnly: true,
        permittedAudienceClasses: ["existing_users"],
        maxAudienceSize: 50,
        timeWindows: {
          timezone: "UTC",
          windows: [{ daysOfWeek: [1, 2], start: "09:00", end: "17:00" }],
        },
        maxSpendPerActionMicros: "1000000",
        rollingSpendCeiling: { ceilingMicros: "5000000", periodDays: 7 },
        evidence: { minimumCount: 2, maxAgeSeconds: 600 },
        effectiveFrom: "2026-01-01T00:00:00.000Z",
        expiresAt: "2099-01-01T00:00:00.000Z",
      },
      policySha256: "a".repeat(64),
      requestId: firstKill,
      requestSha256: "b".repeat(64),
      supersedesRevisionId: null,
      createdBy: { kind: "human", id: "operator" },
      creationReason: "Bounded pilot",
      createdAt: "2026-10-05T00:00:00.000Z",
      activatedBy: { kind: "human", id: "operator" },
      activationReason: "Reviewed",
      activatedAt: "2026-10-05T00:00:00.000Z",
      retiredBy: null,
      retirementReason: null,
      retiredAt: null,
    });
    await act(async () =>
      root.render(
        <OperatorAutonomy
          applicationId={applicationId}
          capability={capability}
          actionType="mastodon_post"
          externalActionsEnabled={false}
          killControl={control(firstKill)}
          activeRevision={revision}
          revisions={[revision]}
          hasMore={true}
          queryError={null}
        />,
      ),
    );
    expect(container.textContent).toContain(
      "Application external actions: disabled",
    );
    expect(container.textContent).toContain("Maximum audience: 50");
    expect(container.textContent).toContain("UTC: days 1, 2, 09:00–17:00");
    expect(container.textContent).toContain(
      "per 7 days (advisory preview only; dispatch profile not integrated)",
    );
    expect(container.textContent).toContain("Showing the latest 1 revisions");
    const publicRevision = {
      ...revision,
      policy: {
        ...revision.policy,
        capability: "market.research.public_data",
        actionType: "billed_tool_call",
      },
    };
    await act(async () =>
      root.render(
        <OperatorAutonomy
          applicationId={applicationId}
          capability="market.research.public_data"
          actionType="billed_tool_call"
          externalActionsEnabled={false}
          killControl={null}
          activeRevision={publicRevision}
          revisions={[publicRevision]}
          hasMore={false}
          queryError={null}
        />,
      ),
    );
    expect(container.textContent).toContain(
      "per 7 days (enforced at public-read billed-tool admission; trusted accounting required)",
    );
    expect(
      container.querySelector(
        `a[href="/applications/${applicationId}/autonomy/admissions"]`,
      ),
    ).not.toBeNull();
    expect(submitLanternCommand).not.toHaveBeenCalled();
  });

  it("offers no mutation controls before an exact tuple is selected", async () => {
    await act(async () =>
      root.render(
        <OperatorAutonomy
          applicationId={applicationId}
          capability=""
          actionType=""
          externalActionsEnabled={null}
          killControl={null}
          activeRevision={null}
          revisions={[]}
          hasMore={false}
          queryError="Select an exact tuple"
        />,
      ),
    );
    expect(container.textContent).toContain("Select an exact tuple");
    expect(container.textContent).not.toContain("Review pause");
  });

  it("refuses a blank audit reason", async () => {
    await render();
    await act(async () =>
      button("Review pause")
        .closest("form")
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        ),
    );
    expect(container.textContent).toContain("Enter an audit reason");
    expect(submitLanternCommand).not.toHaveBeenCalled();
  });

  it("requires review and reason, scopes the command, and suppresses duplicate confirmation", async () => {
    await render();
    await review("pause");
    expect(submitLanternCommand).not.toHaveBeenCalled();
    let resolve: ((response: Response) => void) | undefined;
    submitLanternCommand.mockImplementationOnce(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        }),
    );
    await act(async () => {
      button("Confirm pause").click();
      button("Confirm pause").click();
    });
    expect(submitLanternCommand).toHaveBeenCalledTimes(1);
    expect(submitLanternCommand.mock.calls[0]?.[0]).toEqual({
      type: "capability_autonomy.kill.set",
      applicationId,
      capability,
      input: {
        requestId: "33333333-3333-4333-8333-333333333333",
        killed: true,
        expectedKillRequestId: null,
        reason: "Operator reviewed the incident",
      },
    });
    await act(async () => resolve?.(successfulResponse(true)));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("retains the same logical request after a lost response", async () => {
    await render(control(firstKill));
    await review("resume");
    submitLanternCommand.mockRejectedValueOnce(new Error("Lost response"));
    await click("Confirm resume");
    const original = submitLanternCommand.mock.calls[0]?.[0];
    expect(button("Review resume").disabled).toBe(true);
    submitLanternCommand.mockImplementationOnce(() =>
      Promise.resolve(successfulResponse(false)),
    );
    await click("Retry saved request");
    expect(submitLanternCommand.mock.calls[1]?.[0]).toEqual(original);
    expect(original.input.expectedKillRequestId).toBe(firstKill);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("blocks stale confirmation when a newer incident appears", async () => {
    await render(control(firstKill));
    await review("resume");
    await render(control(newerKill));
    expect(button("Confirm resume").disabled).toBe(true);
    expect(container.textContent).toContain("A newer pause was recorded");
    await click("Confirm resume");
    expect(submitLanternCommand).not.toHaveBeenCalled();
  });

  it("refreshes after a server-side stale-state refusal and allows fresh review", async () => {
    await render(control(firstKill));
    await review("resume");
    submitLanternCommand.mockResolvedValueOnce(
      Response.json(
        { error: "StaleKillControl", currentKillRequestId: newerKill },
        { status: 409 },
      ),
    );
    await click("Confirm resume");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(button("Review resume").disabled).toBe(false);
    expect(container.textContent).not.toContain("Retry saved request");
  });

  it.each([409, 422, 500, 200])(
    "handles non-JSON status %s without displaying a parser error",
    async (status) => {
      await render();
      await review("pause");
      submitLanternCommand.mockResolvedValueOnce(
        new Response("<html>proxy response</html>", { status }),
      );
      await click("Confirm pause");
      expect(container.textContent).not.toContain("Unexpected token");
      if (status === 409 || status === 422) {
        expect(container.textContent).not.toContain("Retry saved request");
        expect(button("Review pause").disabled).toBe(false);
        expect(refresh).toHaveBeenCalledTimes(status === 409 ? 1 : 0);
      } else {
        expect(button("Retry saved request").disabled).toBe(false);
        expect(refresh).not.toHaveBeenCalled();
      }
    },
  );

  it.each([500, 200])(
    "keeps intent when status %s does not prove an outcome",
    async (status) => {
      await render();
      await review("pause");
      submitLanternCommand.mockResolvedValueOnce(
        Response.json(
          { result: { control: { applicationId: newerKill } } },
          { status },
        ),
      );
      await click("Confirm pause");
      expect(button("Retry saved request").disabled).toBe(false);
      expect(refresh).not.toHaveBeenCalled();
    },
  );
});
