/// <reference lib="dom" />
// @vitest-environment jsdom
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AppTweakCreditSummarySchema,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { AppTweakCredits } from "../src/components/AppTweakCredits.js";
import { submitLanternCommand } from "../src/lantern-command-endpoint.js";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("../src/lantern-command-endpoint.js", () => ({
  submitLanternCommand: vi.fn(),
}));
const summary = AppTweakCreditSummarySchema.parse({
  applicationId: "11111111-1111-4111-8111-111111111111",
  periodStart: "2026-10-01T00:00:00.000Z",
  periodEnd: "2026-11-01T00:00:00.000Z",
  limitCredits: "100",
  usedCredits: "0",
  heldCredits: "60",
  availableCredits: null,
  blocked: true,
  unresolvedCallCount: 1,
  unresolvedCalls: [
    {
      runId: "22222222-2222-4222-8222-222222222222",
      connectionId: "33333333-3333-4333-8333-333333333333",
      reservedCredits: "60",
      reportedCredits: null,
      startedAt: "2026-10-17T12:00:00.000Z",
      deadlineAt: "2026-10-17T12:01:00.000Z",
      reason: "unknown_usage",
      expectedSha256: "a".repeat(64),
      reconciliationAllowed: true,
    },
  ],
});
afterEach(() => {
  document.body.replaceChildren();
  vi.clearAllMocks();
});
function acknowledgement(command: PayloadOperatorCommand) {
  if (command.type !== "apptweak.credits.reconcile")
    throw new Error("Wrong command");
  return Response.json({
    result: {
      requestId: command.input.requestId,
      runId: command.input.runId,
      actualCredits: command.input.actualCredits,
      replayed: true,
    },
  });
}
function mountForm() {
  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  flushSync(() => root.render(<AppTweakCredits summary={summary} />));
  const form = div.querySelector("form");
  if (!form) throw new Error("Missing form");
  for (const [name, value] of [
    ["actualCredits", "25"],
    ["sourceReference", "statement:42"],
    ["reason", "Verified charge"],
  ]) {
    const input = form.querySelector<HTMLInputElement>(`input[name="${name}"]`);
    if (input) input.value = value ?? "";
  }
  return {
    div,
    root,
    form,
    submit: () =>
      flushSync(() =>
        form.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        ),
      ),
  };
}
describe("AppTweak credit controls", () => {
  it("distinguishes unknown usage from zero and unavailable accounting from an empty balance", () => {
    const html = renderToStaticMarkup(<AppTweakCredits summary={summary} />);
    expect(html).toContain("unknown — collection blocked");
    expect(html).toContain("reported unknown");
    expect(html).toContain("Used: 0");
    expect(html).toContain("held: 60");
    expect(renderToStaticMarkup(<AppTweakCredits summary={null} />)).toContain(
      "accounting unavailable",
    );
    const active = {
      ...summary,
      unresolvedCalls: summary.unresolvedCalls.map((c) => ({
        ...c,
        reconciliationAllowed: false,
      })),
    };
    expect(
      renderToStaticMarkup(<AppTweakCredits summary={active} />),
    ).not.toContain("<form");
  });
  it("retains exact attestation intent across ambiguous retries and prevents duplicate in-flight submission", async () => {
    const div = document.createElement("div");
    document.body.append(div);
    const root = createRoot(div);
    flushSync(() => root.render(<AppTweakCredits summary={summary} />));
    const form = div.querySelector("form");
    if (!form) throw new Error("Missing form");
    for (const [name, value] of [
      ["actualCredits", "25"],
      ["sourceReference", "statement:42"],
      ["reason", "Verified charge"],
    ]) {
      const input = form.querySelector<HTMLInputElement>(
        `input[name="${name}"]`,
      );
      if (input) input.value = value ?? "";
    }
    let reject: ((error: Error) => void) | undefined;
    vi.mocked(submitLanternCommand).mockImplementationOnce(
      () =>
        new Promise((_resolve, rejectPromise) => {
          reject = rejectPromise;
        }),
    );
    flushSync(() => {
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    expect(submitLanternCommand).toHaveBeenCalledTimes(1);
    const first = vi.mocked(submitLanternCommand).mock.calls[0]?.[0];
    expect(first).toMatchObject({
      type: "apptweak.credits.reconcile",
      applicationId: summary.applicationId,
      input: { actualCredits: "25", expectedSha256: "a".repeat(64) },
    });
    reject?.(new Error("connection lost"));
    await vi.waitFor(() =>
      expect(div.textContent).toContain("connection lost"),
    );
    flushSync(() =>
      root.render(
        <AppTweakCredits
          summary={{
            ...summary,
            unresolvedCalls: summary.unresolvedCalls.map((c) => ({
              ...c,
              expectedSha256: "b".repeat(64),
            })),
          }}
        />,
      ),
    );
    expect(div.querySelector("form")).toBe(form);
    vi.mocked(submitLanternCommand).mockImplementationOnce(async (command) =>
      acknowledgement(command),
    );
    flushSync(() =>
      form.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      ),
    );
    await vi.waitFor(() =>
      expect(div.textContent).toContain("attestation recorded"),
    );
    expect(vi.mocked(submitLanternCommand).mock.calls[1]?.[0]).toEqual(first);
    expect(div.querySelector("button")?.textContent).toBe(
      "Review new accounting",
    );
    flushSync(() => root.unmount());
  });
  it("unlocks definitive refusals and uses a new identity for a corrected amount", async () => {
    const h = mountForm();
    vi.mocked(submitLanternCommand).mockResolvedValueOnce(
      Response.json(
        { error: "apptweak.credit_known_charge_cannot_decrease" },
        { status: 409 },
      ),
    );
    h.submit();
    await vi.waitFor(() =>
      expect(h.div.textContent).toContain("Known credits cannot be reduced"),
    );
    expect(h.div.querySelector("fieldset")?.disabled).toBe(false);
    const first = vi.mocked(submitLanternCommand).mock.calls[0]?.[0];
    const actual = h.form.querySelector<HTMLInputElement>(
      'input[name="actualCredits"]',
    );
    if (!actual) throw new Error("Missing amount");
    actual.value = "30";
    vi.mocked(submitLanternCommand).mockImplementationOnce(async (command) =>
      acknowledgement(command),
    );
    h.submit();
    await vi.waitFor(() =>
      expect(h.div.textContent).toContain("attestation recorded"),
    );
    const second = vi.mocked(submitLanternCommand).mock.calls[1]?.[0];
    expect(second).toMatchObject({ input: { actualCredits: "30" } });
    if (
      first?.type !== "apptweak.credits.reconcile" ||
      second?.type !== "apptweak.credits.reconcile"
    )
      throw new Error("Missing commands");
    expect(second.input.requestId).not.toBe(first.input.requestId);
    flushSync(() => h.root.unmount());
  });
  it("requires explicit fresh review when evidence changes after a confirmed attestation", async () => {
    const h = mountForm();
    vi.mocked(submitLanternCommand).mockImplementationOnce(async (command) =>
      acknowledgement(command),
    );
    h.submit();
    await vi.waitFor(() =>
      expect(h.div.querySelector("button")?.textContent).toBe(
        "Accounting recorded",
      ),
    );
    expect(h.div.querySelector("button")?.disabled).toBe(true);
    flushSync(() =>
      h.root.render(
        <AppTweakCredits
          summary={{
            ...summary,
            unresolvedCalls: summary.unresolvedCalls.map((c) => ({
              ...c,
              expectedSha256: "c".repeat(64),
              reportedCredits: "80",
              reason: "reconciliation_conflict",
            })),
          }}
        />,
      ),
    );
    expect(h.div.querySelector("form")).toBeNull();
    expect(h.div.querySelector("button")?.textContent).toBe(
      "Review new accounting",
    );
    flushSync(() => h.div.querySelector("button")?.click());
    expect(h.div.querySelector("fieldset")?.disabled).toBe(false);
    expect(
      h.div.querySelector<HTMLInputElement>('input[name="actualCredits"]')
        ?.value,
    ).toBe("80");
    expect(
      h.div.querySelector<HTMLInputElement>('input[name="sourceReference"]')
        ?.value,
    ).toBe("");
    expect(
      h.div.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked,
    ).toBe(false);
    expect(submitLanternCommand).toHaveBeenCalledTimes(1);
    flushSync(() => h.root.unmount());
  });
  it.each([
    "wrong_request",
    "malformed",
    "provider_failure",
    "unparsed_refusal",
  ])(
    "retains the intent when acknowledgement is unverified (%s)",
    async (kind) => {
      const h = mountForm();
      vi.mocked(submitLanternCommand).mockImplementationOnce(
        async (command) => {
          if (kind === "malformed") return Response.json({});
          if (kind === "unparsed_refusal")
            return Response.json({}, { status: 409 });
          if (kind === "provider_failure")
            return Response.json({ error: "unavailable" }, { status: 503 });
          const response = acknowledgement(command);
          const body = await response.json();
          body.result.requestId = "wrong-request";
          return Response.json(body);
        },
      );
      h.submit();
      await vi.waitFor(() =>
        expect(h.div.querySelector("button")?.textContent).toBe(
          "Retry same attestation",
        ),
      );
      expect(h.div.textContent).not.toContain("attestation recorded");
      expect(h.div.querySelector("fieldset")?.disabled).toBe(true);
      const first = vi.mocked(submitLanternCommand).mock.calls[0]?.[0];
      vi.mocked(submitLanternCommand).mockImplementationOnce(async (command) =>
        acknowledgement(command),
      );
      h.submit();
      await vi.waitFor(() =>
        expect(h.div.textContent).toContain("attestation recorded"),
      );
      expect(vi.mocked(submitLanternCommand).mock.calls[1]?.[0]).toEqual(first);
      flushSync(() => h.root.unmount());
    },
  );
});
