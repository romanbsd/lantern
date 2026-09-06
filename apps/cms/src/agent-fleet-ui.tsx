"use client";

import { useState } from "react";
import type { PayloadOperatorCommand } from "@lantern/contracts";
import { submitLanternCommand } from "./lantern-command-endpoint";

export type AgentCommandStatus =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "success"; message: string }
  | { kind: "error"; message: string };

export function onOffClass(on: boolean): string {
  return on ? "dashboard-snapshot__state on" : "dashboard-snapshot__state off";
}

export function processStateClass(state: string): string {
  if (state === "running") return "dashboard-snapshot__state on";
  if (state === "stopped" || state === "fatal" || state === "absent") {
    return "dashboard-snapshot__state off";
  }
  return "dashboard-snapshot__state";
}

export function healthClass(health: string): string {
  if (health === "ok") return "dashboard-snapshot__state on";
  if (health === "fail") return "dashboard-snapshot__state off";
  return "dashboard-snapshot__state";
}

export async function fetchLanternAgentsJson<T>(
  url: string,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...init,
    headers: {
      origin: window.location.origin,
      ...init?.headers,
    },
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.json() as Promise<T>;
}

export async function commandErrorMessage(
  response: Response,
  fallback: string,
): Promise<string> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (
    typeof body === "object" &&
    body !== null &&
    typeof (body as Record<string, unknown>).error === "string"
  ) {
    return (body as Record<string, unknown>).error as string;
  }
  return fallback;
}

export async function runLanternAgentCommand(
  command: PayloadOperatorCommand,
): Promise<{ ok: true } | { ok: false; message: string }> {
  let response: Response;
  try {
    response = await submitLanternCommand(command);
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : "Command failed",
    };
  }
  if (response.ok) return { ok: true };
  return {
    ok: false,
    message: await commandErrorMessage(
      response,
      `Command failed with status ${String(response.status)}`,
    ),
  };
}

export function useAgentCommand() {
  const [status, setStatus] = useState<AgentCommandStatus>({ kind: "idle" });

  async function run(
    command: PayloadOperatorCommand,
    successMessage = "Command submitted.",
  ): Promise<boolean> {
    setStatus({ kind: "loading" });
    const result = await runLanternAgentCommand(command);
    if (result.ok) {
      setStatus({ kind: "success", message: successMessage });
      return true;
    }
    setStatus({ kind: "error", message: result.message });
    return false;
  }

  return { status, run, setStatus };
}

export function AgentCommandStatusLine({
  status,
}: {
  status: AgentCommandStatus;
}) {
  return (
    <p role="status" aria-live="polite" className="dashboard-snapshot__status">
      {status.kind === "success" || status.kind === "error"
        ? status.message
        : ""}
    </p>
  );
}
