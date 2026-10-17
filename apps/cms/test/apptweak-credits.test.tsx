/// <reference lib="dom" />
// @vitest-environment jsdom
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AppTweakCreditSummarySchema } from "@lantern/contracts";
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
    vi.mocked(submitLanternCommand).mockResolvedValueOnce(
      new Response("{}", { status: 200 }),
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
    expect(div.querySelector("button")?.disabled).toBe(true);
    flushSync(() => root.unmount());
  });
});
