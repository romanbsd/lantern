import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, vi } from "vitest";
import { ExternalActionAdmissionNotFoundError } from "@lantern/db";
import { externalActionAdmissionHistoryFixture } from "../../../test-support/external-action-admission-fixture.js";
import { externalActionTriageFixture } from "../../../test-support/external-action-triage-fixture.js";
import { dispatchGapFixture } from "../../../test-support/mastodon-dispatch-gap-fixture.js";
import { OperatorExternalActionTriage } from "../src/components/OperatorExternalActionTriage.js";
import { OperatorExternalActionAdmissions } from "../src/components/OperatorExternalActionAdmissions.js";
import HistoryPage from "../src/app/(operator)/applications/[applicationId]/autonomy/external-admissions/page.js";

const { auth, list, diagnose, notFound } = vi.hoisted(() => ({
  auth: vi.fn(async () => ({ id: "operator" })),
  list: vi.fn(),
  diagnose: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("not_found");
  }),
}));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser: auth }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternExternalActionAdmissionReadStore: () => ({ list, diagnose }),
}));
vi.mock("next/navigation", () => ({
  notFound,
  useRouter: () => ({ refresh: vi.fn() }),
}));
const applicationId = "11111111-1111-4111-8111-111111111111";
const page = (
  search: Record<string, string | string[] | undefined> = {},
  app = applicationId,
) =>
  HistoryPage({
    params: Promise.resolve({ applicationId: app }),
    searchParams: Promise.resolve(search),
  });
