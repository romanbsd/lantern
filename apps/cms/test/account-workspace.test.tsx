// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountWorkspace } from "../src/components/AccountWorkspace.js";

let root: Root;
let container: HTMLDivElement;
let authenticated = false;
let provisioned = false;
let applications: Record<string, unknown>[];
let createPayload: unknown;
let rejectNextCreate = false;
let rejectNextCreateAsInvalid = false;
let createStarted: (() => void) | undefined;
let rejectCreate: ((error: unknown) => void) | undefined;

function response(value: unknown, status = 200) {
  return Response.json(value, { status });
}

function click(element: Element) {
  element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  if (element instanceof HTMLButtonElement && element.type === "submit") {
    element.form?.requestSubmit();
  }
}

function submit(form: HTMLFormElement) {
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}

function field(label: string): HTMLInputElement | HTMLTextAreaElement {
  const node = [...container.querySelectorAll("label")].find((candidate) =>
    candidate.textContent?.startsWith(label),
  );
  if (!node) throw new Error(`Missing ${label} field`);
  const control = node.querySelector("input,textarea");
  if (!control) throw new Error(`Missing ${label} control`);
  return control as HTMLInputElement | HTMLTextAreaElement;
}

async function setField(label: string, value: string) {
  const control = field(label);
  const setter = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(control),
    "value",
  )?.set;
  await act(async () => {
    setter?.call(control, value);
    control.dispatchEvent(new Event("input", { bubbles: true }));
    control.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function interact(action: () => void) {
  await act(async () => {
    action();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
}

function application(id: string, name: string, productSummary: string) {
  return {
    id,
    name,
    slug: `app-${id}`,
    status: "draft",
    productSummary,
    createdAt: "2026-10-22T00:00:00.000Z",
    updatedAt: "2026-10-22T00:00:00.000Z",
  };
}

function accountUsage(id: string, name: string) {
  const totals = {
    eveRunCount: "0",
    observedRunCount: "0",
    unknownRunCount: "0",
    tokenCoverage: "no_data" as const,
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
  return {
    schemaVersion: "1.0.0",
    workspace: totals,
    applications: [{ applicationId: id, name, ...totals }],
    hasMore: false,
  };
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  authenticated = false;
  provisioned = false;
  applications = [];
  createPayload = undefined;
  rejectNextCreate = false;
  rejectNextCreateAsInvalid = false;
  createStarted = undefined;
  rejectCreate = undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const path = String(input);
      if (path.endsWith("/api/auth/get-session"))
        return response(authenticated ? { session: { id: "opaque" } } : null);
      if (path.endsWith("/api/auth/sign-up/email")) {
        authenticated = true;
        return response({ user: { id: "opaque" } });
      }
      if (path.endsWith("/api/auth/sign-in/email")) {
        authenticated = true;
        return response({ user: { id: "opaque" } });
      }
      if (path.endsWith("/api/auth/sign-out")) {
        authenticated = false;
        return response({ success: true });
      }
      if (path === "/api/account/workspace" && init?.method === "POST") {
        provisioned = true;
        return response(
          {
            workspace: {
              companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              name: "Private workspace",
              createdAt: "2026-10-22T00:00:00.000Z",
            },
            created: true,
          },
          201,
        );
      }
      if (path === "/api/account/workspace")
        return response({
          workspace: provisioned
            ? {
                companyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                name: "Private workspace",
                createdAt: "2026-10-22T00:00:00.000Z",
              }
            : null,
        });
      if (path === "/api/account/applications" && init?.method === "POST") {
        createPayload = JSON.parse(String(init.body));
        if (rejectNextCreateAsInvalid) {
          rejectNextCreateAsInvalid = false;
          return response({ error: "invalid_request" }, 400);
        }
        if (rejectNextCreate) {
          rejectNextCreate = false;
          createStarted?.();
          return new Promise<Response>((_resolve, reject) => {
            rejectCreate = reject;
          });
        }
        const created = application(
          "11111111-1111-4111-8111-111111111111",
          String((createPayload as { name: string }).name),
          String((createPayload as { productSummary: string }).productSummary),
        );
        applications = [created];
        return response({ application: created, replayed: false }, 201);
      }
      if (path === "/api/account/applications")
        return response({ applications });
      if (/^\/api\/account\/applications\/[^/]+\/activity$/.test(path)) {
        const id = path.split("/").at(-2) ?? "";
        return response({
          schemaVersion: "1.0.0",
          applicationId: id,
          readiness: { allowed: false, reason: "application_inactive" },
          spending: {
            period: "2026-10",
            controlRevision: null,
            monthlyLimitMicros: null,
            committedMicros: "0",
            remainingMicros: null,
          },
          runs: [],
          hasMore: false,
        });
      }
      if (path.startsWith("/api/account/usage?applicationId=")) {
        const id = new URL(path, "http://localhost").searchParams.get(
          "applicationId",
        );
        const selected = applications.find((item) => item.id === id);
        if (!id || !selected) return response({}, 404);
        return response(accountUsage(id, String(selected.name)));
      }
      if (
        path.includes("/api/account/applications/") &&
        init?.method === "PATCH"
      ) {
        const id = path.split("/").at(-1) ?? "";
        const summary = JSON.parse(String(init.body)) as {
          productSummary: string;
        };
        applications = applications.map((item) =>
          item.id === id
            ? { ...item, productSummary: summary.productSummary }
            : item,
        );
        return response({ application: applications[0] });
      }
      return response({}, 404);
    }),
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<AccountWorkspace />));
  await act(async () => Promise.resolve());
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("AccountWorkspace", () => {
  it("signs up, explicitly provisions, creates with one retained key, lists, edits, and signs out", async () => {
    await setField("Name", "Ada Account");
    await setField("Email", "ada@example.test");
    await setField("Password", "long-test-password");
    const signupForm = [...container.querySelectorAll("form")].find((item) =>
      item.textContent?.includes("Create account"),
    )!;
    await interact(() => submit(signupForm));
    expect(container.textContent).toContain("Set up workspace");

    await interact(() =>
      click(
        [...container.querySelectorAll("button")].find(
          (button) => button.textContent === "Set up workspace",
        )!,
      ),
    );
    expect(container.textContent).toContain("No applications yet.");

    await setField("Name", "Quiet Forest");
    await setField("What does it do?", "A guide for finding trails.");
    const form = [...container.querySelectorAll("form")].find((item) =>
      item.textContent?.includes("Create an application"),
    )!;
    expect(field("Name").maxLength).toBe(120);
    expect(field("What does it do?").maxLength).toBe(2000);
    rejectNextCreateAsInvalid = true;
    await setField("Name", "N".repeat(121));
    await interact(() => submit(form));
    const rejectedPayload = createPayload as {
      requestId: string;
      name: string;
    };
    expect(rejectedPayload.name).toHaveLength(121);
    expect(container.textContent).toContain(
      "Check the application name and summary, then try again.",
    );
    expect(field("Name").disabled).toBe(false);
    expect(field("Name").value).toBe("N".repeat(121));
    expect(field("What does it do?").value).toBe("A guide for finding trails.");
    await setField("Name", "Quiet Forest");
    rejectNextCreate = true;
    const started = new Promise<void>((resolve) => {
      createStarted = resolve;
    });
    await interact(() => submit(form));
    await started;
    const firstPayload = createPayload;
    await interact(() => submit(form));
    expect(createPayload).toEqual(firstPayload);
    expect((createPayload as { requestId: string }).requestId).not.toBe(
      rejectedPayload.requestId,
    );
    expect(
      vi
        .mocked(fetch)
        .mock.calls.filter(
          ([path, init]) =>
            String(path) === "/api/account/applications" &&
            init?.method === "POST",
        ),
    ).toHaveLength(2);
    await interact(() => rejectCreate?.(new Error("private network detail")));
    expect(container.textContent).toContain("Creation may not have completed.");

    await interact(() => submit(form));
    expect(createPayload).toEqual(firstPayload);
    expect(container.textContent).toContain("Quiet Forest");
    expect(container.textContent).toContain("A guide for finding trails.");
    expect((createPayload as { requestId: string }).requestId).toMatch(
      /^[0-9a-f-]{36}$/i,
    );

    await setField("Product summary", "A better trail guide.");
    const appForm = [...container.querySelectorAll("form")].find((item) =>
      item.textContent?.includes("Quiet Forest"),
    )!;
    await interact(() => submit(appForm));
    expect(container.textContent).toContain("Summary saved.");
    vi.mocked(fetch).mockResolvedValueOnce(
      response({ error: "internal" }, 500),
    );
    await interact(() =>
      click(
        [...container.querySelectorAll("button")].find(
          (button) => button.textContent === "Sign out",
        )!,
      ),
    );
    expect(container.textContent).toContain("Sign-out could not be confirmed.");
    expect(container.textContent).toContain("Quiet Forest");
    await interact(() =>
      click(
        [...container.querySelectorAll("button")].find(
          (button) => button.textContent === "Sign out",
        )!,
      ),
    );
    expect(container.textContent).toContain("Sign in");
    expect(container.textContent).not.toContain("Applications");
  });

  it("shows only generic errors for failed account network calls", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error("private socket detail"));
    const signInForm = container.querySelector("form");
    if (!signInForm) throw new Error("Missing sign-in form");
    await interact(() => submit(signInForm));
    expect(container.textContent).toContain(
      "Sign-in or account creation was not completed.",
    );
    expect(container.textContent).not.toContain("private socket detail");
  });
});
