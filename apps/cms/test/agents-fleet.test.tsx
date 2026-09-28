/// <reference lib="dom" />

// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type {
  EveFleetListResponse,
  EveFleetAgentSnapshot,
} from "@lantern/contracts";
import type { AdminViewServerProps } from "payload";
import { submitLanternCommand } from "../src/lantern-command-endpoint.js";
import { AgentDetailView } from "../src/components/AgentDetailView.js";
import { AgentsFleetContent } from "../src/components/AgentsFleetContent.js";
import { AgentsFleetView } from "../src/components/AgentsFleetView.js";
import { AgentFleetCard } from "../src/components/AgentFleetCard.js";
import { AgentDetailContent } from "../src/components/AgentDetailContent.js";

const { navigationRedirect } = vi.hoisted(() => ({
  navigationRedirect: vi.fn((path: string): never => {
    throw new Error(`redirect:${path}`);
  }),
}));

vi.mock("../src/lantern-command-endpoint.js", () => ({
  submitLanternCommand: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/agents/researcher",
  redirect: navigationRedirect,
}));

// Minimal agent snapshot for tests
const agentSnapshot: EveFleetAgentSnapshot = {
  key: "researcher" as EveFleetAgentSnapshot["key"],
  name: "Researcher",
  description: "AI research agent",
  enabled: true,
  workerPath: "/opt/lantern/workers/researcher.js",
  port: 20_201,
  runtimeProfile: null,
  xmppEnabled: true,
  xmppJid: "researcher@lantern.local",
  desiredRevision: 3,
  appliedRevision: 3,
  lastReconcileAt: "2026-09-05T08:00:00.000Z",
  lastReconcileStatus: "applied",
  lastReconcileError: null,
  archivedAt: null,
  createdAt: "2026-09-01T00:00:00.000Z",
  updatedAt: "2026-09-05T08:00:00.000Z",
  serviceName: "eve-researcher",
  runtime: {
    key: "researcher" as EveFleetAgentSnapshot["key"],
    serviceName: "eve-researcher",
    processState: "running",
    health: "ok",
    healthLatencyMs: 42,
    endpoint: "http://127.0.0.1:20201",
    lastExitCode: null,
    supervisorReachable: true,
    supervisorError: null,
  },
  drift: false,
};

const disabledAgent: EveFleetAgentSnapshot = {
  ...agentSnapshot,
  key: "director" as EveFleetAgentSnapshot["key"],
  name: "Director",
  enabled: false,
  port: 20_200,
  runtime: {
    ...agentSnapshot.runtime!,
    key: "director" as EveFleetAgentSnapshot["key"],
    serviceName: "eve-director",
    processState: "stopped",
    health: "unknown",
    healthLatencyMs: null,
  },
  drift: true,
};

const fleetResponse: EveFleetListResponse = {
  generatedAt: "2026-09-06T07:00:00.000Z",
  summary: {
    agents: 2,
    enabled: 1,
    running: 1,
    unhealthy: 0,
    drift: 1,
    supervisorReachable: true,
  },
  agents: [agentSnapshot, disabledAgent],
};

function mockFetch(response: EveFleetListResponse) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(response),
    }),
  );
}

async function renderFleet(fleet: EveFleetListResponse = fleetResponse) {
  mockFetch(fleet);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  flushSync(() => {
    root.render(<AgentsFleetContent />);
  });
  // Wait for initial fetch to resolve
  await waitForNextTick();
  await waitForNextTick();
  return { container, root };
}

function waitForNextTick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function waitForCommandCall() {
  for (let attempt = 0; attempt < 10; attempt++) {
    if (vi.mocked(submitLanternCommand).mock.calls.length > 0) return;
    await waitForNextTick();
  }
  throw new Error("submitLanternCommand was not called");
}

function clickButton(element: HTMLElement) {
  element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  return waitForNextTick();
}

