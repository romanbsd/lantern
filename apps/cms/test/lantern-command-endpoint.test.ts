import { describe, expect, it, vi } from "vitest";
import type { PayloadHandler } from "payload";
import { createLanternCommandHandler } from "../src/lantern-command-endpoint.js";

const payloadOrigin = "https://lantern.example";
const secret = "payload-command-secret-at-least-32-characters";
const serviceId = "payload-cms";

function payloadRequest(
  body: unknown,
  options: {
    authenticated?: boolean;
    origin?: string;
    idempotencyKey?: string;
  } = {},
): Parameters<PayloadHandler>[0] {
  const request = new Request(`${payloadOrigin}/payload-api/lantern/commands`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: options.origin ?? payloadOrigin,
      ...(options.idempotencyKey
        ? { "idempotency-key": options.idempotencyKey }
        : {}),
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
  it("allows the bounded adport validation call to finish without extending ordinary commands", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        Response.json({ result: { applied: false } }),
      );
    const handler = createLanternCommandHandler({
      lanternUrl: "http://server:3210",
      secret,
      serviceId,
      payloadOrigin,
      fetchImpl,
    });
    await handler(
      payloadRequest({
        type: "paid_media.draft.provider_preview",
        applicationId: "a1111111-1111-4111-8111-111111111111",
        draftId: "b1111111-1111-4111-8111-111111111111",
        input: { expectedRevisionId: "c1111111-1111-4111-8111-111111111111" },
      }),
    );
    expect(timeout).toHaveBeenLastCalledWith(125_000);
    await handler(
      payloadRequest({
        type: "paid_media.draft.provider_preview_history",
        applicationId: "a1111111-1111-4111-8111-111111111111",
        draftId: "b1111111-1111-4111-8111-111111111111",
      }),
    );
    expect(timeout).toHaveBeenLastCalledWith(10_000);
    await handler(
      payloadRequest({
        type: "application.budget_limit.update",
        applicationId: "a1111111-1111-4111-8111-111111111111",
        input: { monthlyLimitMicros: "2500000" },
      }),
    );
    expect(timeout).toHaveBeenLastCalledWith(10_000);
    timeout.mockRestore();
  });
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

  it("identifies a mismatched dashboard host even when the session cookie is unavailable", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const handler = createLanternCommandHandler({
      lanternUrl: "http://127.0.0.1:3210",
      secret,
      serviceId,
      payloadOrigin,
      fetchImpl,
    });

    const response = await handler(
      payloadRequest(
        {},
        {
          authenticated: false,
          origin: "https://other-dashboard.example",
        },
      ),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: "untrusted_origin",
      message: expect.stringContaining("different dashboard host"),
    });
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

  it("forwards the UI idempotency key to Lantern", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ result: { ok: true } }));
    const handler = createLanternCommandHandler({
      lanternUrl: "http://server:3210",
      secret,
      serviceId,
      payloadOrigin,
      fetchImpl,
    });
    const idempotencyKey = "11111111-1111-4111-8111-111111111111";

    await handler(
      payloadRequest(
        {
          type: "approval.resolve",
          applicationId: "a1111111-1111-4111-8111-111111111111",
          approvalId: "b1111111-1111-4111-8111-111111111111",
          input: { status: "approved" },
        },
        { idempotencyKey },
      ),
    );

    const init = fetchImpl.mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get("idempotency-key")).toBe(
      idempotencyKey,
    );
  });

  it("rejects malformed idempotency keys before calling Lantern", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const handler = createLanternCommandHandler({
      lanternUrl: "http://server:3210",
      secret,
      serviceId,
      payloadOrigin,
      fetchImpl,
    });

    const response = await handler(
      payloadRequest(
        {
          type: "approval.resolve",
          applicationId: "a1111111-1111-4111-8111-111111111111",
          approvalId: "b1111111-1111-4111-8111-111111111111",
          input: { status: "approved" },
        },
        { idempotencyKey: "short" },
      ),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_idempotency_key" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
