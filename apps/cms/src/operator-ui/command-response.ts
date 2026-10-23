import type { PayloadOperatorCommand } from "@lantern/contracts";
import { submitLanternCommand } from "../lantern-command-endpoint";
import { readinessIssueMessage } from "./readiness-issue-message";

export type CommandStatus =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "success"; message: string }
  | { kind: "error"; message: string };

export async function sendLanternCommand(command: PayloadOperatorCommand) {
  const response = await submitLanternCommand(command);
  const body: unknown = await response.json().catch(() => null);
  return { ok: response.ok, status: response.status, body };
}

function readinessMessageFromBody(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const readiness = (body as Record<string, unknown>).readiness;
  if (typeof readiness !== "object" || readiness === null) return null;
  const issues = (readiness as { issues?: unknown }).issues;
  if (!Array.isArray(issues)) return null;
  const details = issues.map(readinessIssueMessage).filter(Boolean).join("; ");
  return details || null;
}

/**
 * Turns a rejected command response into the most specific message available.
 * Readiness issues are preferred because they explain what must be fixed
 * before retrying; otherwise use the server's message/error code.
 */
export function messageFromResponseBody(status: number, body: unknown): string {
  const readiness = readinessMessageFromBody(body);
  if (readiness) return readiness;
  if (typeof body === "object" && body !== null) {
    const record = body as Record<string, unknown>;
    if (typeof record.message === "string") return record.message;
    if (typeof record.error === "string") return record.error;
  }
  return `Command failed with status ${String(status)}`;
}

export type CommandRunOptions = {
  onConflict?: () => void;
};

// `status` is absent when no response arrived (transport failure).
export type CommandOutcome =
  { ok: true; status: number; body: unknown } | { ok: false; status?: number };

/**
 * Only a 2xx or a 4xx other than 408 is a definite outcome. No response, a
 * 408 timeout (the server may already have committed), 5xx, or any other
 * status (e.g. 0 from an opaque/error response) leaves it unknown, so the
 * caller must keep the same request id for a retry.
 */
export function isOutcomeUnknown(outcome: CommandOutcome): boolean {
  if (outcome.ok) return false;
  const { status } = outcome;
  const definite =
    status !== undefined && status >= 400 && status < 500 && status !== 408;
  return !definite;
}

/**
 * Shared command lifecycle for operator forms: loading, transport failure,
 * optional conflict refresh, server error message, and success.
 *
 * Ambiguous outcomes stay with the caller's retained-command/idempotency
 * logic. This helper only classifies the response; it never retries.
 */
export async function executeOperatorCommand(
  command: PayloadOperatorCommand,
  setStatus: (status: CommandStatus) => void,
  options: CommandRunOptions = {},
): Promise<CommandOutcome> {
  setStatus({ kind: "loading" });

  let result: Awaited<ReturnType<typeof sendLanternCommand>>;
  try {
    result = await sendLanternCommand(command);
  } catch (error) {
    setStatus({
      kind: "error",
      message:
        error instanceof Error
          ? error.message
          : "Failed to submit command. Try again.",
    });
    return { ok: false };
  }

  if (result.status === 409 && options.onConflict) {
    // A 409 is usually stale state, but readiness preconditions and
    // idempotency conflicts also use it. Preserve human-readable detail;
    // reloading does not resolve a reused request id with different content.
    const body =
      typeof result.body === "object" && result.body !== null
        ? (result.body as Record<string, unknown>)
        : null;
    const conflictCode = typeof body?.error === "string" ? body.error : null;
    const idempotencyConflict = conflictCode?.includes("Idempotency") ?? false;
    setStatus({
      kind: "error",
      message:
        readinessMessageFromBody(result.body) ??
        (typeof body?.message === "string"
          ? body.message
          : idempotencyConflict
            ? "This request was already used with different content. Reload and retry the original request."
            : "State changed — refresh"),
    });
    if (!idempotencyConflict) options.onConflict();
    return { ok: false, status: result.status };
  }

  if (!result.ok) {
    setStatus({
      kind: "error",
      message: messageFromResponseBody(result.status, result.body),
    });
    return { ok: false, status: result.status };
  }

  setStatus({ kind: "success", message: "Command submitted successfully." });
  return { ok: true, status: result.status, body: result.body };
}

export async function runOperatorCommand(
  command: PayloadOperatorCommand,
  setStatus: (status: CommandStatus) => void,
  options: CommandRunOptions = {},
): Promise<boolean> {
  return (await executeOperatorCommand(command, setStatus, options)).ok;
}
