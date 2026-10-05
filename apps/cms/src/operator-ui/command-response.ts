import type { PayloadOperatorCommand } from "@lantern/contracts";
import { submitLanternCommand } from "../lantern-command-endpoint";

export async function sendLanternCommand(command: PayloadOperatorCommand) {
  const response = await submitLanternCommand(command);
  const body: unknown = await response.json().catch(() => null);
  return { ok: response.ok, status: response.status, body };
}
