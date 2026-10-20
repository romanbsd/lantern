import {
  type IdempotencyKey,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import type { Endpoint, PayloadHandler } from "payload";
import { createLanternCommandHandler as createRelayHandler } from "./lantern-command-relay.js";

export { createLanternCommandHandler } from "./lantern-command-relay.js";

type Fetch = typeof fetch;

export function createLanternCommandEndpoint(options: {
  lanternUrl: string;
  secret: string;
  serviceId: string;
  payloadOrigin: string;
  fetchImpl?: Fetch;
}): Endpoint {
  const handler: PayloadHandler = createRelayHandler(options);
  return { path: "/lantern/commands", method: "post", handler };
}

export async function submitLanternCommand(
  command: PayloadOperatorCommand,
  idempotencyKey?: IdempotencyKey,
): Promise<Response> {
  return fetch("/payload-api/lantern/commands", {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "content-type": "application/json",
      ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
    },
    body: JSON.stringify(command),
  });
}
