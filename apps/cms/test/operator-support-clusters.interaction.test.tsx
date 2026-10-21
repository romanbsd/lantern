// @vitest-environment jsdom
/// <reference lib="dom" />
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApplicationIdSchema,
  SupportProductClusterSchema,
  SupportProductSignalSchema,
  SupportProductMaterializationSchema,
} from "@lantern/contracts";
import { OperatorSupportClusters } from "../src/components/OperatorSupportClusters.js";

const { submitLanternCommand, refresh } = vi.hoisted(() => ({
  submitLanternCommand: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("../src/lantern-command-endpoint.js", () => ({ submitLanternCommand }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const applicationId = ApplicationIdSchema.parse(
  "11111111-1111-4111-8111-111111111111",
);
const signalId = "22222222-2222-4222-8222-222222222222";
const clusterId = "33333333-3333-4333-8333-333333333333";
const signal = SupportProductSignalSchema.parse({
  id: signalId,
  applicationId,
  signalKind: "bug",
  statement: "The export fails",
  sourceEvidenceIds: ["44444444-4444-4444-8444-444444444444"],
  confidence: 0.8,
  extractor: { kind: "human", id: "operator-1", revision: "1" },
  locale: null,
  appVersion: null,
  occurredAt: { start: "2026-10-20T00:00:00Z", end: "2026-10-20T00:00:00Z" },
  releaseId: null,
  releaseLinked: false,
  status: "validated",
  version: 2,
  canonicalSha256: "a".repeat(64),
  supersedesSignalId: null,
  recallBlocked: false,
  createdAt: "2026-10-20T00:00:00Z",
  updatedAt: "2026-10-20T00:00:00Z",
});
const cluster = SupportProductClusterSchema.parse({
  id: clusterId,
  applicationId,
  signalKind: "bug",
  title: "Export failure",
  summary: "The export fails",
  memberSignalIds: [signalId],
  sourceEvidenceIds: signal.sourceEvidenceIds,
  version: 1,
  status: "proposed",
  firstSeenAt: "2026-10-20T00:00:00Z",
  lastSeenAt: "2026-10-20T00:00:00Z",
  distinctSourceCount: 1,
  locale: null,
  appVersion: null,
  canonicalSha256: "b".repeat(64),
  extractor: { kind: "human", id: "operator-1", revision: "1" },
  recallBlocked: false,
  createdAt: "2026-10-20T00:00:00Z",
  validatedAt: null,
});
let dispose: (() => Promise<void>) | undefined;
afterEach(async () => {
  await dispose?.();
  dispose = undefined;
  vi.clearAllMocks();
});

async function mount(
  props: {
    signals?: (typeof signal)[];
    detail?: typeof cluster;
    receipt?: ReturnType<typeof SupportProductMaterializationSchema.parse>;
  } = {},
) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <OperatorSupportClusters
        applicationId={applicationId}
        clusters={[]}
        signals={props.signals ?? []}
        {...(props.detail ? { detail: props.detail } : {})}
        {...("receipt" in props ? { receipt: props.receipt } : {})}
      />,
    ),
  );
  dispose = async () => {
    await act(async () => root.unmount());
    container.remove();
  };
  return {
    container,
    render: async (next: typeof props) =>
      act(async () =>
        root.render(
          <OperatorSupportClusters
            applicationId={applicationId}
            clusters={[]}
            signals={next.signals ?? []}
            {...(next.detail ? { detail: next.detail } : {})}
            {...("receipt" in next ? { receipt: next.receipt } : {})}
          />,
        ),
      ),
    submit: async (form: HTMLFormElement) =>
      act(async () =>
        form.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        ),
      ),
  };
}

describe("operator support clusters", () => {
  it("only offers validated scoped supported signals and sends an explicit human proposal", async () => {
    expect(signal).toMatchObject({
      applicationId,
      status: "validated",
      signalKind: "bug",
      recallBlocked: false,
    });
    const t = await mount({ signals: [signal] });
    expect(t.container.textContent).toContain("The export fails");
    expect(t.container.textContent).toContain("currently validated");
    submitLanternCommand.mockImplementationOnce(async (command) => ({
      ok: true,
      status: 200,
      json: async () => ({
        result: SupportProductClusterSchema.parse({
          ...cluster,
          title: command.input.title,
          summary: command.input.summary,
          memberSignalIds: command.input.memberSignalIds,
          extractor: command.input.extractor,
        }),
      }),
    }));
    const form = t.container.querySelector("form")!;
    (form.querySelector('input[name="title"]') as HTMLInputElement).value =
      "Export failure";
    (
      form.querySelector('textarea[name="summary"]') as HTMLTextAreaElement
    ).value = "The export fails";
    (form.querySelector('input[type="checkbox"]') as HTMLInputElement).checked =
      true;
    await t.submit(form);
    expect(submitLanternCommand.mock.calls[0]![0]).toMatchObject({
      type: "support_product_cluster.propose",
      applicationId,
      input: {
        signalKind: "bug",
        title: "Export failure",
        memberSignalIds: [signalId],
        extractor: {
          kind: "human",
          id: "payload-support-cluster",
          revision: "v1",
        },
      },
    });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("retries the frozen proposal after an ambiguous acknowledgement and props drift", async () => {
    submitLanternCommand.mockImplementationOnce(async (command) => ({
      ok: true,
      status: 200,
      json: async () => ({
        result: SupportProductClusterSchema.parse({
          ...cluster,
          title: command.input.title,
          summary: command.input.summary,
          memberSignalIds: command.input.memberSignalIds,
          extractor: { kind: "human", id: "operator-1", revision: "1" },
        }),
      }),
    }));
    submitLanternCommand.mockImplementationOnce(async (command) => ({
      ok: true,
      status: 200,
      json: async () => ({
        result: SupportProductClusterSchema.parse({
          ...cluster,
          title: command.input.title,
          summary: command.input.summary,
          memberSignalIds: command.input.memberSignalIds,
          extractor: command.input.extractor,
        }),
      }),
    }));
    const t = await mount({ signals: [signal] });
    const form = t.container.querySelector("form")!;
    (form.querySelector('input[name="title"]') as HTMLInputElement).value =
      "Export failure";
    (
      form.querySelector('textarea[name="summary"]') as HTMLTextAreaElement
    ).value = "The export fails";
    (form.querySelector('input[type="checkbox"]') as HTMLInputElement).checked =
      true;
    await t.submit(form);
    const originalCommand = submitLanternCommand.mock.calls[0]![0];
    const originalKey = submitLanternCommand.mock.calls[0]![1];
    expect(t.container.textContent).toContain("outcome was not confirmed");
    expect(
      (form.querySelector('input[name="title"]') as HTMLInputElement).disabled,
    ).toBe(true);
    const changedSignal = SupportProductSignalSchema.parse({
      ...signal,
      id: "88888888-8888-4888-8888-888888888888",
    });
    await t.render({ signals: [changedSignal] });
    const retry = Array.from(t.container.querySelectorAll("button")).find(
      (button) => button.textContent === "Retry same command",
    )!;
    await act(async () => retry.click());
    expect(submitLanternCommand).toHaveBeenCalledTimes(2);
    expect(submitLanternCommand.mock.calls[1]![0]).toEqual(originalCommand);
    expect(submitLanternCommand.mock.calls[1]![1]).toEqual(originalKey);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("requires signal review after an ambiguous proposal retry gets a conflict", async () => {
    submitLanternCommand.mockRejectedValueOnce(new Error("network ambiguity"));
    submitLanternCommand.mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: async () => ({ error: "version_conflict" }),
    });
    submitLanternCommand.mockImplementationOnce(async (command) => ({
      ok: true,
      status: 200,
      json: async () => ({
        result: SupportProductClusterSchema.parse({
          ...cluster,
          title: command.input.title,
          summary: command.input.summary,
          memberSignalIds: command.input.memberSignalIds,
          extractor: command.input.extractor,
        }),
      }),
    }));
    const t = await mount({ signals: [signal] });
    const form = t.container.querySelector("form")!;
    const title = form.querySelector('input[name="title"]') as HTMLInputElement;
    title.value = "Export failure";
    (
      form.querySelector('textarea[name="summary"]') as HTMLTextAreaElement
    ).value = "The export fails";
    (form.querySelector('input[type="checkbox"]') as HTMLInputElement).checked =
      true;
    await t.submit(form);
    const original = submitLanternCommand.mock.calls[0]!;
    await act(async () => {
      Array.from(t.container.querySelectorAll("button"))
        .find((button) => button.textContent === "Retry same command")!
        .click();
    });
    expect(submitLanternCommand.mock.calls[1]![0]).toEqual(original[0]);
    expect(submitLanternCommand.mock.calls[1]![1]).toEqual(original[1]);
    expect(title.disabled).toBe(true);
    await act(async () => {
      Array.from(t.container.querySelectorAll("button"))
        .find(
          (button) =>
            button.textContent === "Review current signals to propose again",
        )!
        .click();
    });
    title.value = "Reviewed export failure";
    await t.submit(form);
    expect(submitLanternCommand).toHaveBeenCalledTimes(3);
    expect(submitLanternCommand.mock.calls[2]![0].input.title).toBe(
      "Reviewed export failure",
    );
    expect(submitLanternCommand.mock.calls[2]![0].input.requestId).not.toBe(
      original[0].input.requestId,
    );
  });

  it("allows a newly reviewed disposition after a stale retry conflict", async () => {
    submitLanternCommand.mockRejectedValueOnce(new Error("network ambiguity"));
    submitLanternCommand.mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: async () => ({ error: "version_conflict" }),
    });
    submitLanternCommand.mockImplementationOnce(async (command) => ({
      ok: true,
      status: 200,
      json: async () => ({
        result: SupportProductClusterSchema.parse({
          ...cluster,
          version: command.input.expectedVersion + 1,
          status: "validated",
        }),
      }),
    }));
    const t = await mount({ detail: cluster });
    const form = t.container.querySelector("form")!;
    (form.querySelector("textarea") as HTMLTextAreaElement).value =
      "Reviewed once";
    await t.submit(form);
    const original = submitLanternCommand.mock.calls[0]!;
    await act(async () => {
      Array.from(t.container.querySelectorAll("button"))
        .find((button) => button.textContent === "Retry same command")!
        .click();
    });
    expect(submitLanternCommand.mock.calls[1]![0]).toEqual(original[0]);
    expect(submitLanternCommand.mock.calls[1]![1]).toEqual(original[1]);
    await t.render({
      detail: SupportProductClusterSchema.parse({ ...cluster, version: 2 }),
    });
    const freshForm = t.container.querySelector("form")!;
    (freshForm.querySelector("textarea") as HTMLTextAreaElement).value =
      "Reviewed refreshed version";
    await t.submit(freshForm);
    expect(submitLanternCommand).toHaveBeenCalledTimes(3);
    expect(submitLanternCommand.mock.calls[2]![0].input.expectedVersion).toBe(
      2,
    );
    expect(submitLanternCommand.mock.calls[2]![0].input.requestId).not.toBe(
      original[0].input.requestId,
    );
  });

  it("allows a newly reviewed materialization after a stale retry conflict", async () => {
    const validated = SupportProductClusterSchema.parse({
      ...cluster,
      status: "validated",
      version: 2,
    });
    submitLanternCommand.mockRejectedValueOnce(new Error("network ambiguity"));
    submitLanternCommand.mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: async () => ({ error: "version_conflict" }),
    });
    submitLanternCommand.mockImplementationOnce(async (command) => ({
      ok: true,
      status: 200,
      json: async () => ({
        result: SupportProductMaterializationSchema.parse({
          id: "55555555-5555-4555-8555-555555555555",
          applicationId,
          clusterId,
          clusterVersion: command.input.expectedVersion,
          clusterSha256: validated.canonicalSha256,
          feedbackId: "66666666-6666-4666-8666-666666666666",
          evidenceId: "77777777-7777-4777-8777-777777777777",
          category: "bug_report",
          createdAt: "2026-10-20T00:00:00Z",
        }),
      }),
    }));
    const t = await mount({ detail: validated });
    await t.submit(t.container.querySelector("form")!);
    const original = submitLanternCommand.mock.calls[0]!;
    await act(async () => {
      Array.from(t.container.querySelectorAll("button"))
        .find((button) => button.textContent === "Retry same command")!
        .click();
    });
    expect(submitLanternCommand.mock.calls[1]![0]).toEqual(original[0]);
    expect(submitLanternCommand.mock.calls[1]![1]).toEqual(original[1]);
    await t.render({
      detail: SupportProductClusterSchema.parse({ ...validated, version: 3 }),
    });
    await t.submit(t.container.querySelector("form")!);
    expect(submitLanternCommand).toHaveBeenCalledTimes(3);
    expect(submitLanternCommand.mock.calls[2]![0].input.expectedVersion).toBe(
      3,
    );
    expect(submitLanternCommand.mock.calls[2]![0].input.requestId).not.toBe(
      original[0].input.requestId,
    );
    expect(t.container.textContent).toContain("Feedback recorded");
  });

  it("keeps materialization unresolved for a wrong hash and retries the frozen receipt after props drift", async () => {
    const validated = SupportProductClusterSchema.parse({
      ...cluster,
      status: "validated",
      version: 2,
    });
    const makeReceipt = (clusterSha256: string) =>
      SupportProductMaterializationSchema.parse({
        id: "55555555-5555-4555-8555-555555555555",
        applicationId,
        clusterId,
        clusterVersion: validated.version,
        clusterSha256,
        feedbackId: "66666666-6666-4666-8666-666666666666",
        evidenceId: "77777777-7777-4777-8777-777777777777",
        category: "bug_report",
        createdAt: "2026-10-20T00:00:00Z",
      });
    submitLanternCommand.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ result: makeReceipt("c".repeat(64)) }),
    });
    submitLanternCommand.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ result: makeReceipt(validated.canonicalSha256) }),
    });
    const t = await mount({ detail: validated });
    await t.submit(t.container.querySelector("form")!);
    const original = submitLanternCommand.mock.calls[0]!;
    expect(t.container.textContent).toContain("outcome was not confirmed");
    await t.render({
      detail: SupportProductClusterSchema.parse({
        ...validated,
        version: 3,
        canonicalSha256: "c".repeat(64),
      }),
    });
    await act(async () => {
      Array.from(t.container.querySelectorAll("button"))
        .find((button) => button.textContent === "Retry same command")!
        .click();
    });
    expect(submitLanternCommand.mock.calls[1]![0]).toEqual(original[0]);
    expect(submitLanternCommand.mock.calls[1]![1]).toEqual(original[1]);
    expect(t.container.textContent).toContain("Feedback recorded");
  });

  it("withholds foreign details and ignores receipts outside the current scope", async () => {
    const foreignApplicationId = ApplicationIdSchema.parse(
      "99999999-9999-4999-8999-999999999999",
    );
    const foreignDetail = SupportProductClusterSchema.parse({
      ...cluster,
      applicationId: foreignApplicationId,
      title: "Private foreign title",
      summary: "Private foreign summary",
    });
    let t = await mount({ detail: foreignDetail });
    expect(t.container.textContent).toContain(
      "unavailable for this application",
    );
    for (const privateText of [
      "Private foreign title",
      "Private foreign summary",
      cluster.id,
      signalId,
      "Members",
      "Evidence",
    ]) {
      expect(t.container.textContent).not.toContain(privateText);
    }
    expect(t.container.querySelector("button")).toBeNull();
    expect(submitLanternCommand).not.toHaveBeenCalled();
    const validated = SupportProductClusterSchema.parse({
      ...cluster,
      status: "validated",
      version: 2,
    });
    const feedbackId = "66666666-6666-4666-8666-666666666666";
    const evidenceId = "77777777-7777-4777-8777-777777777777";
    const receipt = (application: string, receiptCluster: string) =>
      SupportProductMaterializationSchema.parse({
        id: "55555555-5555-4555-8555-555555555555",
        applicationId: ApplicationIdSchema.parse(application),
        clusterId: receiptCluster,
        clusterVersion: 1,
        clusterSha256: validated.canonicalSha256,
        feedbackId,
        evidenceId,
        category: "bug_report",
        createdAt: "2026-10-20T00:00:00Z",
      });
    for (const mismatchedReceipt of [
      receipt(applicationId, "88888888-8888-4888-8888-888888888888"),
      receipt(foreignApplicationId, clusterId),
    ]) {
      await t.render({ detail: validated, receipt: mismatchedReceipt });
      expect(t.container.textContent).toContain("historical");
      expect(t.container.textContent).toContain("Materialize feedback");
      expect(t.container.textContent).not.toContain(feedbackId);
      expect(t.container.textContent).not.toContain(evidenceId);
      expect(submitLanternCommand).not.toHaveBeenCalled();
    }
  });

  it("suppresses repeated materialization only for the current validated revision", async () => {
    const current = SupportProductMaterializationSchema.parse({
      id: "55555555-5555-4555-8555-555555555555",
      applicationId,
      clusterId,
      clusterVersion: 1,
      clusterSha256: cluster.canonicalSha256,
      feedbackId: "66666666-6666-4666-8666-666666666666",
      evidenceId: "77777777-7777-4777-8777-777777777777",
      category: "bug_report",
      createdAt: "2026-10-20T00:00:00Z",
    });
    const validated = SupportProductClusterSchema.parse({
      ...cluster,
      status: "validated",
      version: 2,
    });
    const t = await mount({ detail: validated, receipt: current });
    expect(t.container.textContent).toContain(current.feedbackId);
    expect(t.container.textContent).toContain("Current feedback receipt");
    expect(t.container.textContent).not.toContain("Materialize feedback");
    await dispose?.();
    dispose = undefined;
    const stale = SupportProductMaterializationSchema.parse({
      ...current,
      clusterSha256: "c".repeat(64),
    });
    const historical = await mount({ detail: validated, receipt: stale });
    expect(historical.container.textContent).toContain("historical");
    expect(historical.container.textContent).toContain("Materialize feedback");
  });
});
