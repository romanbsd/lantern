// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { submitLanternCommand } from "../src/lantern-command-endpoint.js";
import {
  executeOperatorCommand,
  isOutcomeUnknown,
  messageFromResponseBody,
  runOperatorCommand,
  type CommandStatus,
} from "../src/operator-ui/command-response.js";

vi.mock("../src/lantern-command-endpoint.js", () => ({
  submitLanternCommand: vi.fn(),
}));

const command = {
  type: "application.create",
  input: {
    slug: "alpha",
    name: "Alpha",
    monthlyLimitMicros: "1000000",
    timezone: "UTC",
    configuration: { productSummary: "Alpha" },
  },
} as never;

function captureStatus() {
  const statuses: CommandStatus[] = [];
  return {
    statuses,
    setStatus: (status: CommandStatus) => statuses.push(status),
  };
}

beforeEach(() => {
  vi.mocked(submitLanternCommand).mockReset();
});

describe("command response messages", () => {
  it("prefers readiness issue details", () => {
    expect(
      messageFromResponseBody(409, {
        readiness: { issues: [{ message: "Connect GA4 first" }] },
        message: "generic",
      }),
    ).toBe("Connect GA4 first");
  });

  it("falls back to server message, then error code, then status", () => {
    expect(messageFromResponseBody(422, { message: "fix input" })).toBe(
      "fix input",
    );
    expect(messageFromResponseBody(422, { error: "invalid_request" })).toBe(
      "invalid_request",
    );
    expect(messageFromResponseBody(500, null)).toBe(
      "Command failed with status 500",
    );
  });
});

describe("runOperatorCommand", () => {
  it("marks loading then success", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ result: { id: "run-1" } }), {
        status: 200,
      }),
    );
    const { statuses, setStatus } = captureStatus();

    await expect(runOperatorCommand(command, setStatus)).resolves.toBe(true);
    expect(statuses).toEqual([
      { kind: "loading" },
      { kind: "success", message: "Command submitted successfully." },
    ]);
  });

  it("returns the parsed success body", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      Response.json({ result: { id: "run-1" } }, { status: 201 }),
    );
    const { setStatus } = captureStatus();

    await expect(executeOperatorCommand(command, setStatus)).resolves.toEqual({
      ok: true,
      status: 201,
      body: { result: { id: "run-1" } },
    });
  });

  it("uses the response body for a rejected command", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response(JSON.stringify({ message: "Application slug exists" }), {
        status: 409,
      }),
    );
    const { statuses, setStatus } = captureStatus();

    await expect(runOperatorCommand(command, setStatus)).resolves.toBe(false);
    expect(statuses.at(-1)).toEqual({
      kind: "error",
      message: "Application slug exists",
    });
  });

  it("refreshes on conflict when asked", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      new Response("{}", { status: 409 }),
    );
    const { statuses, setStatus } = captureStatus();
    const onConflict = vi.fn();

    await expect(
      runOperatorCommand(command, setStatus, { onConflict }),
    ).resolves.toBe(false);
    expect(onConflict).toHaveBeenCalledOnce();
    expect(statuses.at(-1)).toEqual({
      kind: "error",
      message: "State changed — refresh",
    });
  });

  it("does not ask for a refresh on an idempotency conflict", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      Response.json({ error: "IdempotencyConflict" }, { status: 409 }),
    );
    const { statuses, setStatus } = captureStatus();
    const onConflict = vi.fn();

    await runOperatorCommand(command, setStatus, { onConflict });
    expect(onConflict).not.toHaveBeenCalled();
    expect(statuses.at(-1)).toEqual({
      kind: "error",
      message:
        "This request was already used with different content. Reload and retry the original request.",
    });
  });

  it("keeps readiness detail on a conflict", async () => {
    vi.mocked(submitLanternCommand).mockResolvedValue(
      Response.json(
        { readiness: { issues: [{ message: "Connect GA4 first" }] } },
        { status: 409 },
      ),
    );
    const { statuses, setStatus } = captureStatus();
    const onConflict = vi.fn();

    await runOperatorCommand(command, setStatus, { onConflict });
    expect(onConflict).toHaveBeenCalledOnce();
    expect(statuses.at(-1)).toEqual({
      kind: "error",
      message: "Connect GA4 first",
    });
  });

  it("reports transport failure without retrying", async () => {
    vi.mocked(submitLanternCommand).mockRejectedValue(new Error("offline"));
    const { statuses, setStatus } = captureStatus();

    await expect(runOperatorCommand(command, setStatus)).resolves.toBe(false);
    expect(submitLanternCommand).toHaveBeenCalledOnce();
    expect(statuses.at(-1)).toEqual({ kind: "error", message: "offline" });
  });
});

describe("isOutcomeUnknown", () => {
  it("treats only 2xx and non-timeout 4xx as definite", () => {
    expect(isOutcomeUnknown({ ok: true, status: 200, body: null })).toBe(false);
    expect(isOutcomeUnknown({ ok: false, status: 400 })).toBe(false);
    expect(isOutcomeUnknown({ ok: false, status: 409 })).toBe(false);
    expect(isOutcomeUnknown({ ok: false, status: 408 })).toBe(true);
    expect(isOutcomeUnknown({ ok: false })).toBe(true);
    expect(isOutcomeUnknown({ ok: false, status: 0 })).toBe(true);
    expect(isOutcomeUnknown({ ok: false, status: 302 })).toBe(true);
    expect(isOutcomeUnknown({ ok: false, status: 503 })).toBe(true);
  });
});
