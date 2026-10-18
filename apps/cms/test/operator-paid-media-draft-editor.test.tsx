// @vitest-environment jsdom
/// <reference lib="dom" />
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PaidMediaDraftSummary } from "@lantern/db";
import { OperatorPaidMediaDraftEditor } from "../src/components/OperatorPaidMediaDraftEditor.js";

const { submitLanternCommand, refresh } = vi.hoisted(() => ({
  submitLanternCommand: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("../src/lantern-command-endpoint.js", () => ({ submitLanternCommand }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const applicationId = "11111111-1111-4111-8111-111111111111";
const bindingId = "22222222-2222-4222-8222-222222222222";
const campaignId = "33333333-3333-4333-8333-333333333333";
const draftId = "44444444-4444-4444-8444-444444444444";
const requestId = "55555555-5555-4555-8555-555555555555";
const spec = {
  bindingId,
  campaignId,
  experimentId: null,
  objective: "app_install",
  audience: {
    countries: ["US"],
    languages: ["en"],
    platforms: ["ios"],
    ageMin: 18,
    ageMax: null,
    estimatedSizeMin: 1000,
    estimatedSizeMax: 50000,
  },
  creatives: [
    {
      assetId: "66666666-6666-4666-8666-666666666666",
      contentSha256: "a".repeat(64),
    },
  ],
  landingUrl: "https://example.com/start",
  tracking: {
    utmSource: "google",
    utmMedium: "cpc",
    utmCampaign: "launch",
    utmContent: null,
    utmTerm: null,
  },
  conversionEvent: "signup_completed",
  primaryMetricSeriesId: "77777777-7777-4777-8777-777777777777",
  guardrailMetricSeriesIds: [],
  startsAt: "2026-10-05T00:00:00.000Z",
  endsAt: "2026-10-08T00:00:00.000Z",
  currency: "USD",
  dailyBudgetMicros: "1000000",
  lifetimeBudgetMicros: null,
  maxAuthorizedSpendMicros: "6000000",
  bidStrategy: "maximize_conversions",
  bidCeilingMicros: null,
  spendSemanticsRevision: "google@2026-09-conservative",
  assumptions: ["Baseline holds"],
  killConditions: ["Stop on tracking loss"],
};
const draft = {
  applicationId,
  draftId,
  revisionId: "88888888-8888-4888-8888-888888888888",
  revision: 1,
  state: "current",
  bindingId,
  campaignId,
  currency: "USD",
  startsAt: spec.startsAt,
  endsAt: spec.endsAt,
  maxAuthorizedSpendMicros: "6000000",
  effectiveWorstCaseSpendMicros: "6000000",
  scheduledDays: 3,
  createdAt: "2026-10-03T00:00:00.000Z",
} satisfies PaidMediaDraftSummary;

let root: Root;
let container: HTMLDivElement;
async function render(drafts: PaidMediaDraftSummary[] = []) {
  await act(async () =>
    root.render(
      <OperatorPaidMediaDraftEditor
        applicationId={applicationId}
        drafts={drafts}
        bindings={[]}
        catalog={{
          campaigns: [],
          creatives: [],
          metrics: [],
          destinationHosts: [],
          conversionEvents: [],
          spendSemantics: [],
          truncated: { campaigns: false, creatives: false, metrics: false },
        }}
      />,
    ),
  );
}
async function setValue(
  element: HTMLTextAreaElement | HTMLInputElement | HTMLSelectElement,
  value: string,
) {
  await act(async () => {
    const prototype =
      element instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : element instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
      element,
      value,
    );
    element.dispatchEvent(new Event("change", { bubbles: true }));
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function click(label: string) {
  const button = [...container.querySelectorAll("button")].find((item) =>
    item.textContent?.includes(label),
  );
  if (!button) throw new Error(`Button not found: ${label}`);
  await act(async () => button.click());
}
function response(result: unknown) {
  return new Response(JSON.stringify({ result }), { status: 200 });
}
function historyResponse(
  evidence: unknown[],
  overrides: { currentRevisionId?: string; withdrawn?: boolean } = {},
) {
  return response({
    currentRevisionId: overrides.currentRevisionId ?? draft.revisionId,
    withdrawn: overrides.withdrawn ?? false,
    evidence,
  });
}
function eligible() {
  return {
    spec,
    previewSha256: "b".repeat(64),
    simulation: {
      decision: "eligible",
      reasonCodes: [],
      effectiveWorstCaseSpendMicros: "6000000",
    },
    providerDraftReadiness: {
      provider: "google",
      adapterVersion: "adport@0.6.1+lantern.1",
      completeDraftRepresentable: false,
      campaignShell: null,
      mappedFields: [],
      unmappedFields: ["creatives", "landingUrl"],
      blockers: [
        "full_draft_mapping_incomplete",
        "campaign_shell_objective_unsupported",
      ],
    },
  };
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  submitLanternCommand.mockReset();
  refresh.mockReset();
  vi.stubGlobal("crypto", { randomUUID: () => requestId });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("paid-media local draft editor", () => {
  it.each([undefined, "malformed"])(
    "refuses an incomplete campaign shell (%s) without enabling save",
    async (campaignShell) => {
      await render();
      await setValue(
        container.querySelector("textarea")!,
        JSON.stringify(spec),
      );
      const preview = eligible();
      submitLanternCommand.mockResolvedValueOnce(
        response({
          ...preview,
          providerDraftReadiness: {
            ...preview.providerDraftReadiness,
            campaignShell,
          },
        }),
      );
      await click("Preview locally");
      expect(container.textContent).toContain(
        "Preview response was incomplete",
      );
      expect(
        [...container.querySelectorAll("button")].find((item) =>
          item.textContent?.includes("Save eligible"),
        )?.disabled,
      ).toBe(true);
      expect(submitLanternCommand).toHaveBeenCalledOnce();
      expect(refresh).not.toHaveBeenCalled();
    },
  );
  it("previews only the selected saved revision and labels client-side validation honestly", async () => {
    await render([draft]);
    await setValue(
      [...container.querySelectorAll("select")].find((item) =>
        item.closest("label")?.textContent?.includes("Operation"),
      )!,
      draftId,
    );
    await setValue(
      container.querySelector("textarea")!,
      JSON.stringify({ ...spec, dailyBudgetMicros: "9999999" }),
    );
    submitLanternCommand.mockResolvedValueOnce(
      response({
        evidenceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        draftStateAtResponse: {
          currentRevisionId: draft.revisionId,
          withdrawn: false,
          revisionStillCurrent: true,
        },
        draftId,
        revisionId: draft.revisionId,
        previewSha256: "a".repeat(64),
        applied: false,
        completeDraftRepresentable: false,
        providerPreview: {
          summary: "Paused shell",
          changes: ["+ campaign PAUSED"],
          coercions: [],
          serverValidated: false,
        },
        unmappedFields: ["creatives", "landingUrl"],
      }),
    );
    await click("Preview saved shell with adport");
    expect(submitLanternCommand).toHaveBeenCalledWith({
      type: "paid_media.draft.provider_preview",
      applicationId,
      draftId,
      input: { expectedRevisionId: draft.revisionId },
    });
    expect(container.textContent).toContain(
      "Client-side preview only — not provider-validated",
    );
    expect(container.textContent).toContain(
      "Full remote draft handoff remains blocked",
    );
    expect(container.textContent).toContain("Unsaved JSON above is ignored");
    expect(container.textContent).not.toContain("pending_operation_id");
    await render([
      {
        ...draft,
        revisionId: "99999999-9999-4999-8999-999999999999",
        revision: 2,
      },
    ]);
    expect(container.textContent).not.toContain("Paused shell");
  });

  it("shows a saved provider result as historical when revision changed in flight", async () => {
    await render([draft]);
    await setValue(
      [...container.querySelectorAll("select")].find((item) =>
        item.closest("label")?.textContent?.includes("Operation"),
      )!,
      draftId,
    );
    submitLanternCommand.mockResolvedValueOnce(
      response({
        evidenceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        draftId,
        revisionId: draft.revisionId,
        previewSha256: "a".repeat(64),
        applied: false,
        completeDraftRepresentable: false,
        providerPreview: {
          summary: "Old paused shell",
          changes: [],
          coercions: [],
          serverValidated: true,
        },
        unmappedFields: ["creatives"],
        draftStateAtResponse: {
          currentRevisionId: "99999999-9999-4999-8999-999999999999",
          withdrawn: false,
          revisionStillCurrent: false,
        },
      }),
    );
    await click("Preview saved shell with adport");
    expect(container.textContent).toContain("historical only");
    expect(container.textContent).not.toContain("Old paused shell");
    expect(container.textContent).not.toContain("Provider-server validated");
  });

  it("loads saved preview evidence and labels older revisions as historical only", async () => {
    await render([draft]);
    await setValue(
      [...container.querySelectorAll("select")].find((item) =>
        item.closest("label")?.textContent?.includes("Operation"),
      )!,
      draftId,
    );
    const priorRevisionId = "99999999-9999-4999-8999-999999999999";
    const record = (
      revisionId: string,
      id: string,
      serverValidated: boolean,
    ) => ({
      id,
      applicationId,
      source: "paid_media:provider_shell_preview",
      createdAt: "2026-10-03T12:00:00.000Z",
      content: {
        draftId,
        revisionId,
        previewSha256: "b".repeat(64),
        applied: false,
        completeDraftRepresentable: false,
        providerPreview: {
          summary: serverValidated
            ? "Current paused shell"
            : "Old client-side shell",
          changes: ["+ campaign PAUSED"],
          coercions: [],
          serverValidated,
        },
        unmappedFields: ["creatives"],
      },
    });
    submitLanternCommand.mockResolvedValueOnce(
      historyResponse([
        record(draft.revisionId, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", true),
        record(priorRevisionId, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", false),
      ]),
    );
    await click("Load saved preview history");
    expect(submitLanternCommand).toHaveBeenCalledWith({
      type: "paid_media.draft.provider_preview_history",
      applicationId,
      draftId,
    });
    expect(container.textContent).toContain("Current saved revision");
    expect(container.textContent).toContain(
      "Earlier revision — historical only",
    );
    expect(container.textContent).toContain("client-side preview only");
    expect(container.textContent).toContain(
      "No approval, remote draft creation, or delivery.",
    );
    expect(container.textContent).toContain("not a current readiness verdict");
    expect(container.textContent).not.toContain("pending_operation_id");
    await render([
      {
        ...draft,
        revisionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        revision: 2,
      },
    ]);
    expect(container.textContent).not.toContain("Current saved revision");
    expect(container.textContent).not.toContain("Old client-side shell");
    submitLanternCommand.mockResolvedValueOnce(
      historyResponse(
        [
          record(
            draft.revisionId,
            "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            true,
          ),
          record(
            priorRevisionId,
            "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            false,
          ),
        ],
        { currentRevisionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" },
      ),
    );
    await click("Load saved preview history");
    expect(
      container.textContent?.match(/Earlier revision — historical only/g),
    ).toHaveLength(2);
  });

  it("does not present empty or cross-application history as successful validation", async () => {
    await render([draft]);
    await setValue(
      [...container.querySelectorAll("select")].find((item) =>
        item.closest("label")?.textContent?.includes("Operation"),
      )!,
      draftId,
    );
    submitLanternCommand.mockResolvedValueOnce(historyResponse([]));
    await click("Load saved preview history");
    expect(container.textContent).toContain("Validation is unknown");
    submitLanternCommand.mockResolvedValueOnce(
      historyResponse([
        {
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          applicationId: "99999999-9999-4999-8999-999999999999",
          source: "paid_media:provider_shell_preview",
          createdAt: "2026-10-03T12:00:00.000Z",
          content: {},
        },
      ]),
    );
    await click("Load saved preview history");
    expect(container.textContent).toContain("history was incomplete");
    expect(container.textContent).not.toContain("Current saved revision");
  });

  it("warns when the server reports a newer saved revision than the open page", async () => {
    await render([draft]);
    await setValue(
      [...container.querySelectorAll("select")].find((item) =>
        item.closest("label")?.textContent?.includes("Operation"),
      )!,
      draftId,
    );
    submitLanternCommand.mockResolvedValueOnce(
      historyResponse([], {
        currentRevisionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      }),
    );
    await click("Load saved preview history");
    expect(container.textContent).toContain("Draft authority changed");
    expect(container.textContent).not.toContain("Current saved revision");
  });

  it("refuses an apparent provider success without a persisted evidence ID", async () => {
    await render([draft]);
    await setValue(
      [...container.querySelectorAll("select")].find((item) =>
        item.closest("label")?.textContent?.includes("Operation"),
      )!,
      draftId,
    );
    submitLanternCommand.mockResolvedValueOnce(
      response({
        draftId,
        revisionId: draft.revisionId,
        previewSha256: "a".repeat(64),
        applied: false,
        completeDraftRepresentable: false,
        providerPreview: {
          summary: "Unrecorded paused shell",
          changes: [],
          coercions: [],
          serverValidated: true,
        },
        unmappedFields: ["creatives"],
      }),
    );
    await click("Preview saved shell with adport");
    expect(container.textContent).toContain("response was incomplete");
    expect(container.textContent).not.toContain("Unrecorded paused shell");
  });

  it("rejects forged or malformed preview history fields", async () => {
    await render([draft]);
    await setValue(
      [...container.querySelectorAll("select")].find((item) =>
        item.closest("label")?.textContent?.includes("Operation"),
      )!,
      draftId,
    );
    const valid = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      applicationId,
      source: "paid_media:provider_shell_preview",
      createdAt: "2026-10-03T12:00:00.000Z",
      content: {
        draftId,
        revisionId: draft.revisionId,
        previewSha256: "b".repeat(64),
        applied: false,
        completeDraftRepresentable: false,
        providerPreview: {
          summary: "Should stay hidden",
          changes: [],
          coercions: [],
          serverValidated: true,
        },
        unmappedFields: ["creatives"],
      },
    };
    for (const invalid of [
      { ...valid, id: "not-a-uuid" },
      { ...valid, source: "operator:unverified" },
      { ...valid, createdAt: "not-a-date" },
      { ...valid, content: { ...valid.content, applied: true } },
      { ...valid, content: { ...valid.content, draftId: requestId } },
    ]) {
      submitLanternCommand.mockResolvedValueOnce(historyResponse([invalid]));
      await click("Load saved preview history");
      expect(container.textContent).toContain("history was incomplete");
      expect(container.textContent).not.toContain("Should stay hidden");
    }
  });

  it("keeps provider refusal visible and does not render an incomplete preview", async () => {
    await render([draft]);
    await setValue(
      [...container.querySelectorAll("select")].find((item) =>
        item.closest("label")?.textContent?.includes("Operation"),
      )!,
      draftId,
    );
    submitLanternCommand.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: "PaidMediaProviderPreviewUnavailableError",
          reason: "Bound adport connection is unavailable or under-scoped",
        }),
        { status: 422 },
      ),
    );
    await click("Preview saved shell with adport");
    expect(container.textContent).toContain("under-scoped");
    expect(container.textContent).not.toContain("Provider-server validated");
  });
  it("keeps actionable preview refusals instead of replacing them with a generic error", async () => {
    await render();
    await setValue(container.querySelector("textarea")!, JSON.stringify(spec));
    submitLanternCommand.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: "PaidMediaDraftRejectedError",
          reasonCodes: ["reconciliation_stale"],
        }),
        { status: 422 },
      ),
    );
    await click("Preview locally");
    expect(container.textContent).toContain("reconciliation_stale");
    expect(container.textContent).not.toContain(
      "Preview response was incomplete",
    );
  });

  it("requires a valid eligible preview and invalidates it when the spec changes", async () => {
    await render();
    await setValue(container.querySelector("textarea")!, "{}");
    await click("Preview locally");
    expect(submitLanternCommand).not.toHaveBeenCalled();
    expect(container.textContent).toContain("bindingId");
    await setValue(container.querySelector("textarea")!, JSON.stringify(spec));
    submitLanternCommand.mockResolvedValueOnce(response(eligible()));
    await click("Preview locally");
    expect(submitLanternCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "paid_media.draft.preview",
        applicationId,
      }),
    );
    expect(container.textContent).toContain("Worst-case spend");
    expect(container.textContent).toContain("Remote draft handoff: blocked");
    expect(container.textContent).toContain("creatives, landingUrl");
    expect(
      [...container.querySelectorAll("button")].find((item) =>
        item.textContent?.includes("Save eligible"),
      )?.disabled,
    ).toBe(false);
    await setValue(
      container.querySelector("textarea")!,
      JSON.stringify({ ...spec, dailyBudgetMicros: "2000000" }),
    );
    expect(
      [...container.querySelectorAll("button")].find((item) =>
        item.textContent?.includes("Save eligible"),
      )?.disabled,
    ).toBe(true);
  });

  it("saves only a previewed local draft and keeps its request id after an ambiguous failure", async () => {
    await render();
    await setValue(container.querySelector("textarea")!, JSON.stringify(spec));
    submitLanternCommand
      .mockResolvedValueOnce(response(eligible()))
      .mockRejectedValueOnce(new Error("network lost"))
      .mockResolvedValueOnce(response({ revision: { draftId } }));
    await click("Preview locally");
    await click("Save eligible draft");
    expect(container.textContent).toContain("result uncertain");
    await click("Save eligible draft");
    const first = submitLanternCommand.mock.calls[1]![0];
    const retry = submitLanternCommand.mock.calls[2]![0];
    expect(first).toEqual(retry);
    expect(first).toMatchObject({
      type: "paid_media.draft.create",
      input: { requestId },
    });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("keeps the same request id after re-previewing unchanged content", async () => {
    const randomUUID = vi
      .fn()
      .mockReturnValueOnce(requestId)
      .mockReturnValueOnce("99999999-9999-4999-8999-999999999999");
    vi.stubGlobal("crypto", { randomUUID });
    await render();
    await setValue(container.querySelector("textarea")!, JSON.stringify(spec));
    submitLanternCommand
      .mockResolvedValueOnce(response(eligible()))
      .mockRejectedValueOnce(new Error("network lost"))
      .mockResolvedValueOnce(
        response({ ...eligible(), previewSha256: "c".repeat(64) }),
      )
      .mockResolvedValueOnce(response({ revision: { draftId } }));
    await click("Preview locally");
    await click("Save eligible draft");
    await click("Preview locally");
    await click("Save eligible draft");
    expect(submitLanternCommand.mock.calls[1]![0].input.requestId).toBe(
      requestId,
    );
    expect(submitLanternCommand.mock.calls[3]![0].input.requestId).toBe(
      requestId,
    );
    expect(randomUUID).toHaveBeenCalledOnce();
  });

  it("rejects a cross-binding revision locally and withdraws through an idempotent command", async () => {
    await render([draft]);
    await setValue(
      [...container.querySelectorAll("select")].find((item) =>
        item.closest("label")?.textContent?.includes("Operation"),
      )!,
      draftId,
    );
    await setValue(
      container.querySelector("textarea")!,
      JSON.stringify({
        ...spec,
        bindingId: "99999999-9999-4999-8999-999999999999",
      }),
    );
    await click("Preview locally");
    expect(container.textContent).toContain(
      "retain the draft's binding and campaign",
    );
    expect(submitLanternCommand).not.toHaveBeenCalled();
    await setValue(
      [...container.querySelectorAll("input")].find((item) =>
        item.closest("label")?.textContent?.includes("Withdrawal reason"),
      )!,
      "Stop this plan",
    );
    submitLanternCommand.mockResolvedValueOnce(
      response({ withdrawal: { draftId } }),
    );
    await click("Withdraw selected");
    expect(submitLanternCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "paid_media.draft.withdraw",
        draftId,
        input: {
          requestId,
          expectedCurrentRevision: 1,
          reason: "Stop this plan",
        },
      }),
    );
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("inspects withdrawn draft evidence without enabling any draft or provider action", async () => {
    await render([{ ...draft, state: "withdrawn" }]);
    await setValue(
      [...container.querySelectorAll("select")].find((item) =>
        item.closest("label")?.textContent?.includes("Operation"),
      )!,
      draftId,
    );
    expect(container.textContent).toContain("Inspect withdrawn campaign");
    expect(container.textContent).toContain(
      "saved preview history remains available",
    );
    expect(container.querySelector("textarea")?.disabled).toBe(true);
    expect(container.textContent).not.toContain(
      "Preview saved shell with adport",
    );
    expect(container.textContent).not.toContain(
      "Withdraw selected local draft",
    );
    expect(
      [...container.querySelectorAll("button")].find((item) =>
        item.textContent?.includes("Preview locally"),
      )?.disabled,
    ).toBe(true);
    expect(
      [...container.querySelectorAll("button")].find((item) =>
        item.textContent?.includes("Save eligible draft"),
      )?.disabled,
    ).toBe(true);
    submitLanternCommand.mockResolvedValueOnce(
      historyResponse(
        [
          {
            id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            applicationId,
            source: "paid_media:provider_shell_preview",
            createdAt: "2026-10-03T12:00:00.000Z",
            content: {
              draftId,
              revisionId: draft.revisionId,
              previewSha256: "b".repeat(64),
              applied: false,
              completeDraftRepresentable: false,
              providerPreview: {
                summary: "Retained paused shell",
                changes: ["+ campaign PAUSED"],
                coercions: [],
                serverValidated: true,
              },
              unmappedFields: ["creatives"],
            },
          },
        ],
        { withdrawn: true },
      ),
    );
    await click("Load saved preview history");
    expect(submitLanternCommand).toHaveBeenCalledExactlyOnceWith({
      type: "paid_media.draft.provider_preview_history",
      applicationId,
      draftId,
    });
    expect(container.textContent).toContain("Retained paused shell");
    expect(container.textContent).toContain(
      "Withdrawn draft — historical only",
    );
    expect(container.textContent).not.toContain("Current saved revision");
    expect(container.textContent).not.toContain("Draft authority changed");
    await render([draft]);
    expect(container.textContent).not.toContain("Retained paused shell");
  });

  it("treats conflicting withdrawn page and server state as historical", async () => {
    await render([{ ...draft, state: "withdrawn" }]);
    await setValue(
      [...container.querySelectorAll("select")].find((item) =>
        item.closest("label")?.textContent?.includes("Operation"),
      )!,
      draftId,
    );
    submitLanternCommand.mockResolvedValueOnce(
      historyResponse([
        {
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          applicationId,
          source: "paid_media:provider_shell_preview",
          createdAt: "2026-10-03T12:00:00.000Z",
          content: {
            draftId,
            revisionId: draft.revisionId,
            previewSha256: "b".repeat(64),
            applied: false,
            completeDraftRepresentable: false,
            providerPreview: {
              summary: "Conflicting state",
              changes: [],
              coercions: [],
              serverValidated: true,
            },
            unmappedFields: [],
          },
        },
      ]),
    );
    await click("Load saved preview history");
    expect(container.textContent).toContain("Draft authority changed");
    expect(container.textContent).toContain(
      "Draft state changed — historical only",
    );
    expect(container.textContent).not.toContain("Current saved revision");
  });

  it("does not convert a selected draft into a new create when it is withdrawn elsewhere", async () => {
    await render([draft]);
    await setValue(
      [...container.querySelectorAll("select")].find((item) =>
        item.closest("label")?.textContent?.includes("Operation"),
      )!,
      draftId,
    );
    await setValue(container.querySelector("textarea")!, JSON.stringify(spec));
    await render([{ ...draft, state: "withdrawn" }]);
    expect(container.textContent).toContain("This draft is withdrawn");
    expect(
      [...container.querySelectorAll("button")].find((item) =>
        item.textContent?.includes("Preview locally"),
      )?.disabled,
    ).toBe(true);
    expect(
      [...container.querySelectorAll("button")].find((item) =>
        item.textContent?.includes("Save eligible draft"),
      )?.disabled,
    ).toBe(true);
    expect(submitLanternCommand).not.toHaveBeenCalled();
  });
});
