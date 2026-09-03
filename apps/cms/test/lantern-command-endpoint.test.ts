import { describe, expect, it, vi } from "vitest";
import type { PayloadHandler } from "payload";
import { createLanternCommandHandler } from "../src/lantern-command-endpoint.js";

const payloadOrigin = "https://lantern.example";
const secret = "payload-command-secret-at-least-32-characters";
const serviceId = "payload-cms";

function payloadRequest(
  body: unknown,
  options: { authenticated?: boolean; origin?: string } = {},
): Parameters<PayloadHandler>[0] {
  const request = new Request(`${payloadOrigin}/payload-api/lantern/commands`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: options.origin ?? payloadOrigin,
    },
    body: JSON.stringify(body),
  });
  return Object.assign(request, {
    user:
      options.authenticated === false
        ? null
        : { id: 42, email: "operator@example.com" },
    payload: {
      logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
    },
  }) as unknown as Parameters<PayloadHandler>[0];
}

describe("Payload Lantern command endpoint", () => {
  it("requires a Payload-authenticated user", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const handler = createLanternCommandHandler({
      lanternUrl: "http://127.0.0.1:3210",
      secret,
      serviceId,
      payloadOrigin,
      fetchImpl,
    });

    const response = await handler(
      payloadRequest({}, { authenticated: false }),
    );

    expect(response.status).toBe(401);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects a cross-origin command before relaying it", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const handler = createLanternCommandHandler({
      lanternUrl: "http://127.0.0.1:3210",
      secret,
      serviceId,
      payloadOrigin,
      fetchImpl,
    });

    const response = await handler(
      payloadRequest({}, { origin: "https://attacker.example" }),
    );

    expect(response.status).toBe(403);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("relays a validated command with service auth and namespaced user attribution", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ result: { monthlyLimitMicros: "2500000" } }),
      );
    const handler = createLanternCommandHandler({
      lanternUrl: "http://server:3210",
      secret,
      serviceId,
      payloadOrigin,
      fetchImpl,
    });
    const command = {
      type: "application.budget_limit.update",
      applicationId: "a1111111-1111-4111-8111-111111111111",
      input: { monthlyLimitMicros: "2500000" },
    } as const;

    const response = await handler(payloadRequest(command));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      result: { monthlyLimitMicros: "2500000" },
    });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe("http://server:3210/internal/payload/commands");
    expect(init).toMatchObject({
      method: "POST",
      headers: {
        authorization: `Bearer ${secret}`,
        "content-type": "application/json",
        "x-lantern-service-id": serviceId,
      },
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      actor: { id: "payload-user:42" },
      command,
    });
  });

  it("preserves Lantern policy rejection details and status", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json(
          { error: "AssetApprovalStateError", message: "Approval is stale" },
          { status: 409 },
        ),
      );
    const handler = createLanternCommandHandler({
      lanternUrl: "http://server:3210",
      secret,
      serviceId,
      payloadOrigin,
      fetchImpl,
    });

    const response = await handler(
      payloadRequest({
        type: "approval.resolve",
        applicationId: "a1111111-1111-4111-8111-111111111111",
        approvalId: "b1111111-1111-4111-8111-111111111111",
        input: { status: "approved" },
      }),
    );

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "AssetApprovalStateError",
      message: "Approval is stale",
    });
  });
});
