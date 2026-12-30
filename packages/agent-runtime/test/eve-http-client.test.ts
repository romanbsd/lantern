import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionStreamEvent } from "eve/client";
import type * as EveClientSDK from "eve/client";
import {
  EveHttpClientPort,
  type EveClientPort,
  type EveStreamEvent,
} from "../src/eve-host.js";

const sdk = vi.hoisted(() => ({
  options: [] as unknown[],
  events: [] as SessionStreamEvent[],
  stream: vi.fn(),
  create: vi.fn(),
  attach: vi.fn(),
  send: vi.fn(),
  respond: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock("eve/client", async (original) => ({
  ...(await original<typeof EveClientSDK>()),
  Client: class {
    constructor(options: unknown) {
      sdk.options.push(options);
    }
    sessions = { create: sdk.create, attach: sdk.attach };
  },
}));
const signal = AbortSignal.timeout(60_000);
const input: Parameters<EveClientPort["start"]>[0] = {
  agentId: "researcher",
  message: "Research only",
  context: { applicationId: "app-1" },
  headers: { "x-lantern-application-id": "app-1" },
  signal,
  outputSchema: { type: "object" },
};
async function collect(events: AsyncIterable<EveStreamEvent>) {
  const result: EveStreamEvent[] = [];
  for await (const event of events) result.push(event);
  return result;
}
beforeEach(() => {
  vi.clearAllMocks();
  sdk.options.length = 0;
  sdk.events = [
    {
      type: "content.completed",
      data: { kind: "result", phase: "reply", value: { summary: "saved" } },
      meta: { position: { line: 0, index: 0 } },
    } as unknown as SessionStreamEvent,
  ];
  sdk.stream.mockImplementation(() =>
    (async function* () {
      yield* sdk.events;
    })(),
  );
  const delivery = { sessionId: "session-1", stream: sdk.stream };
  sdk.create.mockResolvedValue({ delivery });
  sdk.send.mockResolvedValue(delivery);
  sdk.respond.mockResolvedValue(delivery);
  sdk.attach.mockReturnValue({
    stream: sdk.stream,
    send: sdk.send,
    respond: sdk.respond,
    cancel: sdk.cancel,
  });
});
describe("Eve HTTP SDK transport seam", () => {
  it("uses Delivery.stream and forwards schema, scope headers, context and cancellation", async () => {
    const port = new EveHttpClientPort({ baseUrl: "http://127.0.0.1:20201" });
    const stream = await port.start(input);
    expect(stream.sessionId).toBe("session-1");
    expect(await collect(stream.events)).toMatchObject([
      {
        type: "result.completed",
        cursor: 1024,
        data: { result: { summary: "saved" } },
      },
    ]);
    expect(sdk.create).toHaveBeenCalledWith({
      message: input.message,
      clientContext: input.context,
      headers: input.headers,
      outputSchema: input.outputSchema,
      signal,
    });
    expect(sdk.stream).toHaveBeenCalledWith({ signal });
    await port.start(input);
    expect(sdk.options).toEqual([{ baseUrl: "http://127.0.0.1:20201" }]);
  });
  it("resolves separate agent endpoints and credentials instead of sharing a client", async () => {
    const port = new EveHttpClientPort((id) => ({
      baseUrl: `http://${id}:20201`,
    }));
    await port.start(input);
    await port.start({ ...input, agentId: "director" });
    expect(sdk.options).toEqual([
      { baseUrl: "http://researcher:20201" },
      { baseUrl: "http://director:20201" },
    ]);
  });
  it("submits interaction answers via respond, and new messages via send", async () => {
    const port = new EveHttpClientPort({ baseUrl: "http://fixture" });
    const base = {
      agentId: input.agentId,
      context: input.context,
      headers: input.headers,
      signal,
    };
    const resumed = await port.resume({
      ...base,
      sessionId: "session-1",
      inputResponses: [{ interactionId: "question-1", optionId: "approve" }],
    });
    expect(await collect(resumed.events)).toHaveLength(1);
    expect(sdk.respond).toHaveBeenCalledWith(
      [{ interactionId: "question-1", optionId: "approve" }],
      expect.objectContaining({ signal, clientContext: input.context }),
    );
    await port.resume({ ...base, sessionId: "session-1", message: "continue" });
    expect(sdk.send).toHaveBeenCalledWith(
      "continue",
      expect.objectContaining({ headers: input.headers }),
    );
  });
  it("reattaches at the source line and skips only persisted facts, without sending another turn", async () => {
    sdk.events = [0, 1].map(
      (index) =>
        ({
          type: "content.completed",
          data: {
            kind: "text",
            phase: "reply",
            value: `part-${String(index)}`,
          },
          meta: { position: { line: 4, index }, endOfLine: index === 1 },
        }) as SessionStreamEvent,
    );
    const port = new EveHttpClientPort({ baseUrl: "http://fixture" });
    const stream = port.continue({
      agentId: input.agentId,
      sessionId: "session-1",
      streamIndex: 4097,
      signal,
    });
    expect(await collect(stream.events)).toMatchObject([
      { cursor: 5120, data: { message: "part-1" } },
    ]);
    expect(sdk.attach).toHaveBeenCalledWith("session-1", { streamIndex: 4 });
    expect(sdk.stream).toHaveBeenCalledWith({ startIndex: 4, signal });
    expect(sdk.create).not.toHaveBeenCalled();
    expect(sdk.send).not.toHaveBeenCalled();
    await port.cancel(input.agentId, "session-1", "turn-1");
    expect(sdk.cancel).toHaveBeenLastCalledWith({ turnId: "turn-1" });
    await port.cancel(input.agentId, "session-1");
    expect(sdk.cancel).toHaveBeenLastCalledWith(undefined);
  });
});