beforeEach(() => {
  vi.mocked(submitLanternCommand).mockReset();
  navigationRedirect.mockClear();
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("AgentsFleetContent", () => {
  it("renders fleet summary counts after successful fetch", async () => {
    const { container } = await renderFleet();
    expect(container.textContent).toContain("2"); // total agents
    expect(container.textContent).toContain("Running");
    expect(container.textContent).toContain("Supervisor");
  });

  it("renders a row for each agent with key and state", async () => {
    const { container } = await renderFleet();
    expect(container.textContent).toContain("researcher");
    expect(container.textContent).toContain("Researcher");
    expect(container.textContent).toContain("running");
    expect(container.textContent).toContain("director");
    expect(container.textContent).toContain("Director");
    expect(container.textContent).toContain("stopped");
  });

  it("shows 'Drift detected' for agents with drift", async () => {
    const { container } = await renderFleet();
    expect(container.textContent).toContain("Drift detected");
    expect(container.textContent).toContain("OK");
  });

  it("submits agent.runtime.start when Start is clicked", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const { container } = await renderFleet();
    const startButton = container.querySelector<HTMLButtonElement>(
      '[data-command="agent-start-researcher"]',
    );
    expect(startButton).not.toBeNull();
    await clickButton(startButton!);
    await waitForCommandCall();
    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toEqual({
      type: "agent.runtime.start",
      key: "researcher",
    });
  });

  it("submits agent.runtime.stop when Stop is clicked", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const { container } = await renderFleet();
    const stopButton = container.querySelector<HTMLButtonElement>(
      '[data-command="agent-stop-researcher"]',
    );
    expect(stopButton).not.toBeNull();
    await clickButton(stopButton!);
    await waitForCommandCall();
    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toEqual({
      type: "agent.runtime.stop",
      key: "researcher",
    });
  });

  it("submits agent.runtime.restart when Restart is clicked", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const { container } = await renderFleet();
    const restartButton = container.querySelector<HTMLButtonElement>(
      '[data-command="agent-restart-researcher"]',
    );
    expect(restartButton).not.toBeNull();
    await clickButton(restartButton!);
    await waitForCommandCall();
    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toEqual({
      type: "agent.runtime.restart",
      key: "researcher",
    });
  });

  it("submits agent.reconcile when Reconcile fleet is clicked", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const { container } = await renderFleet();
    const reconcileButton = container.querySelector<HTMLButtonElement>(
      '[data-command="agent-reconcile"]',
    );
    expect(reconcileButton).not.toBeNull();
    await clickButton(reconcileButton!);
    await waitForCommandCall();
    expect(vi.mocked(submitLanternCommand).mock.calls[0]?.[0]).toEqual({
      type: "agent.reconcile",
    });
  });

  it("shows success message after a successful command", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const { container } = await renderFleet();
    const startButton = container.querySelector<HTMLButtonElement>(
      '[data-command="agent-start-researcher"]',
    )!;
    await clickButton(startButton);
    await waitForCommandCall();
    await waitForNextTick();

    const statuses = Array.from(
      container.querySelectorAll("p[role='status'][aria-live='polite']"),
    );
    expect(statuses.some((el) => el.textContent?.includes("submitted"))).toBe(
      true,
    );
  });

  it("shows error message on failed command response", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ error: "agent not found" }), {
        status: 404,
      }),
    );
    const { container } = await renderFleet();
    const stopButton = container.querySelector<HTMLButtonElement>(
      '[data-command="agent-stop-director"]',
    )!;
    await clickButton(stopButton);
    await waitForCommandCall();
    await waitForNextTick();

    const statuses = Array.from(
      container.querySelectorAll("p[role='status'][aria-live='polite']"),
    );
    expect(
      statuses.some((el) => el.textContent?.includes("agent not found")),
    ).toBe(true);
  });

  it("shows error message on network failure", async () => {
    vi.mocked(submitLanternCommand).mockRejectedValue(
      new Error("network timeout"),
    );
    const { container } = await renderFleet();
    const restartButton = container.querySelector<HTMLButtonElement>(
      '[data-command="agent-restart-director"]',
    )!;
    await clickButton(restartButton);
    await waitForCommandCall();
    await waitForNextTick();

    const statuses = Array.from(
      container.querySelectorAll("p[role='status'][aria-live='polite']"),
    );
    expect(
      statuses.some((el) => el.textContent?.includes("network timeout")),
    ).toBe(true);
  });

  it("renders empty state when no agents are registered", async () => {
    const emptyFleet: EveFleetListResponse = {
      ...fleetResponse,
      agents: [],
      summary: { ...fleetResponse.summary, agents: 0, enabled: 0 },
    };
    const { container } = await renderFleet(emptyFleet);
    expect(container.textContent).toContain("No agents registered.");
  });

  it("renders error state when fetch fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("connection refused")),
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    flushSync(() => {
      root.render(<AgentsFleetContent />);
    });
    await waitForNextTick();
    await waitForNextTick();

    expect(container.textContent).toContain("connection refused");
  });

  it("renders a details link for each agent", async () => {
    const { container } = await renderFleet();
    const links = Array.from(container.querySelectorAll("a")).filter((a) =>
      a.href.includes("/agents/researcher"),
    );
    expect(links.length).toBeGreaterThan(0);
  });
});

