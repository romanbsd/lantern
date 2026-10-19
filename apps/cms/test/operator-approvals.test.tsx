/// <reference lib="dom" />

// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { DashboardPendingApproval } from "@lantern/db";
import { githubIssueCreateCapability } from "@lantern/contracts";
import { FieldDiff } from "../src/operator-ui/field-diff.js";
import { OperatorApprovals } from "../src/components/OperatorApprovals.js";
import ApprovalsPage from "../src/app/(operator)/approvals/page.js";
import { submitLanternCommand } from "../src/lantern-command-endpoint.js";

const { pendingApprovals, refresh, requireOperatorUser } = vi.hoisted(() => ({
  pendingApprovals: vi.fn(),
  refresh: vi.fn(),
  requireOperatorUser: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternDashboardStore: () => ({ pendingApprovals }),
}));
vi.mock("../src/lantern-command-endpoint.js", () => ({
  submitLanternCommand: vi.fn(),
}));

const approvals: readonly DashboardPendingApproval[] = [
  {
    kind: "asset",
    approvalId: "b1111111-1111-4111-8111-111111111111",
    actionId: null,
    applicationId: "a1111111-1111-4111-8111-111111111111",
    applicationName: "Spore",
    subject: "Launch campaign",
    risk: "medium",
    requestedAt: "2026-09-07T10:00:00.000Z",
    requestSha256: null,
    previewDiff: null,
    githubIssuePreviewState: null,
  },
  {
    kind: "external_action",
    approvalId: "b2222222-2222-4222-8222-222222222222",
    actionId: "c2222222-2222-4222-8222-222222222222",
    applicationId: "a2222222-2222-4222-8222-222222222222",
    applicationName: "Mycologist",
    subject: "publisher.write",
    risk: "high",
    requestedAt: "2026-09-07T11:00:00.000Z",
    requestSha256: "a".repeat(64),
    previewDiff: [
      {
        type: "CHANGE",
        path: ["listing", "title"],
        oldValue: "Old title",
        value: "New title",
      },
    ],
    githubIssuePreviewState: null,
  },
];

const githubApproval: DashboardPendingApproval = {
  ...approvals[1]!,
  approvalId: "b3333333-3333-4333-8333-333333333333",
  actionId: "c3333333-3333-4333-8333-333333333333",
  subject: githubIssueCreateCapability,
  requestSha256: "d".repeat(64),
  githubIssuePreviewState: "valid",
  previewDiff: [
    { type: "CREATE", path: ["title"], value: "A <guide>" },
    { type: "CREATE", path: ["body"], value: "Line one\n<!-- marker -->" },
    { type: "CREATE", path: ["repository"], value: "Example/Repo" },
    { type: "CREATE", path: ["baseBranch"], value: "main" },
    { type: "CREATE", path: ["roadmapItemId"], value: "roadmap-id" },
    { type: "CREATE", path: ["decisionId"], value: "decision-id" },
    { type: "CREATE", path: ["citedEvidenceId"], value: "evidence-id" },
    { type: "CREATE", path: ["writeConnectionId"], value: "connection-id" },
  ],
};

