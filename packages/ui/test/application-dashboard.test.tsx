import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { fireEvent } from "@testing-library/react";
import App from "../src/App.js";
import { OperatorDashboard } from "../src/components/OperatorDashboard.js";

const createJsonResponse = (body: object) =>
  new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
  });

describe("Operator dashboard", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows an API diagnostic when applications cannot be loaded", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "database_unavailable" }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      }),
    );

    render(
      <OperatorDashboard
        operator={{ id: "op-1", email: "ops@lantern.test", name: "Ops" }}
        onSignedOut={vi.fn()}
      />,
    );

    expect((await screen.findByRole("alert")).textContent).toBe(
      "database_unavailable",
    );
  });

  it("renders a stable empty state when no applications exist", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      createJsonResponse({ applications: [] }),
    );

    render(
      <OperatorDashboard
        operator={{ id: "op-1", email: "ops@lantern.test", name: "Ops" }}
        onSignedOut={vi.fn()}
      />,
    );

    expect(await screen.findByText("No applications available.")).toBeTruthy();
  });

  it("isolates data and control updates by selected application", async () => {
    const alphaId = "11111111-1111-4111-8111-111111111111";
    const betaId = "22222222-2222-4222-8222-222222222222";
    const sessionPayload = {
      user: { id: "op-1", email: "ops@lantern.test", name: "Ops" },
    };
    const applicationPayload = {
      applications: [
        {
          id: alphaId,
          slug: "alpha",
          name: "Greenhouse Alpha",
          status: "active",
          defaultMonthlyBudgetMicros: "1000000",
          timezone: "UTC",
          createdAt: "2026-08-31T00:00:00.000Z",
          updatedAt: "2026-08-31T00:00:00.000Z",
          controls: {
            externalActionsEnabled: true,
            modelActionsEnabled: true,
            publishingEnabled: true,
          },
          configuration: {
            publicHost: null,
            locale: "en",
            productSummary: "Alpha summary",
            analytics: { ga4PropertyId: null, searchConsoleSiteUrl: null },
            contentPolicy: { allowedTopics: [], forbiddenTopics: [] },
          },
        },
        {
          id: betaId,
          slug: "beta",
          name: "Greenhouse Beta",
          status: "active",
          defaultMonthlyBudgetMicros: "2000000",
          timezone: "UTC",
          createdAt: "2026-08-31T00:00:00.000Z",
          updatedAt: "2026-08-31T00:00:00.000Z",
          controls: {
            externalActionsEnabled: true,
            modelActionsEnabled: false,
            publishingEnabled: false,
          },
          configuration: {
            publicHost: null,
            locale: "en",
            productSummary: "Beta summary",
            analytics: { ga4PropertyId: null, searchConsoleSiteUrl: null },
            contentPolicy: { allowedTopics: [], forbiddenTopics: [] },
          },
        },
      ],
    };
    const approvalsPayload = {
      [alphaId]: {
        approvals: [
          {
            id: "a1111111-1111-4111-8111-111111111111",
            applicationId: alphaId,
            assetId: "b1111111-1111-4111-8111-111111111111",
            status: "pending",
            requestedAt: "2026-08-31T00:00:00.000Z",
            resolvedAt: null,
            resolvedBy: null,
            reason: null,
            assetTitle: "Alpha Learn Post",
            assetChannel: "learn",
            assetFormat: "article",
            assetRisk: "low",
          },
        ],
      },
      [betaId]: {
        approvals: [
          {
            id: "a2222222-2222-4222-8222-222222222222",
            applicationId: betaId,
            assetId: "b2222222-2222-4222-8222-222222222222",
            status: "pending",
            requestedAt: "2026-08-31T00:00:00.000Z",
            resolvedAt: null,
            resolvedBy: null,
            reason: null,
          },
        ],
      },
    };

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = input.toString();

          if (url.endsWith("/api/session"))
            return createJsonResponse(sessionPayload);
          if (url.endsWith("/api/applications") && init?.method === "POST")
            return createJsonResponse({
              id: "33333333-3333-4333-8333-333333333333",
              slug: "third-app",
              name: "Third App",
              status: "draft",
              defaultMonthlyBudgetMicros: "100000000",
              timezone: "UTC",
              createdAt: "2026-08-31T00:00:00.000Z",
              updatedAt: "2026-08-31T00:00:00.000Z",
              controls: {
                externalActionsEnabled: false,
                modelActionsEnabled: false,
                publishingEnabled: false,
              },
              configuration: {
                publicHost: null,
                locale: "en",
                productSummary: "Third app summary",
                analytics: { ga4PropertyId: null, searchConsoleSiteUrl: null },
                contentPolicy: { allowedTopics: [], forbiddenTopics: [] },
              },
            });
          if (url.endsWith("/api/applications"))
            return createJsonResponse(applicationPayload);
          if (url.endsWith(`/api/applications/${alphaId}/approvals`))
            return createJsonResponse(approvalsPayload[alphaId]);
          if (url.endsWith(`/api/applications/${betaId}/approvals`))
            return createJsonResponse(approvalsPayload[betaId]);
          if (
            url.includes(`/api/applications/${alphaId}/approvals/`) &&
            url.endsWith("/resolve")
          )
            return createJsonResponse({ status: "approved" });
          if (url.endsWith(`/api/applications/${betaId}/controls`))
            return createJsonResponse({
              controls: {
                externalActionsEnabled: false,
                modelActionsEnabled: false,
                publishingEnabled: false,
              },
            });
          if (url.endsWith(`/api/applications/${betaId}/budget-limit`))
            return createJsonResponse({
              monthlyLimitMicros: "250000000",
            });

          return new Response("unexpected route", { status: 404 });
        },
      );

    render(<App />);

    expect(
      (await screen.findByRole("heading", { name: /Operator Controls/i }))
        .textContent,
    ).toBeTruthy();
    expect(
      (
        await screen.findByRole("heading", {
          level: 2,
          name: "Greenhouse Alpha",
        })
      ).textContent,
    ).toBe("Greenhouse Alpha");
    expect(
      (await screen.findByText("b1111111-1111-4111-8111-111111111111"))
        .textContent,
    ).toBe("b1111111-1111-4111-8111-111111111111");
    expect(screen.getByText("Alpha Learn Post")).toBeTruthy();
    expect((await screen.findByText("learn · article · low")).textContent).toBe(
      "learn · article · low",
    );

    await fireEvent.click(
      screen.getByRole("button", {
        name: /approve approval b1111111-1111-4111-8111-111111111111/i,
      }),
    );
    await waitFor(() =>
      expect(
        fetchSpy.mock.calls.some(
          ([callUrl, callInit]) =>
            callUrl.toString().endsWith("/resolve") &&
            callInit?.method === "POST",
        ),
      ).toBe(true),
    );

    await fireEvent.click(
      screen.getByRole("button", {
        name: /select application greenhouse beta/i,
      }),
    );
    await waitFor(() =>
      expect(
        screen.getByText("b2222222-2222-4222-8222-222222222222").textContent,
      ).toBe("b2222222-2222-4222-8222-222222222222"),
    );
    expect(
      screen.queryByText("b1111111-1111-4111-8111-111111111111"),
    ).toBeNull();

    await fireEvent.click(
      screen.getByRole("checkbox", { name: /external actions enabled/i }),
    );
    expect(
      fetchSpy.mock.calls.some(
        ([callUrl, callInit]) =>
          callUrl.toString().includes(`/api/applications/${betaId}/controls`) &&
          callInit &&
          (callInit as RequestInit).method === "PATCH",
      ),
    ).toBeTruthy();

    expect(
      fetchSpy.mock.calls.some(([callUrl]) => {
        const url = callUrl.toString();
        return (
          url.includes(`/api/applications/${alphaId}`) &&
          (url.endsWith("/controls") || url.endsWith("/budget-limit"))
        );
      }),
    ).toBe(false);

    await fireEvent.change(screen.getByLabelText(/monthly spending ceiling/i), {
      target: { value: "250" },
    });
    await fireEvent.click(
      screen.getByRole("button", { name: /save ceiling/i }),
    );
    await waitFor(() =>
      expect(
        fetchSpy.mock.calls.some(
          ([callUrl, callInit]) =>
            callUrl
              .toString()
              .includes(`/api/applications/${betaId}/budget-limit`) &&
            callInit &&
            (callInit as RequestInit).body ===
              JSON.stringify({ monthlyLimitMicros: "250000000" }),
        ),
      ).toBeTruthy(),
    );

    await fireEvent.click(
      screen.getByRole("button", { name: /add application/i }),
    );
    await fireEvent.change(screen.getByLabelText(/^name$/i), {
      target: { value: "Third App" },
    });
    await fireEvent.change(screen.getByLabelText(/^slug$/i), {
      target: { value: "third-app" },
    });
    await fireEvent.change(screen.getByLabelText(/product summary/i), {
      target: { value: "Third app summary" },
    });
    await fireEvent.click(
      screen.getByRole("button", { name: /create draft/i }),
    );
    expect(
      await screen.findByRole("heading", { level: 2, name: "Third App" }),
    ).toBeTruthy();
    expect(
      fetchSpy.mock.calls.some(
        ([callUrl, callInit]) =>
          callUrl.toString().endsWith("/api/applications") &&
          callInit?.method === "POST",
      ),
    ).toBe(true);
  });
});