describe("legacy Payload agent views", () => {
  it("redirects the fleet view to the canonical operator route", () => {
    expect(() => AgentsFleetView({} as AdminViewServerProps)).toThrow(
      "redirect:/agents",
    );
  });

  it("preserves the agent key when redirecting a detail view", () => {
    expect(() =>
      AgentDetailView({
        params: { agentKey: "researcher" },
      } as unknown as AdminViewServerProps),
    ).toThrow("redirect:/agents/researcher");
  });
});

// ──────────────────────────────────────────────────────────────────────────────
// Endpoint unit tests (no DOM)
// ──────────────────────────────────────────────────────────────────────────────

import { describe as d2, it as i2, expect as e2 } from "vitest";
import type { PayloadHandler } from "payload";
import { createLanternAgentsEndpoints } from "../src/lantern-agents-endpoints.js";

const payloadOrigin = "https://lantern.example";
const secret = "lantern-cms-command-secret-at-least-32-ch";
const serviceId = "payload-cms";

function agentRequest(
  path: string,
  options: {
    authenticated?: boolean;
    origin?: string;
    routeParams?: Record<string, string>;
  } = {},
): Parameters<PayloadHandler>[0] {
  const request = new Request(`${payloadOrigin}/payload-api${path}`, {
    method: "GET",
    headers: {
      origin: options.origin ?? payloadOrigin,
    },
  });
  return Object.assign(request, {
    routeParams: options.routeParams ?? {},
    user:
      options.authenticated === false
        ? null
        : { id: 7, email: "operator@example.com" },
    payload: {
      logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
    },
  }) as unknown as Parameters<PayloadHandler>[0];
}

