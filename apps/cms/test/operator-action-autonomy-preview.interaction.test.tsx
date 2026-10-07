// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OperatorActionAutonomyPreview } from "../src/components/OperatorActionAutonomyPreview";
import { submitLanternCommand } from "../src/lantern-command-endpoint";
import { actionAutonomyFixture } from "../../../test-support/external-action-autonomy-fixture.js";

vi.mock("../src/lantern-command-endpoint", () => ({
  submitLanternCommand: vi.fn(),
}));
const submit = vi.mocked(submitLanternCommand);
const fixture = actionAutonomyFixture();
const candidate = {
  id: fixture.action.id,
  requestSha256: fixture.action.requestSha256,
};
const result = {
  applicationId: fixture.action.applicationId,
  advisoryOnly: true,
  dispatchPermissionGranted: false,
  profile: "mastodon_public_text_v1",
  action: candidate,
  package: {
    id: fixture.revision.packageId,
    revision: 1,
    sha256: fixture.revision.sha256,
  },
  proposal: {
    capability: fixture.action.capability,
    actionType: "publish_status",
    impactClass: "external_mutation",
    riskClass: 4,
    reversible: false,
    proposedSpendMicros: "0",
    audienceClass: "public",
    evidence: fixture.revision.sourceEvidenceIds.map((id) => ({ id })),
  },
  evaluation: {
    disposition: "require_approval",
    reasons: ["irreversible_action"],
    policyRevisionId: null,
    policySha256: null,
    constraints: {},
  },
};
let root: Root;
let container: HTMLDivElement;
async function render(
  applicationId = fixture.action.applicationId,
  candidates = [candidate],
) {
  await act(async () =>
    root.render(
      <OperatorActionAutonomyPreview
        applicationId={applicationId}
        candidates={candidates}
      />,
    ),
  );
}
async function select() {
  await act(async () => {
    const input = container.querySelector("select")!;
    input.value = candidate.id;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function evaluate() {
  await act(async () =>
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  submit.mockReset();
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
describe("action-bound policy preview dashboard", () => {
  it("sends only the scoped action and immutable pin, never content or authored descriptors", async () => {
    await select();
    submit.mockResolvedValueOnce(Response.json({ result }));
    await evaluate();
    expect(submit).toHaveBeenCalledWith({
      type: "capability_autonomy.external_action.preview",
      applicationId: fixture.action.applicationId,
      actionId: candidate.id,
      input: { expectedRequestSha256: candidate.requestSha256 },
    });
    expect(container.textContent).toContain("require_approval");
    expect(container.textContent).toContain(
      "not approval, publication readiness or permission to execute",
    );
    expect(container.textContent).not.toContain(fixture.revision.copy);
    expect(container.textContent).toContain("Historical policy snapshot only");
  });
  it.each([
    "application",
    "action",
    "digest",
    "authority",
    "lower_risk",
    "malformed",
  ])("refuses %s readback drift", async (kind) => {
    await select();
    const invalid = structuredClone(result);
    if (kind === "application")
      invalid.applicationId = "33333333-3333-4333-8333-333333333333";
    if (kind === "action")
      invalid.action.id = "33333333-3333-4333-8333-333333333333";
    if (kind === "digest") invalid.action.requestSha256 = "b".repeat(64);
    if (kind === "authority") invalid.dispatchPermissionGranted = true;
    if (kind === "lower_risk") invalid.proposal.riskClass = 1;
    submit.mockResolvedValueOnce(
      Response.json({ result: kind === "malformed" ? {} : invalid }),
    );
    await evaluate();
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    expect(container.querySelector('[role="status"]')).toBeNull();
  });
  it("discards stale replies and prevents duplicate submissions while a read is in flight", async () => {
    await select();
    let resolve!: (response: Response) => void;
    submit.mockReturnValueOnce(
      new Promise<Response>((done) => {
        resolve = done;
      }),
    );
    await evaluate();
    await evaluate();
    expect(submit).toHaveBeenCalledOnce();
    await render("33333333-3333-4333-8333-333333333333", []);
    await act(async () => resolve(Response.json({ result })));
    expect(container.querySelector('[role="status"]')).toBeNull();
    expect(container.textContent).toContain("No Mastodon actions");
  });
  it("hides a result when the current action pin changes and reports scoped refusals", async () => {
    await select();
    submit.mockResolvedValueOnce(Response.json({ result }));
    await evaluate();
    await render(fixture.action.applicationId, [
      { ...candidate, requestSha256: "b".repeat(64) },
    ]);
    expect(container.querySelector('[role="status"]')).toBeNull();
    submit.mockResolvedValueOnce(Response.json({}, { status: 409 }));
    await evaluate();
    expect(container.textContent).toContain("Preview rejected (409)");
  });
  it("reports non-JSON readbacks without exposing parser errors and permits a clean retry", async () => {
    await select();
    submit.mockResolvedValueOnce(
      new Response("upstream unavailable", { status: 502 }),
    );
    await evaluate();
    expect(container.textContent).toContain("Preview rejected (502)");
    expect(container.textContent).not.toContain("JSON");
    expect(container.querySelector('[role="status"]')).toBeNull();
    submit.mockResolvedValueOnce(Response.json({ result }));
    await evaluate();
    expect(container.querySelector('[role="status"]')).not.toBeNull();
  });
  it("does not submit without a candidate and permits retry after a network failure", async () => {
    await evaluate();
    expect(submit).not.toHaveBeenCalled();
    await select();
    submit.mockRejectedValueOnce(new Error("Network unavailable"));
    await evaluate();
    expect(container.textContent).toContain("Network unavailable");
    submit.mockResolvedValueOnce(Response.json({ result }));
    await evaluate();
    expect(container.querySelector('[role="status"]')).not.toBeNull();
  });
});