describe("OperatorApprovals", () => {
  beforeEach(() => {
    pendingApprovals.mockReset();
    refresh.mockReset();
    requireOperatorUser.mockReset();
    vi.mocked(submitLanternCommand).mockReset();
  });

  afterEach(() => {
    document.body.replaceChildren();
  });

  it("renders field-level before and after instead of a JSON entries blob", () => {
    const html = renderToStaticMarkup(
      <FieldDiff entries={approvals[1]?.previewDiff ?? []} />,
    );

    expect(html).toContain("listing.title");
    expect(html).toContain("Old title");
    expect(html).toContain("New title");
    expect(html).not.toContain("[{&quot;type&quot;");
  });

  it("renders absent, null, array, object, empty-array, and root values structurally", () => {
    const html = renderToStaticMarkup(
      <FieldDiff
        entries={[
          { type: "CREATE", path: [], oldValue: undefined, value: null },
          {
            type: "CHANGE",
            path: ["audiences"],
            oldValue: [],
            value: ["beginners", { locale: "en" }],
          },
        ]}
      />,
    );

    expect(html).toContain("(root)");
    expect(html).toContain("not present");
    expect(html).toContain("null");
    expect(html).toContain("[]");
    expect(html).toContain("beginners");
    expect(html).toContain("locale");
    expect(html).toContain("en");
  });

  it("renders the exact empty inbox copy", () => {
    const html = renderToStaticMarkup(<OperatorApprovals approvals={[]} />);
    expect(html).toContain("No pending approvals.");
  });

  it("submits the correct asset command and reuses its idempotency key", async () => {
    vi.mocked(submitLanternCommand)
      .mockResolvedValueOnce(
        Response.json({ error: "conflict" }, { status: 409 }),
      )
      .mockResolvedValueOnce(Response.json({ ok: true }));
    const { container, root } = await renderApprovals([approvals[0]!]);
    const approve = container.querySelector<HTMLButtonElement>(
      'button[data-action="approve"]',
    )!;

    await click(approve);
    expect(container.textContent).toContain("State changed — refresh");
    expect(refresh).toHaveBeenCalledTimes(1);
    await click(approve);

    expect(submitLanternCommand).toHaveBeenNthCalledWith(
      1,
      {
        type: "approval.resolve",
        applicationId: approvals[0]!.applicationId,
        approvalId: approvals[0]!.approvalId,
        input: { status: "approved", reason: null },
      },
      expect.any(String),
    );
    expect(submitLanternCommand).toHaveBeenNthCalledWith(
      2,
      expect.any(Object),
      vi.mocked(submitLanternCommand).mock.calls[0]?.[1],
    );
    expect(refresh).toHaveBeenCalledTimes(2);
    root.unmount();
  });

  it("submits the correct external-action rejection", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      Response.json({ ok: true }),
    );
    const { container, root } = await renderApprovals([approvals[1]!]);
    const reason = container.querySelector<HTMLTextAreaElement>("textarea")!;
    changeInput(reason, "Claims need evidence");

    await click(
      container.querySelector<HTMLButtonElement>(
        'button[data-action="reject"]',
      )!,
    );

    expect(submitLanternCommand).toHaveBeenCalledWith(
      {
        type: "external_action.resolve",
        applicationId: approvals[1]!.applicationId,
        actionId: approvals[1]!.actionId,
        input: { status: "rejected", reason: "Claims need evidence" },
      },
      expect.any(String),
    );
    root.unmount();
  });

  it("renders the validated GitHub preview as escaped text and allows approval", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      Response.json({ ok: true }),
    );
    const html = renderToStaticMarkup(
      <OperatorApprovals approvals={[githubApproval]} />,
    );
    expect(html).toContain("Exact proposed change");
    expect(html).toContain("A &lt;guide&gt;");
    expect(html).toContain("&lt;!-- marker --&gt;");
    expect(html).toContain("repository.issue.create.github");
    expect(html).toContain("d".repeat(64));
    for (const field of [
      "title",
      "body",
      "repository",
      "baseBranch",
      "roadmapItemId",
      "decisionId",
      "citedEvidenceId",
      "writeConnectionId",
    ])
      expect(html).toContain(field);
    const { container, root } = await renderApprovals([githubApproval]);
    const approve = container.querySelector<HTMLButtonElement>(
      'button[data-action="approve"]',
    )!;
    expect(approve.disabled).toBe(false);
    await click(approve);
    expect(submitLanternCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "external_action.resolve",
        input: { status: "approved", reason: null },
      }),
      expect.any(String),
    );
    root.unmount();
  });

  it.each([
    { label: "unavailable state", state: "unavailable", previewDiff: null },
    { label: "missing state", state: undefined, previewDiff: null },
    {
      label: "valid state with null preview",
      state: "valid",
      previewDiff: null,
    },
    {
      label: "valid state with empty preview",
      state: "valid",
      previewDiff: [],
    },
  ] as const)(
    "blocks GitHub approval for $label while preserving rejection",
    async ({ state, previewDiff }) => {
      vi.mocked(submitLanternCommand).mockResolvedValue(
        Response.json({ ok: true }),
      );
      const approval = {
        ...githubApproval,
        githubIssuePreviewState: state,
        previewDiff,
      } as DashboardPendingApproval;
      const { container, root } = await renderApprovals([approval]);
      expect(container.textContent).toContain(
        "Exact GitHub issue preview is unavailable. Refresh or reject this request.",
      );
      const approve = container.querySelector<HTMLButtonElement>(
        'button[data-action="approve"]',
      )!;
      expect(approve.disabled).toBe(true);

      const form = container.querySelector("form")!;
      flushSync(() =>
        form.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        ),
      );
      await nextTick();
      expect(submitLanternCommand).not.toHaveBeenCalled();
      expect(approve.disabled).toBe(true);

      await click(
        container.querySelector<HTMLButtonElement>(
          'button[data-action="reject"]',
        )!,
      );
      expect(submitLanternCommand).toHaveBeenCalledWith(
        {
          type: "external_action.resolve",
          applicationId: approval.applicationId,
          actionId: approval.actionId,
          input: { status: "rejected", reason: null },
        },
        expect.any(String),
      );
      root.unmount();
    },
  );

  it("surfaces a provider rejection without refreshing authoritative state", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response("Approval service unavailable", { status: 503 }),
    );
    const { container, root } = await renderApprovals([approvals[0]!]);

    await click(
      container.querySelector<HTMLButtonElement>(
        'button[data-action="approve"]',
      )!,
    );

    expect(container.textContent).toContain("Approval service unavailable");
    expect(refresh).not.toHaveBeenCalled();
    root.unmount();
  });

  it("surfaces transport failures and leaves the decision retryable", async () => {
    vi.mocked(submitLanternCommand).mockRejectedValue(
      new Error("Network unavailable"),
    );
    const { container, root } = await renderApprovals([approvals[0]!]);
    const approve = container.querySelector<HTMLButtonElement>(
      'button[data-action="approve"]',
    )!;

    await click(approve);

    expect(container.textContent).toContain("Network unavailable");
    expect(approve.disabled).toBe(false);
    expect(refresh).not.toHaveBeenCalled();
    root.unmount();
  });

  it("authenticates before loading the production approvals model", async () => {
    pendingApprovals.mockResolvedValue(approvals);

    const page = await ApprovalsPage();
    const html = renderToStaticMarkup(page);

    expect(requireOperatorUser).toHaveBeenCalledWith("/approvals");
    expect(pendingApprovals).toHaveBeenCalledTimes(1);
    expect(requireOperatorUser.mock.invocationCallOrder[0]).toBeLessThan(
      pendingApprovals.mock.invocationCallOrder[0] ?? 0,
    );
    expect(html).toContain("Approvals inbox");
  });

  it("does not read approvals when authentication rejects", async () => {
    requireOperatorUser.mockRejectedValue(new Error("redirect"));
    await expect(ApprovalsPage()).rejects.toThrow("redirect");
    expect(pendingApprovals).not.toHaveBeenCalled();
  });
});

async function renderApprovals(value: readonly DashboardPendingApproval[]) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  flushSync(() => root.render(<OperatorApprovals approvals={value} />));
  await nextTick();
  return { container, root };
}

async function click(button: HTMLButtonElement) {
  flushSync(() => button.click());
  await nextTick();
  await nextTick();
}

function changeInput(element: HTMLTextAreaElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value",
  );
  descriptor?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

function nextTick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