d2("createLanternAgentsEndpoints", () => {
  i2("returns 5 endpoints", () => {
    const endpoints = createLanternAgentsEndpoints({
      lanternUrl: "http://127.0.0.1:3210",
      secret,
      serviceId,
      payloadOrigin,
    });
    e2(endpoints).toHaveLength(5);
    e2(endpoints.every((e) => e.method === "get")).toBe(true);
  });

  i2("accepts a same-origin GET that omits Origin", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      Response.json({ agents: [] }),
    );
    const endpoints = createLanternAgentsEndpoints({
      lanternUrl: "http://127.0.0.1:3210",
      secret,
      serviceId,
      payloadOrigin,
      fetchImpl,
    });
    const listEndpoint = endpoints.find((e) => e.path === "/lantern/agents")!;
    const request = new Request(`${payloadOrigin}/payload-api/lantern/agents`, {
      method: "GET",
      headers: { "sec-fetch-site": "same-origin" },
    });
    const response = await (listEndpoint.handler as PayloadHandler)(
      Object.assign(request, {
        routeParams: {},
        user: { id: 7, email: "operator@example.com" },
        payload: { logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } },
      }) as unknown as Parameters<PayloadHandler>[0],
    );
    e2(response.status).toBe(200);
    e2(fetchImpl).toHaveBeenCalledOnce();
  });

  i2("rejects a cross-site GET that omits Origin", async () => {
    const endpoints = createLanternAgentsEndpoints({
      lanternUrl: "http://127.0.0.1:3210",
      secret,
      serviceId,
      payloadOrigin,
      fetchImpl: vi.fn<typeof fetch>(),
    });
    const listEndpoint = endpoints.find((e) => e.path === "/lantern/agents")!;
    const request = new Request(`${payloadOrigin}/payload-api/lantern/agents`, {
      method: "GET",
      headers: { "sec-fetch-site": "cross-site" },
    });
    const response = await (listEndpoint.handler as PayloadHandler)(
      Object.assign(request, {
        routeParams: {},
        user: { id: 7, email: "operator@example.com" },
        payload: { logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } },
      }) as unknown as Parameters<PayloadHandler>[0],
    );
    e2(response.status).toBe(403);
    e2(await response.json()).toEqual({ error: "untrusted_origin" });
  });

  i2("rejects unauthenticated requests with 401", async () => {
    const endpoints = createLanternAgentsEndpoints({
      lanternUrl: "http://127.0.0.1:3210",
      secret,
      serviceId,
      payloadOrigin,
      fetchImpl: vi.fn<typeof fetch>(),
    });
    const listEndpoint = endpoints.find((e) => e.path === "/lantern/agents")!;
    const response = await (listEndpoint.handler as PayloadHandler)(
      agentRequest("/payload-api/lantern/agents", { authenticated: false }),
    );
    e2(response.status).toBe(401);
  });

  i2("rejects requests from untrusted origins with 403", async () => {
    const endpoints = createLanternAgentsEndpoints({
      lanternUrl: "http://127.0.0.1:3210",
      secret,
      serviceId,
      payloadOrigin,
      fetchImpl: vi.fn<typeof fetch>(),
    });
    const listEndpoint = endpoints.find((e) => e.path === "/lantern/agents")!;
    const response = await (listEndpoint.handler as PayloadHandler)(
      agentRequest("/payload-api/lantern/agents", {
        origin: "https://evil.example",
      }),
    );
    e2(response.status).toBe(403);
  });

  i2("proxies GET /lantern/agents to /internal/payload/agents", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ agents: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const endpoints = createLanternAgentsEndpoints({
      lanternUrl: "http://127.0.0.1:3210",
      secret,
      serviceId,
      payloadOrigin,
      fetchImpl,
    });
    const listEndpoint = endpoints.find((e) => e.path === "/lantern/agents")!;
    const response = await (listEndpoint.handler as PayloadHandler)(
      agentRequest("/payload-api/lantern/agents"),
    );
    e2(response.status).toBe(200);
    e2(fetchImpl.mock.calls[0]?.[0]).toBe(
      "http://127.0.0.1:3210/internal/payload/agents",
    );
    e2(
      (fetchImpl.mock.calls[0]?.[1]?.headers as Record<string, string>)
        .authorization,
    ).toBe(`Bearer ${secret}`);
  });

  i2(
    "proxies GET /lantern/agents/:key to /internal/payload/agents/:key",
    async () => {
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(JSON.stringify({ key: "researcher" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
      const endpoints = createLanternAgentsEndpoints({
        lanternUrl: "http://127.0.0.1:3210",
        secret,
        serviceId,
        payloadOrigin,
        fetchImpl,
      });
      const detailEndpoint = endpoints.find(
        (e) => e.path === "/lantern/agents/:key",
      )!;
      const response = await (detailEndpoint.handler as PayloadHandler)(
        agentRequest("/payload-api/lantern/agents/researcher", {
          routeParams: { key: "researcher" },
        }),
      );
      e2(response.status).toBe(200);
      e2(fetchImpl.mock.calls[0]?.[0]).toBe(
        "http://127.0.0.1:3210/internal/payload/agents/researcher",
      );
    },
  );

  i2("returns 502 when upstream is unavailable", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("ECONNREFUSED"));
    const endpoints = createLanternAgentsEndpoints({
      lanternUrl: "http://127.0.0.1:3210",
      secret,
      serviceId,
      payloadOrigin,
      fetchImpl,
    });
    const listEndpoint = endpoints.find((e) => e.path === "/lantern/agents")!;
    const response = await (listEndpoint.handler as PayloadHandler)(
      agentRequest("/payload-api/lantern/agents"),
    );
    e2(response.status).toBe(502);
  });

  i2(
    "SSE /lantern/agents/:key/runtime/logs streams upstream body",
    async () => {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("data: hello\n\n"));
          controller.close();
        },
      });
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(body, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        }),
      );
      const endpoints = createLanternAgentsEndpoints({
        lanternUrl: "http://127.0.0.1:3210",
        secret,
        serviceId,
        payloadOrigin,
        fetchImpl,
      });
      const logsEndpoint = endpoints.find(
        (e) => e.path === "/lantern/agents/:key/runtime/logs",
      )!;
      const response = await (logsEndpoint.handler as PayloadHandler)(
        agentRequest("/payload-api/lantern/agents/researcher/runtime/logs", {
          routeParams: { key: "researcher" },
        }),
      );
      e2(response.status).toBe(200);
      e2(response.headers.get("content-type")).toBe("text/event-stream");
      e2(fetchImpl.mock.calls[0]?.[0]).toBe(
        "http://127.0.0.1:3210/internal/payload/agents/researcher/runtime/logs",
      );
    },
  );
});

