// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountActivity } from "../src/components/AccountActivity.js";

const appId = "11111111-1111-4111-8111-111111111111";
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const runId = "22222222-2222-4222-8222-222222222222";
const app = {
  id: appId,
  name: "Quiet Forest",
  slug: "quiet-forest",
  status: "active" as const,
  productSummary: "A private application",
  createdAt: "2026-10-22T00:00:00.000Z",
  updatedAt: "2026-10-22T00:00:00.000Z",
};
const secondApp = {
  ...app,
  id: "33333333-3333-4333-8333-333333333333",
  name: "North Creek",
};
const usage = {
  schemaVersion: "1.0.0",
  workspace: usageTotals("no_data"),
  applications: [
    {
      applicationId: appId,
      name: app.name,
      ...usageTotals("unknown"),
      costs: { ...usageTotals("unknown").costs, settledMicros: "9000000" },
    },
  ],
  hasMore: false,
};

function usageTotals(tokenCoverage: "unknown" | "no_data") {
  return {
    eveRunCount: "0",
    observedRunCount: "0",
    unknownRunCount: "0",
    tokenCoverage,
    tokens: {
      inputTokens: null,
      outputTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
    },
    costs: {
      settledMicros: "0",
      heldEstimateMicros: "0",
      settledReservationCount: "0",
      heldReservationCount: "0",
      releasedReservationCount: "0",
      settledByProvenance: {
        eveReportedMicros: "0",
        configuredRateEstimateMicros: "0",
        precallEstimateMicros: "0",
        unknownMicros: "0",
        unknownReservationCount: "0",
      },
    },
  };
}

function activity(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: "1.0.0",
    applicationId: appId,
    readiness: { allowed: true, reason: "ready" },
    spending: {
      period: "2026-10",
      controlRevision: null,
      monthlyLimitMicros: null,
      committedMicros: "0",
      remainingMicros: null,
    },
    runs: [],
    hasMore: false,
    ...overrides,
  };
}

function response(value: unknown, status = 200) {
  return Response.json(value, { status });
}

let root: Root;
let container: HTMLDivElement;
let fetchMock: ReturnType<
  typeof vi.fn<
    (input: string | URL | Request, init?: RequestInit) => Promise<Response>
  >
>;
let postBodies: unknown[];
let nextPost: (() => Promise<Response>) | null;
let cancelled = 0;
let expired = 0;

function form() {
  const result = container.querySelector("form");
  if (!result) throw new Error("Missing research form");
  return result;
}

function objectiveField() {
  const result = container.querySelector("textarea");
  if (!result) throw new Error("Missing objective field");
  return result;
}

function setValue(element: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(element),
    "value",
  )?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

