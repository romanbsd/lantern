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

/**
 * Shared command lifecycle for operator forms: loading, transport failure,
 * optional conflict refresh, server error message, and success.
 *
 * Ambiguous outcomes stay with the caller's retained-command/idempotency
 * logic. This helper only classifies the response; it never retries.
 */
export async function runOperatorCommand(
  command: PayloadOperatorCommand,
  setStatus: (status: CommandStatus) => void,
  options: CommandRunOptions = {},
): Promise<boolean> {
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
    return false;
  }

  if (result.status === 409 && options.onConflict) {
    // A 409 is usually stale state, but readiness preconditions also use it.
    // Preserve their actionable detail while keeping the retry hint.
    setStatus({
      kind: "error",
      message:
        readinessMessageFromBody(result.body) ?? "State changed — refresh",
    });
    options.onConflict();
    return false;
  }

  if (!result.ok) {
    setStatus({
      kind: "error",
      message: messageFromResponseBody(result.status, result.body),
    });
    return false;
  }

  setStatus({ kind: "success", message: "Command submitted successfully." });
  return true;
}