describe("AgentFleetCard", () => {
  it("renders fleet summary from the agents list endpoint", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify(fleetResponse), { status: 200 }),
        ),
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    flushSync(() => {
      root.render(<AgentFleetCard />);
    });
    await vi.waitFor(() => {
      expect(container.textContent).toContain("Agent fleet");
      expect(container.textContent).toContain("Reachable");
      expect(container.querySelector("a")?.getAttribute("href")).toBe(
        "/agents",
      );
    });
    flushSync(() => {
      root.unmount();
    });
    container.remove();
  });
});

describe("AgentDetailContent", () => {
  it("renders overview controls and secondary tabs for the pathname agent", async () => {
    class FakeEventSource {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSED = 2;
      readyState = FakeEventSource.CONNECTING;
      onopen: ((event: Event) => void) | null = null;
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: Event) => void) | null = null;
      constructor(public url: string) {
        queueMicrotask(() => {
          this.readyState = FakeEventSource.OPEN;
          this.dispatchEvent(new Event("open"));
          this.dispatchEvent(
            new MessageEvent("message", { data: "log-line-1" }),
          );
        });
      }
      addEventListener(type: string, listener: EventListener) {
        if (type === "open") this.onopen = listener as (event: Event) => void;
        if (type === "message")
          this.onmessage = listener as (event: MessageEvent) => void;
        if (type === "error") this.onerror = listener as (event: Event) => void;
        if (type === "log")
          this.onmessage = listener as (event: MessageEvent) => void;
      }
      dispatchEvent(event: Event) {
        if (event.type === "open") this.onopen?.(event);
        if (event.type === "message") this.onmessage?.(event as MessageEvent);
        if (event.type === "error") this.onerror?.(event);
        return true;
      }
      close() {
        this.readyState = FakeEventSource.CLOSED;
      }
    }
    vi.stubGlobal("EventSource", FakeEventSource);

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/agents/researcher")) {
          return new Response(JSON.stringify({ agent: agentSnapshot }), {
            status: 200,
          });
        }
        if (url.includes("/runtime/status")) {
          return new Response(
            JSON.stringify({ status: agentSnapshot.runtime }),
            { status: 200 },
          );
        }
        if (url.includes("/sessions")) {
          return new Response(
            JSON.stringify({
              sessions: [
                {
                  applicationId: "app-1",
                  runId: "run-1",
                  sessionId: "sess-1",
                  status: "active",
                  updatedAt: "2026-09-06T00:00:00.000Z",
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response("{}", { status: 404 });
      }),
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    flushSync(() => {
      root.render(<AgentDetailContent />);
    });
    await vi.waitFor(() => {
      expect(container.textContent).toContain("Researcher");
      expect(container.textContent).toContain("Enable");
      expect(container.textContent).toContain("Restart");
    });

    const clickTab = (label: string) => {
      const button = Array.from(container.querySelectorAll("button")).find(
        (node) => node.textContent === label,
      );
      expect(button).toBeTruthy();
      flushSync(() => {
        button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
    };

    clickTab("Sessions");
    await vi.waitFor(() => {
      expect(container.textContent).toContain("sess-1");
    });

    clickTab("Logs");
    await vi.waitFor(() => {
      expect(container.textContent).toContain("Connected");
    });

    clickTab("Configuration");
    await vi.waitFor(() => {
      expect(container.textContent).toContain("Save configuration");
    });

    flushSync(() => {
      root.unmount();
    });
    container.remove();
  });
});