async function interact(action: () => void) {
  await act(async () => {
    action();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
}

function render() {
  root.render(
    <AccountActivity
      application={app}
      workspaceCompanyId={companyId}
      onSessionExpired={() => {
        expired++;
      }}
    />,
  );
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  postBodies = [];
  nextPost = null;
  cancelled = 0;
  expired = 0;
  fetchMock = vi.fn(
    async (input: string | URL | Request, init?: RequestInit) => {
      const path = String(input);
      if (path.endsWith("/activity")) return response(activity());
      if (path.startsWith("/api/account/usage")) return response(usage);
      if (path.endsWith("/cancel")) {
        cancelled++;
        return response({ cancellationRecorded: true }, 503);
      }
      if (path.endsWith("/research")) {
        postBodies.push(JSON.parse(String(init?.body)));
        if (nextPost) return nextPost();
        return response(
          {
            run: {
              id: runId,
              applicationId: appId,
              status: "queued",
              objective: "bounded objective",
              summary: null,
              summaryTruncated: false,
              createdAt: "2026-10-22T00:00:00.000Z",
              startedAt: null,
              completedAt: null,
            },
            replayed: false,
          },
          201,
        );
      }
      return response({}, 404);
    },
  );
  vi.stubGlobal("fetch", fetchMock);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => render());
  await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 5)));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("AccountActivity", () => {
  it("labels unknown values, keeps lifetime usage separate, and renders summaries as text", async () => {
    fetchMock.mockImplementation(async (input: string | URL | Request) => {
      const path = String(input);
      if (path.endsWith("/activity"))
        return response(
          activity({
            runs: [
              {
                id: runId,
                applicationId: appId,
                status: "completed",
                objective: "Look into this",
                summary: "<img src=x onerror=alert(1)>",
                summaryTruncated: false,
                createdAt: "2026-10-22T00:00:00.000Z",
                startedAt: "2026-10-22T00:00:01.000Z",
                completedAt: "2026-10-22T00:01:00.000Z",
              },
            ],
          }),
        );
      if (path.startsWith("/api/account/usage")) return response(usage);
      return response({}, 404);
    });
    await interact(() => {
      const button = [...container.querySelectorAll("button")].find(
        (item) => item.textContent === "Refresh activity",
      );
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(container.textContent).toContain("Usage · lifetime");
    expect(container.textContent).toContain("current UTC month");
    expect(container.textContent).toContain("Input tokensUnknown");
    expect(container.textContent).toContain("Monthly limitUnknown");
    expect(container.textContent).toContain("Settled costs$9");
    expect(container.textContent).toContain("Token coverage: unknown");
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("retains one frozen request through ambiguous failure and blocks rapid duplicate submits", async () => {
    let rejectRequest!: (error: Error) => void;
    nextPost = () =>
      new Promise<Response>((_resolve, reject) => {
        rejectRequest = reject;
      });
    const objective = objectiveField();
    await interact(() => setValue(objective, "  Find quiet trail ideas  "));
    await act(async () => {
      form().dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
      form().dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    expect(postBodies).toHaveLength(1);
    expect(postBodies[0]).toMatchObject({
      objective: "Find quiet trail ideas",
    });
    expect(objectiveField().disabled).toBe(true);
    await interact(() => rejectRequest(new Error("network detail")));
    expect(container.textContent).toContain("Retry the same request");
    const first = postBodies[0];
    const previousFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(
      (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).endsWith("/activity")) {
          return Promise.resolve(
            response(
              activity({
                readiness: { allowed: false, reason: "research_in_progress" },
              }),
            ),
          );
        }
        return previousFetch(input, init);
      },
    );
    await interact(() => {
      [...container.querySelectorAll("button")]
        .find((button) => button.textContent === "Refresh activity")
        ?.click();
    });
    expect(container.textContent).toContain("already active in this workspace");
    expect(form().querySelector<HTMLButtonElement>("button")?.disabled).toBe(
      false,
    );
    nextPost = null;
    await interact(() =>
      form().dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      ),
    );
    expect(postBodies).toHaveLength(2);
    expect(postBodies[1]).toEqual(first);
  });

  it("creates a new identity after a definite refusal and reports durable cancel with unavailable cleanup", async () => {
    await interact(() => setValue(objectiveField(), "First objective"));
    nextPost = async () => response({ error: "busy" }, 409);
    await interact(() =>
      form().dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      ),
    );
    expect(postBodies).toHaveLength(1);
    await interact(() => setValue(objectiveField(), "Second objective"));
    nextPost = null;
    await interact(() =>
      form().dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      ),
    );
    expect(postBodies).toHaveLength(2);
    expect(postBodies[0]).not.toEqual(postBodies[1]);
    expect(postBodies[1]).toMatchObject({ objective: "Second objective" });

    fetchMock.mockImplementation(async (input: string | URL | Request) => {
      if (String(input).endsWith("/activity"))
        return response(
          activity({
            runs: [
              {
                id: runId,
                applicationId: appId,
                status: "running",
                objective: "second",
                summary: null,
                summaryTruncated: false,
                createdAt: "2026-10-22T00:00:00.000Z",
                startedAt: null,
                completedAt: null,
              },
            ],
          }),
        );
      if (String(input).startsWith("/api/account/usage"))
        return response(usage);
      if (String(input).endsWith("/cancel")) {
        cancelled++;
        return response({ cancellationRecorded: true }, 503);
      }
      return response({}, 404);
    });
    await interact(() => {
      const button = [...container.querySelectorAll("button")].find(
        (item) => item.textContent === "Refresh activity",
      );
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await interact(() => {
      const button = [...container.querySelectorAll("button")].find(
        (item) => item.textContent === "Cancel",
      );
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(cancelled).toBe(1);
    expect(container.textContent).toContain(
      "Cancellation was recorded, but queue cleanup is unavailable.",
    );
  });

  it("clears private activity on session expiry", async () => {
    fetchMock.mockImplementation(async (input: string | URL | Request) =>
      String(input).endsWith("/activity")
        ? response(activity(), 401)
        : response(usage),
    );
    await interact(() => {
      const button = [...container.querySelectorAll("button")].find(
        (item) => item.textContent === "Refresh activity",
      );
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(expired).toBeGreaterThan(0);
    expect(container.textContent).not.toContain("$9");
  });

  it("ignores a late activity response after switching application scope", async () => {
    let releaseOld!: (result: Response) => void;
    fetchMock.mockImplementation(async (input: string | URL | Request) => {
      const path = String(input);
      if (path === `/api/account/applications/${appId}/activity`)
        return new Promise<Response>((resolve) => {
          releaseOld = resolve;
        });
      if (path === `/api/account/applications/${secondApp.id}/activity`)
        return response(
          activity({
            applicationId: secondApp.id,
            runs: [
              {
                id: runId,
                applicationId: secondApp.id,
                status: "completed",
                objective: "Current application result",
                summary: null,
                summaryTruncated: false,
                createdAt: "2026-10-22T00:00:00.000Z",
                startedAt: null,
                completedAt: null,
              },
            ],
          }),
        );
      if (path.startsWith("/api/account/usage"))
        return response({
          ...usage,
          applications: [
            {
              ...usage.applications[0],
              applicationId: secondApp.id,
              name: secondApp.name,
            },
          ],
        });
      return response({}, 404);
    });
    await interact(() => {
      const button = [...container.querySelectorAll("button")].find(
        (item) => item.textContent === "Refresh activity",
      );
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await act(async () => {
      root.render(
        <AccountActivity
          application={secondApp}
          workspaceCompanyId={companyId}
          onSessionExpired={() => {
            expired++;
          }}
        />,
      );
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
    });
    expect(container.textContent).toContain("Current application result");
    await interact(() =>
      releaseOld(
        response(
          activity({
            runs: [
              {
                id: "44444444-4444-4444-8444-444444444444",
                applicationId: appId,
                status: "completed",
                objective: "Previous private result",
                summary: null,
                summaryTruncated: false,
                createdAt: "2026-10-22T00:00:00.000Z",
                startedAt: null,
                completedAt: null,
              },
            ],
          }),
        ),
      ),
    );
    expect(container.textContent).not.toContain("Previous private result");
  });
});
