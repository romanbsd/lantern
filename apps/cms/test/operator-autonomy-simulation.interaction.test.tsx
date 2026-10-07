// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CapabilityAutonomyPolicyRevisionSchema,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { OperatorAutonomySimulation } from "../src/components/OperatorAutonomySimulation";
import { submitLanternCommand } from "../src/lantern-command-endpoint";
import { ledgerDiagnosticFixture } from "../../../test-support/ledger-diagnostic-fixture.js";

vi.mock("../src/lantern-command-endpoint", () => ({
  submitLanternCommand: vi.fn(),
}));
const submit = vi.mocked(submitLanternCommand);
const applicationId = "11111111-1111-4111-8111-111111111111";
const draft = CapabilityAutonomyPolicyRevisionSchema.parse({
  id: "22222222-2222-4222-8222-222222222222",
  applicationId,
  version: 2,
  status: "draft",
  policy: {
    capability: "social.publish",
    actionType: "mastodon_post",
    autonomyLevel: "low_risk_execute",
    maxRiskClass: 1,
    reversibleOnly: true,
    permittedAudienceClasses: ["internal"],
    maxAudienceSize: null,
    timeWindows: null,
    maxSpendPerActionMicros: "0",
    rollingSpendCeiling: null,
    evidence: { minimumCount: 0, maxAgeSeconds: 3600 },
    effectiveFrom: "2026-01-01T00:00:00.000Z",
    expiresAt: "2099-01-01T00:00:00.000Z",
  },
  policySha256: "a".repeat(64),
  requestId: "33333333-3333-4333-8333-333333333333",
  requestSha256: "b".repeat(64),
  supersedesRevisionId: null,
  createdBy: { kind: "human", id: "operator" },
  creationReason: "Pilot",
  createdAt: "2026-01-01T00:00:00.000Z",
  activatedBy: null,
  activationReason: null,
  activatedAt: null,
  retiredBy: null,
  retirementReason: null,
  retiredAt: null,
});
let root: Root;
let container: HTMLDivElement;
async function render(
  current: typeof draft | null = null,
  drafts = [draft],
  externalActionsEnabled = true,
) {
  await act(async () =>
    root.render(
      <OperatorAutonomySimulation
        applicationId={applicationId}
        capability="social.publish"
        actionType="mastodon_post"
        activeRevision={current}
        drafts={drafts}
        externalActionsEnabled={externalActionsEnabled}
        killControl={null}
      />,
    ),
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
function field(name: string, value: string) {
  container.querySelector<
    HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
  >(`[name="${name}"]`)!.value = value;
}
async function simulate() {
  await act(async () =>
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
}
function response(
  command: PayloadOperatorCommand,
  overrides: Record<string, unknown> = {},
) {
  if (command.type !== "capability_autonomy.draft.simulate")
    throw new Error("Wrong command");
  return Response.json({
    result: {
      mode: "draft_policy_simulation",
      advisoryOnly: true,
      applicationId,
      requestId: command.input.requestId,
      proposal: {
        ...command.input.proposal,
        requestedAt: "2026-06-01T12:00:00.000Z",
        evidence: command.input.proposal.evidence.map(({ id }) => ({
          id,
          observedAt: "2026-06-01T11:30:00.000Z",
        })),
      },
      evidenceSnapshot: {
        source: "canonical_public_evidence",
        available: true,
        applicationId,
        capability: command.input.proposal.capability,
        actionType: command.input.proposal.actionType,
        asOf: "2026-06-01T12:00:00.000Z",
        dispatchPermissionGranted: false,
        unavailableIds: [],
        references: command.input.proposal.evidence.map(({ id }) => ({
          id,
          observedAt: "2026-06-01T11:30:00.000Z",
          expiresAt: null,
          contentSha256: "d".repeat(64),
        })),
      },
      draftRevision: draft,
      currentEvaluation: {
        disposition: "deny",
        reasons: ["policy_missing"],
        policyRevisionId: null,
        policySha256: null,
        constraints: { requestedAt: "2026-06-01T12:00:00.000Z" },
      },
      draftEvaluation: {
        disposition: "authorize_without_approval",
        reasons: ["within_policy"],
        policyRevisionId: draft.id,
        policySha256: draft.policySha256,
        constraints: { effective: { requestedAt: "2026-06-01T12:00:00.000Z" } },
      },
      authorityIncreases: ["no_active_revision"],
      controls: {
        externalActionsEnabled: true,
        capabilityKilled: false,
        capabilityKillRequestId: null,
        platformEmergencyStop: false,
      },
      limitations: {
        evidenceSource: "canonical_public_evidence",
        rollingSpendChecked: false,
        dispatchPermissionGranted: false,
      },
      ...overrides,
    },
  });
}

describe("saved draft-policy simulation", () => {
  it("refuses caller timestamps before relaying evidence references", async () => {
    field("simulationDraft", draft.id);
    field(
      "simulationEvidence",
      '[{"id":"66666666-6666-4666-8666-666666666666","observedAt":"2026-06-01T11:30:00.000Z"}]',
    );
    await simulate();
    expect(submit).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Simulation failed");
  });
  it("rejects foreign canonical snapshots instead of rendering an apparently successful comparison", async () => {
    field("simulationDraft", draft.id);
    submit.mockImplementationOnce(async (command) => {
      const body = await response(command).json();
      body.result.evidenceSnapshot.applicationId =
        "77777777-7777-4777-8777-777777777777";
      return Response.json(body);
    });
    await simulate();
    expect(container.textContent).toContain("Simulation failed");
    expect(container.textContent).not.toContain("As if draft v2 were active");
  });
  it("accepts reordered JSON keys after canonical schema hydration", async () => {
    field("simulationDraft", draft.id);
    submit.mockImplementationOnce(async (command) => {
      const body = await response(command).json();
      const reordered = JSON.parse(
        JSON.stringify(body),
        (_key, value: unknown) =>
          value && typeof value === "object" && !Array.isArray(value)
            ? Object.fromEntries(Object.entries(value).reverse())
            : value,
      );
      return Response.json(reordered);
    });
    await simulate();
    expect(container.textContent).toContain("As if draft v2 were active");
    expect(container.textContent).not.toContain("Simulation failed");
  });
  it("submits only a scoped pinned read request and labels comparison as hypothetical", async () => {
    field("simulationDraft", draft.id);
    submit.mockImplementationOnce(async (command) => response(command));
    await simulate();
    expect(submit.mock.calls[0]![0]).toMatchObject({
      type: "capability_autonomy.draft.simulate",
      applicationId,
      revisionId: draft.id,
      input: {
        expectedPolicySha256: draft.policySha256,
        proposal: { impactClass: "external_mutation", evidence: [] },
      },
    });
    expect(container.textContent).toContain("As if draft v2 were active");
    expect(container.textContent).toContain("not permission to execute");
    expect(container.textContent).toContain("not checked or unavailable");
    expect(container.textContent).toContain("policy_missing");
    expect(container.textContent).toContain("within_policy");
  });
  it("displays server-reported accounting coverage without claiming dispatch permission", async () => {
    field("simulationDraft", draft.id);
    submit.mockImplementationOnce(async (command) =>
      response(command, {
        limitations: {
          evidenceSource: "canonical_public_evidence",
          rollingSpendChecked: true,
          dispatchPermissionGranted: false,
        },
      }),
    );
    await simulate();
    expect(container.textContent).toContain(
      "checked against the canonical ledger",
    );
    expect(container.textContent).toContain("not permission to execute");
    expect(container.textContent).not.toContain("not checked or unavailable");
  });

  it("allows undeclared spend/audience size and accepts canonical evidence IDs", async () => {
    field("simulationDraft", draft.id);
    field("simulationSpend", "");
    field("simulationSize", "");
    field(
      "simulationEvidence",
      '[{"id":"66666666-6666-4666-8666-666666666666"}]',
    );
    submit.mockImplementationOnce(async (command) => response(command));
    await simulate();
    const command = submit.mock.calls[0]![0];
    if (command.type !== "capability_autonomy.draft.simulate")
      throw new Error("Wrong command");
    expect(command.input.proposal).not.toHaveProperty("proposedSpendMicros");
    expect(command.input.proposal).not.toHaveProperty("audienceSize");
    expect(command.input.proposal.evidence).toHaveLength(1);
    expect(container.textContent).toContain("1 resolved; 0 unavailable");
    expect(container.textContent).toContain("not proof of truth");
    expect(container.textContent).toContain("2026-06-01T11:30:00.000Z");
  });
  it.each([
    "simulationEvidence",
    "simulationRisk",
    "simulationSpend",
    "simulationSize",
  ])("refuses invalid %s before the relay", async (name) => {
    field("simulationDraft", draft.id);
    field(name, name === "simulationSize" ? "-1" : "invalid");
    await simulate();
    expect(submit).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Simulation failed");
    expect(container.textContent).toContain("proposal inputs");
  });
  it("does not simulate missing or non-draft selections", async () => {
    await simulate();
    expect(container.textContent).toContain("Select a scoped saved draft");
    await render(null, [{ ...draft, status: "retired" }]);
    expect(
      container.querySelectorAll("select[name=simulationDraft] option"),
    ).toHaveLength(1);
    expect(submit).not.toHaveBeenCalled();
  });
  it.each([
    "request",
    "scope",
    "target",
    "policy",
    "proposal",
    "authority",
    "malformed",
    "http",
    "network",
  ])("rejects unverified %s outcomes", async (failure) => {
    field("simulationDraft", draft.id);
    submit.mockImplementationOnce(async (command) => {
      if (failure === "network") throw new Error("Disconnected");
      if (failure === "http") return new Response("Rejected", { status: 409 });
      if (failure === "malformed") return Response.json({ result: {} });
      const body = await response(command).json();
      if (failure === "request") body.result.requestId = crypto.randomUUID();
      if (failure === "scope") body.result.applicationId = crypto.randomUUID();
      if (failure === "target")
        body.result.draftRevision.id = crypto.randomUUID();
      if (failure === "policy")
        body.result.draftRevision.policy.maxRiskClass = 2;
      if (failure === "proposal") body.result.proposal.riskClass = 2;
      if (failure === "authority")
        body.result.limitations.dispatchPermissionGranted = true;
      return Response.json(body);
    });
    await simulate();
    expect(container.textContent).toContain("Simulation failed");
    expect(container.textContent).toContain(
      failure === "network"
        ? "could not complete"
        : failure === "http"
          ? "HTTP 409"
          : "could not be verified",
    );
    expect(container.textContent).not.toContain("As if draft");
  });
  it("marks a frozen ledger snapshot stale after the active policy window changes, not corrupt", async () => {
    const diagnostic = ledgerDiagnosticFixture();
    const billedDraft = CapabilityAutonomyPolicyRevisionSchema.parse({
      ...draft,
      policy: {
        ...draft.policy,
        capability: diagnostic.capability,
        autonomyLevel: "bounded_spend",
        maxSpendPerActionMicros: "100",
        actionType: diagnostic.actionType,
        rollingSpendCeiling: { periodDays: 7, ceilingMicros: "1000" },
      },
    });
    const active = CapabilityAutonomyPolicyRevisionSchema.parse({
      ...billedDraft,
      id: "44444444-4444-4444-8444-444444444444",
      version: 1,
      status: "active",
      policySha256: "b".repeat(64),
      activatedBy: { kind: "human", id: "operator" },
      activationReason: "fixture",
      activatedAt: "2026-01-01T00:00:00.000Z",
    });
    async function renderBilled(current: typeof active) {
      await act(async () =>
        root.render(
          <OperatorAutonomySimulation
            applicationId={applicationId}
            capability={diagnostic.capability}
            actionType={diagnostic.actionType}
            activeRevision={current}
            drafts={[billedDraft]}
            externalActionsEnabled={true}
            killControl={null}
          />,
        ),
      );
    }
    await renderBilled(active);
    field("simulationDraft", billedDraft.id);
    submit.mockImplementationOnce(async (command) =>
      response(command, {
        draftRevision: billedDraft,
        currentEvaluation: {
          disposition: "deny",
          reasons: ["rolling_spend_unavailable"],
          policyRevisionId: active.id,
          policySha256: active.policySha256,
          constraints: {
            requestedAt: diagnostic.asOf,
            ledgerCompleteness: {
              ...diagnostic,
              policyRevisionId: active.id,
              policySha256: active.policySha256,
            },
          },
        },
        draftEvaluation: {
          disposition: "deny",
          reasons: ["rolling_spend_unavailable"],
          policyRevisionId: billedDraft.id,
          policySha256: billedDraft.policySha256,
          constraints: {
            requestedAt: diagnostic.asOf,
            ledgerCompleteness: diagnostic,
          },
        },
        authorityIncreases: [],
      }),
    );
    await simulate();
    expect(container.textContent).toContain(
      "Current policy: ledger completeness",
    );
    expect(container.textContent).not.toContain("unavailable or invalid");
    await renderBilled({
      ...active,
      id: "55555555-5555-4555-8555-555555555555",
      policySha256: "c".repeat(64),
      policy: {
        ...active.policy,
        rollingSpendCeiling: {
          periodDays: 30,
          ceilingMicros: active.policy.rollingSpendCeiling!.ceilingMicros,
        },
      },
    });
    expect(container.textContent).toContain(
      "Ledger diagnostic snapshot is stale",
    );
    expect(container.textContent).not.toContain("unavailable or invalid");
    expect(container.textContent).not.toContain(
      "Current policy: ledger completeness",
    );
    expect(submit).toHaveBeenCalledTimes(1);
  });
  it("marks a comparison stale after activation changes and clears it when input changes", async () => {
    field("simulationDraft", draft.id);
    submit.mockImplementationOnce(async (command) => response(command));
    await simulate();
    await render({ ...draft, status: "active" }, []);
    expect(container.textContent).toContain("Policy state changed");
    await act(async () =>
      container
        .querySelector("select[name=simulationImpact]")!
        .dispatchEvent(new Event("change", { bubbles: true })),
    );
    expect(container.textContent).not.toContain("As if draft");
  });
  it("suppresses duplicate requests and disables editing during a simulation", async () => {
    field("simulationDraft", draft.id);
    let resolve!: (value: Response) => void;
    submit.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    await simulate();
    await simulate();
    expect(submit).toHaveBeenCalledOnce();
    expect(container.querySelector("fieldset")!.disabled).toBe(true);
    await act(async () => resolve(response(submit.mock.calls[0]![0])));
    expect(container.querySelector("fieldset")!.disabled).toBe(false);
  });
  it("marks a comparison stale when application controls change without a policy revision change", async () => {
    field("simulationDraft", draft.id);
    submit.mockImplementationOnce(async (command) => response(command));
    await simulate();
    await render(null, [draft], false);
    expect(container.textContent).toContain("Policy state changed");
  });
  it("does not display a prior application's comparison after scope changes", async () => {
    field("simulationDraft", draft.id);
    submit.mockImplementationOnce(async (command) => response(command));
    await simulate();
    await act(async () =>
      root.render(
        <OperatorAutonomySimulation
          applicationId="66666666-6666-4666-8666-666666666666"
          capability="social.publish"
          actionType="mastodon_post"
          activeRevision={null}
          drafts={[draft]}
          externalActionsEnabled={true}
          killControl={null}
        />,
      ),
    );
    expect(container.textContent).not.toContain("As if draft");
    expect(container.textContent).not.toContain(draft.id);
  });
});