describe("operator Mastodon admission history", () => {
  it.each(["unanswered", "recorded-result", "recorded-gap", "succeeded"])(
    "renders gap history and offers only eligible snapshot controls: %s",
    (kind) => {
      const g = dispatchGapFixture();
      const f = externalActionTriageFixture(g.applicationId, g.input.actionId);
      f.currentAction = {
        ...f.currentAction,
        companyId: g.companyId,
        requestSha256: g.started.requestSha256,
        attemptCount: g.started.attempt,
        status: kind === "succeeded" ? "succeeded" : "reconciling",
      };
      f.currentAttemptDispatches = [g.started];
      if (kind === "recorded-result")
        f.currentAttemptDispatches.push({
          ...g.started,
          id: g.evidenceId,
          phase: "provider_result",
          startedId: g.started.id,
          outcome: "uncertain",
          failureKind: "network",
          statusCode: null,
          responseSha256: null,
        });
      if (kind === "recorded-gap") {
        f.currentAttemptDispatchGaps = [g];
        // Exercise the view's omission warning independently; the core suite
        // rejects an inconsistent count/flag pair before a production render.
        f.hasOlderCurrentAttemptDispatchGaps = true;
      }
      const html = renderToStaticMarkup(
        <OperatorExternalActionTriage triage={f} />,
      );
      expect(html).toContain(
        "Local missing-result inference, not a provider response",
      );
      expect(html.includes("Quarantine unanswered dispatch")).toBe(
        kind === "unanswered",
      );
      expect(html).not.toContain("Dispatch now");
      if (kind === "unanswered") {
        expect(html).toContain("server refuses live leases");
        expect(html).toContain("No gap receipt recorded");
      }
      if (kind === "recorded-gap") {
        expect(html).toContain(g.evidenceId);
        expect(html).toContain(g.started.id);
        expect(html).toContain("current_expired_lease");
        expect(html).toContain("Older gap receipts omitted");
        expect(html).toContain(`Gap receipt: ${g.evidenceId}`);
        expect(html).toContain("Queue read-only recovery");
        expect(html).not.toContain("No gap receipt recorded");
      }
    },
  );
  it("renders local settlement separately from provider result without acceptance authority", () => {
    const gap = dispatchGapFixture();
    const triage = externalActionTriageFixture(
      gap.applicationId,
      gap.input.actionId,
    );
    triage.currentAction = {
      ...triage.currentAction,
      companyId: gap.companyId,
      requestSha256: gap.started.requestSha256,
      attemptCount: gap.started.attempt,
    };
    triage.currentAttemptDispatches = [
      gap.started,
      {
        ...gap.started,
        id: gap.evidenceId,
        startedId: gap.started.id,
        phase: "invocation_settled",
        invocationState: "settled",
        scope: "local_invocation_only",
        providerResultConfirmation: "unconfirmed",
        dispatchPermissionGranted: false,
        replayPermissionGranted: false,
      },
    ];
    const html = renderToStaticMarkup(
      <OperatorExternalActionTriage triage={triage} />,
    );
    expect(html).toContain("Local invocation settled");
    expect(html).toContain("Not remote inactivity or acceptance proof");
    expect(html).not.toContain("Provider outcome:");
    expect(html).not.toContain("Accept verified publication");
    expect(html).not.toContain("Dispatch now");
  });
  it("renders safe provider checkpoints without copy, dispatch controls or exaggerated proof", () => {
    const f = externalActionTriageFixture();
    const c = f.currentAction;
    f.currentAttemptDispatches = [
      {
        id: "88888888-8888-4888-8888-888888888888",
        applicationId: c.applicationId,
        companyId: c.companyId,
        actionId: c.id,
        admissionId: "77777777-7777-4777-8777-777777777777",
        leaseId: "66666666-6666-4666-8666-666666666666",
        attempt: c.attemptCount,
        dispatchSequence: 1,
        requestSha256: c.requestSha256,
        recordedAt: f.readCompletedAt,
        phase: "provider_result",
        startedId: "55555555-5555-4555-8555-555555555555",
        outcome: "uncertain",
        failureKind: "network",
        statusCode: null,
        responseSha256: null,
      },
    ];
    const html = renderToStaticMarkup(
      <OperatorExternalActionTriage triage={f} />,
    );
    expect(html).toContain("Provider outcome: uncertain");
    expect(html).toContain("not proof the request reached Mastodon");
    expect(html).toContain("not a measured business outcome");
    expect(html).not.toMatch(/type="button"|Retry saved request/);
  });
  it("renders scoped recovery source claims and keeps absent observations distinct from a measured zero", () => {
    const f = externalActionTriageFixture();
    const c = f.currentAction;
    f.currentAttemptReconciliations = [
      {
        id: "88888888-8888-4888-8888-888888888888",
        applicationId: c.applicationId,
        companyId: c.companyId,
        actionId: c.id,
        admissionId: "77777777-7777-4777-8777-777777777777",
        leaseId: "66666666-6666-4666-8666-666666666666",
        attempt: c.attemptCount,
        dispatchSequence: 1,
        requestSha256: c.requestSha256,
        recordedAt: f.readCompletedAt,
        phase: "reconciliation_observed",
        version: "mastodon_reconciliation_observation_v1",
        dispatchStartedId: "55555555-5555-4555-8555-555555555555",
        providerResultId: "44444444-4444-4444-8444-444444444444",
        outcome: "read_failed",
        targetTextSha256: "a".repeat(64),
        windowStartedAt: f.readCompletedAt,
        windowEndedAt: f.readCompletedAt,
        readStartedAt: f.readCompletedAt,
        readCompletedAt: f.readCompletedAt,
        candidateCount: null,
        matchingCandidateCount: null,
        observedStatusId: null,
        observedStatusSha256: null,
        responseSha256: null,
        failureKind: "rate_limit",
        sourceClaim: true,
        dispatchPermissionGranted: false,
        replayPermissionGranted: false,
      },
    ];
    f.hasOlderCurrentAttemptReconciliations = true;
    const html = renderToStaticMarkup(
      <OperatorExternalActionTriage triage={f} />,
    );
    expect(html).toContain("Current-attempt recovery observations");
    expect(html).toContain("candidates unknown");
    expect(html).toContain("read_failed");
    expect(html).toContain("not independent confirmation");
    expect(html).toContain("cannot unblock publishing");
    expect(html).toContain("No match is not proof of absence");
    expect(html).toContain("Older current-attempt observations omitted");
    expect(html).not.toContain("No recovery observation recorded");
    expect(html).not.toMatch(/type="button"|Retry saved request/);
    f.currentAttemptReconciliations = [];
    f.hasOlderCurrentAttemptReconciliations = false;
    expect(
      renderToStaticMarkup(<OperatorExternalActionTriage triage={f} />),
    ).toContain("No recovery observation recorded for this attempt");
  });
  it("starts independent scoped reads concurrently without waiting for history", async () => {
    const h = externalActionAdmissionHistoryFixture();
    const id = h.items[0]!.currentAction.id;
    let completeHistory: ((value: typeof h) => void) | undefined;
    list.mockReturnValueOnce(
      new Promise<typeof h>((resolve) => {
        completeHistory = resolve;
      }),
    );
    diagnose.mockResolvedValueOnce(
      externalActionTriageFixture(applicationId, id),
    );
    const pending = page({ actionId: id });
    try {
      await vi.waitFor(() =>
        expect(diagnose).toHaveBeenLastCalledWith(applicationId, id),
      );
    } finally {
      if (completeHistory) completeHistory(h);
    }
    expect(renderToStaticMarkup(await pending)).toContain(
      "Selected action triage",
    );
  });
  it("renders selected triage despite an empty decision filter and validates the independent port", async () => {
    const h = externalActionAdmissionHistoryFixture();
    const id = h.items[0]!.currentAction.id;
    list.mockResolvedValueOnce({ ...h, items: [], nextCursor: null });
    diagnose.mockResolvedValueOnce(
      externalActionTriageFixture(applicationId, id),
    );
    const html = renderToStaticMarkup(
      await page({ actionId: id, decision: "allowed" }),
    );
    expect(html).toContain("Preflight-class failure");
    expect(html).toContain("does not prove no write happened");
    expect(html).toContain("different snapshots");
    expect(diagnose).toHaveBeenLastCalledWith(applicationId, id);
    list.mockResolvedValueOnce(h);
    diagnose.mockResolvedValueOnce(externalActionTriageFixture());
    await expect(page({ actionId: id })).rejects.toThrow(
      "Triage scope mismatch",
    );
    list.mockResolvedValueOnce(h);
    diagnose.mockRejectedValueOnce(new Error("triage offline"));
    await expect(page({ actionId: id })).rejects.toThrow("triage offline");
  });
  it("keeps reconciliation warnings prominent without replay controls", () => {
    const f = externalActionTriageFixture();
    f.currentAction.status = "reconciling";
    f.classification = "reconciliation_required";
    const html = renderToStaticMarkup(
      <OperatorExternalActionTriage triage={f} />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("Do not blindly retry");
    expect(html).toContain("older attempt receipts are excluded");
    expect(html).not.toMatch(/type="button"|Dispatch now|Retry saved request/);
  });
  it("displays refusal and bounded provenance without granting permission", () => {
    const h = externalActionAdmissionHistoryFixture();
    const a = h.items[0]!.admission;
    const {
      id,
      applicationId,
      companyId,
      actionId,
      requestSha256,
      leaseId,
      attempt,
      dispatchSequence,
      admitted,
      evaluatedAt,
    } = a;
    const f = externalActionTriageFixture(applicationId, actionId, {
      currentAction: { ...h.items[0]!.currentAction, status: "failed" },
      lastFailureCode: "social_publication_admission_refused",
      currentAttemptAdmissions: [
        {
          id,
          applicationId,
          companyId,
          actionId,
          requestSha256,
          leaseId,
          attempt,
          dispatchSequence,
          admitted,
          evaluatedAt,
        },
      ],
    });
    const html = renderToStaticMarkup(
      <OperatorExternalActionTriage triage={f} />,
    );
    expect(html).toContain("Recorded admission refusal");
    expect(html).toContain(id);
    expect(html).toContain("earlier allowed receipt does not authorize");
    f.hasOlderCurrentAttemptAdmissions = true;
    f.currentAttemptAdmissions = Array.from({ length: 25 }, () => ({
      ...f.currentAttemptAdmissions[0]!,
      id: crypto.randomUUID(),
    }));
    f.currentAttemptAdmissions[0]!.admitted = true;
    expect(
      renderToStaticMarkup(<OperatorExternalActionTriage triage={f} />),
    ).toContain("older receipts omitted");
  });
  it("authenticates before reading and rejects invalid scope", async () => {
    list.mockClear();
    diagnose.mockClear();
    auth.mockRejectedValueOnce(new Error("login_required"));
    await expect(page()).rejects.toThrow("login_required");
    await expect(page({}, "bad")).rejects.toThrow("not_found");
    expect(list).not.toHaveBeenCalled();
    expect(diagnose).not.toHaveBeenCalled();
  });
  it("renders refusal provenance and separate current reconciling state with no replay controls", async () => {
    const h = externalActionAdmissionHistoryFixture();
    list.mockResolvedValueOnce(h);
    diagnose.mockResolvedValueOnce(
      externalActionTriageFixture(
        applicationId,
        h.items[0]!.admission.actionId,
      ),
    );
    const html = renderToStaticMarkup(
      await page({
        decision: "refused",
        actionId: h.items[0]!.admission.actionId,
        limit: "1",
      }),
    );
    expect(auth).toHaveBeenCalledWith(
      `/applications/${applicationId}/autonomy/external-admissions`,
    );
    expect(list).toHaveBeenLastCalledWith(applicationId, {
      decision: "refused",
      actionId: h.items[0]!.admission.actionId,
      limit: 1,
    });
    for (const text of [
      "Refused at admission",
      "reconciling",
      "Historical decisions are not dispatch permissions",
      "Publishing enabled: failed",
      "Canonical evidence snapshot",
      "Presence alone does not establish provider success",
      "must not be blindly replayed",
    ])
      expect(html).toContain(text);
    expect(html).not.toMatch(/Dispatch now|Retry saved request|type="button"/);
  });
  it("preserves filters on pagination, resets cursor on filtering and labels empty history honestly", () => {
    const h = externalActionAdmissionHistoryFixture();
    h.nextCursor = h.items[0]!.admission.id;
    const html = renderToStaticMarkup(
      <OperatorExternalActionAdmissions
        applicationId={applicationId}
        history={h}
        query={{
          limit: 1,
          decision: "refused",
          actionId: h.items[0]!.admission.actionId,
          cursor: applicationId,
        }}
        queryError={null}
      />,
    );
    for (const text of [
      "Older admission decisions",
      `cursor=${h.nextCursor}`,
      "limit=1",
      "decision=refused",
      `actionId=${h.items[0]!.admission.actionId}`,
      "Back to latest admissions",
    ])
      expect(html).toContain(text);
    expect(html).not.toContain('name="cursor"');
    const none = renderToStaticMarkup(
      <OperatorExternalActionAdmissions
        applicationId={applicationId}
        history={{ ...h, items: [], nextCursor: null }}
        query={{ limit: 25 }}
        queryError={null}
      />,
    );
    expect(none).toContain("does not prove no provider activity");
    expect(none).toContain("preflight refusals");
    expect(none).not.toContain("Older admission decisions");
  });
  it("retains historical allow without presenting it as fresh permission or provider success", () => {
    const h = externalActionAdmissionHistoryFixture();
    const a = h.items[0]!.admission;
    a.admitted = true;
    a.guards.publishingEnabled = true;
    a.evaluation.disposition = "require_approval";
    a.evaluation.reasons = ["irreversible_action"];
    const html = renderToStaticMarkup(
      <OperatorExternalActionAdmissions
        applicationId={applicationId}
        history={h}
        query={{ limit: 25 }}
        queryError={null}
      />,
    );
    expect(html).toContain("Allowed at admission");
    expect(html).toContain("not proof the provider ran or the post succeeded");
    expect(html).not.toContain('type="button"');
  });
  it("rejects invalid query without read, normalizes empty filters, and propagates unexpected/port failures", async () => {
    list.mockClear();
    expect(renderToStaticMarkup(await page({ cursor: "bad" }))).toContain(
      'role="alert"',
    );
    expect(list).not.toHaveBeenCalled();
    list.mockResolvedValueOnce(externalActionAdmissionHistoryFixture());
    await page({ decision: "", actionId: "" });
    expect(list).toHaveBeenLastCalledWith(applicationId, {
      decision: undefined,
      actionId: undefined,
      limit: 25,
    });
    list.mockRejectedValueOnce(new Error("offline"));
    await expect(page()).rejects.toThrow("offline");
    list.mockResolvedValueOnce(
      externalActionAdmissionHistoryFixture(
        "99999999-9999-4999-8999-999999999999",
      ),
    );
    await expect(page()).rejects.toThrow("scope or filter mismatch");
    list.mockRejectedValueOnce(
      new ExternalActionAdmissionNotFoundError("foreign cursor"),
    );
    await expect(page({ cursor: applicationId })).rejects.toThrow("not_found");
  });
});
