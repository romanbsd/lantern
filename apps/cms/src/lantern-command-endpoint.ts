import {
  IdempotencyKeySchema,
  PayloadOperatorCommandSchema,
  type IdempotencyKey,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import type { Endpoint, PayloadHandler } from "payload";

type Fetch = typeof fetch;

export function createLanternCommandEndpoint(options: {
  lanternUrl: string;
  secret: string;
  serviceId: string;
  payloadOrigin: string;
  fetchImpl?: Fetch;
}): Endpoint {
  const handler = createLanternCommandHandler(options);
  return { path: "/lantern/commands", method: "post", handler };
}

export function createLanternCommandHandler(options: {
  lanternUrl: string;
  secret: string;
  serviceId: string;
  payloadOrigin: string;
  fetchImpl?: Fetch;
}): PayloadHandler {
  const fetchImpl = options.fetchImpl ?? fetch;
  const target = new URL("/internal/payload/commands", options.lanternUrl);

  return async (request) => {
    const origin = request.headers.get("origin");
    if (origin !== options.payloadOrigin) {
      request.payload.logger.warn(
        { eventType: "payload.command.untrusted_origin", origin },
        "Rejected Payload command from untrusted origin",
      );
      return Response.json(
        {
          error: "untrusted_origin",
          message:
            "This request came from a different dashboard host. Reopen the configured dashboard URL and sign in there.",
        },
        { status: 403 },
      );
    }
    if (!request.user) {
      return Response.json(
        {
          error: "unauthorized",
          message:
            "Your dashboard session is unavailable. Sign in again using the configured dashboard host.",
        },
        { status: 401 },
      );
    }

    if (!request.json) {
      return Response.json({ error: "invalid_request" }, { status: 400 });
    }
    const command = PayloadOperatorCommandSchema.parse(await request.json());
    const actorId = `payload-user:${String(request.user.id)}`;
    const rawIdempotencyKey = request.headers.get("idempotency-key");
    const idempotencyKey = rawIdempotencyKey
      ? IdempotencyKeySchema.safeParse(rawIdempotencyKey)
      : null;
    if (idempotencyKey && !idempotencyKey.success) {
      return Response.json(
        { error: "invalid_idempotency_key" },
        { status: 400 },
      );
    }
    const upstream = await fetchImpl(target, {
      method: "POST",
      headers: {
        authorization: `Bearer ${options.secret}`,
        "x-lantern-service-id": options.serviceId,
        "content-type": "application/json",
        ...(idempotencyKey?.success
          ? { "idempotency-key": idempotencyKey.data }
          : {}),
      },
      body: JSON.stringify({ actor: { id: actorId }, command }),
      // adport validation can take up to 120s server-side. Keep the relay
      // alive long enough to return its actual result or classified failure.
      signal: AbortSignal.timeout(
        command.type === "paid_media.draft.provider_preview" ? 125_000 : 10_000,
      ),
    });
    const body = await parseUpstreamBody(upstream);
    if (!upstream.ok) {
      request.payload.logger.warn(
        {
          eventType: "payload.command.rejected",
          commandType: command.type,
          actorId,
          upstreamStatus: upstream.status,
        },
        "Lantern rejected a Payload operator command",
      );
    }
    return Response.json(body, { status: upstream.status });
  };
}

async function parseUpstreamBody(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error("Lantern command endpoint returned invalid JSON", {
      cause: error,
    });
  }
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
