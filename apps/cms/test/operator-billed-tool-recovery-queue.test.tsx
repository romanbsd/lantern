import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BilledToolRecoveryQueueNotFoundError } from "@lantern/db";
import { billedToolRecoveryQueueFixture } from "../../../test-support/billed-tool-recovery-queue-fixture.js";
import { OperatorBilledToolRecoveryQueue } from "../src/components/OperatorBilledToolRecoveryQueue.js";
import RecoveryQueuePage from "../src/app/(operator)/applications/[applicationId]/autonomy/recovery/page.js";

const { auth, list, notFound } = vi.hoisted(() => ({
  auth: vi.fn(async () => ({ id: "operator" })),
  list: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("not_found");
  }),
}));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser: auth }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternBilledToolRecoveryQueueStore: () => ({ list }),
}));
vi.mock("next/navigation", () => ({ notFound }));
const applicationId = "11111111-1111-4111-8111-111111111111";
function page(
  scope = applicationId,
  query: Record<string, string | string[] | undefined> = {},
) {
  return RecoveryQueuePage({
    params: Promise.resolve({ applicationId: scope }),
    searchParams: Promise.resolve(query),
  });
}
describe("held-call queue workspace", () => {
  it("authenticates before any read and refuses invalid scope or filters", async () => {
    list.mockClear();
    auth.mockRejectedValueOnce(new Error("login_required"));
    await expect(page()).rejects.toThrow("login_required");
    await expect(page("bad")).rejects.toThrow("not_found");
    const invalid = await page(applicationId, { state: "succeeded" });
    expect(renderToStaticMarkup(invalid)).toContain(
      "Use a supported call state",
    );
    expect(list).not.toHaveBeenCalled();
  });
  it("renders canonical held funds and links to prefilled fresh preview, never a release", async () => {
    const queue = billedToolRecoveryQueueFixture();
    list.mockResolvedValueOnce(queue);
    const html = renderToStaticMarkup(
      await page(applicationId, { state: "", limit: "2" }),
    );
    expect(auth).toHaveBeenCalledWith(
      `/applications/${applicationId}/autonomy/recovery`,
    );
    expect(list).toHaveBeenLastCalledWith(applicationId, { limit: 2 });
    expect(html).toContain("No recorded admission");
    expect(html).toContain("unknown / not settled");
    expect(html).toContain(`billedToolCallId=${queue.items[0]!.call.id}`);
    expect(html).toContain("Review unused reservation");
    expect(html).not.toMatch(
      /Confirm unused reservation release|dispatch now|type="button"/,
    );
  });
  it("keeps ambiguous calls read-only, preserves filters on pagination and never turns null actual cost into zero", () => {
    const queue = billedToolRecoveryQueueFixture();
    const item = queue.items[0]!;
    const blocked = {
      ...queue,
      nextCursor: item.call.id,
      items: [
        {
          ...item,
          call: { ...item.call, state: "ambiguous" as const },
          recovery: {
            ...item.recovery,
            callState: "ambiguous" as const,
            eligible: false,
            snapshotSha256: null,
            reasons: ["call_not_authorized" as const],
          },
        },
      ],
    };
    const html = renderToStaticMarkup(
      <OperatorBilledToolRecoveryQueue
        applicationId={applicationId}
        queue={blocked}
        query={{ limit: 1, state: "ambiguous", cursor: item.call.id }}
        queryError={null}
      />,
    );
    expect(html).toContain("Read-only: call_not_authorized");
    expect(html).not.toContain("Review unused reservation");
    expect(html).toContain("state=ambiguous");
    expect(html).toContain("cursor=");
    expect(html).toContain("Back to oldest held calls");
    expect(html).toContain("unknown / not settled");
    expect(html).not.toContain("Recorded actual cost: $0");
  });
  it("distinguishes an empty page from healthy accounting and propagates unavailable/mismatched reads", async () => {
    const queue = billedToolRecoveryQueueFixture();
    list.mockResolvedValueOnce({ ...queue, items: [] });
    expect(renderToStaticMarkup(await page())).toContain(
      "not proof of no provider activity",
    );
    list.mockRejectedValueOnce(
      new BilledToolRecoveryQueueNotFoundError("foreign cursor"),
    );
    await expect(page()).rejects.toThrow("not_found");
    list.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(page()).rejects.toThrow("database unavailable");
    list.mockResolvedValueOnce(
      billedToolRecoveryQueueFixture("99999999-9999-4999-8999-999999999999"),
    );
    await expect(page()).rejects.toThrow("scope mismatch");
  });
});
