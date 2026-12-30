import { describe, expect, it } from "vitest";
import type { SessionStreamEvent } from "eve/client";
import {
  eveSourceCursor,
  normalizeEveSessionStream,
} from "../src/eve-session-stream.js";
import type { EveStreamEvent } from "../src/eve-host.js";

function fact(
  type: string,
  data: Record<string, unknown>,
  line: number,
  index = 0,
  endOfLine = true,
): SessionStreamEvent {
  return {
    type,
    data,
    scope: { turnId: "turn-1" },
    meta: { position: { line, index }, endOfLine },
  } as unknown as SessionStreamEvent;
}
async function collect(events: SessionStreamEvent[], cursor = 0) {
  const result: EveStreamEvent[] = [];
  for await (const event of normalizeEveSessionStream(
    (async function* () {
      yield* events;
    })(),
    cursor,
  ))
    result.push(event);
  return result;
}
describe("Eve v27 transport normalization", () => {
  it("keeps every fact through settlement, including late output and incremental usage in the same commit", async () => {
    const events = await collect([
      fact("model.started", { runId: "model-1", modelId: "gpt-6-luna" }, 0),
      fact("delivery.settled", { outcome: "completed" }, 1, 0, false),
      fact(
        "content.completed",
        { kind: "result", phase: "reply", value: { answer: "saved" } },
        1,
        1,
        false,
      ),
      fact(
        "usage.recorded",
        {
          owner: { runId: "model-1" },
          usage: {
            inputTokens: 10,
            outputTokens: 5,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            costUsd: 0.01,
          },
        },
        1,
        2,
      ),
    ]);
    expect(events.map((e) => e.cursor)).toEqual([1024, 1025, 1026, 2048]);
    expect(events[1]!.boundary).toBeUndefined();
    expect(events[2]).toMatchObject({
      type: "result.completed",
      data: { result: { answer: "saved" } },
    });
    expect(events[3]).toMatchObject({
      type: "step.completed",
      boundary: "settled",
      data: {
        modelId: "gpt-6-luna",
        usage: { inputTokens: 10, costUsd: 0.01 },
      },
    });
  });
  it("replays a partial source line without duplicating processed facts or losing its boundary/model", async () => {
    const events = [
      fact(
        "model.started",
        { runId: "model-1", modelId: "gpt-6-luna" },
        4,
        0,
        false,
      ),
      fact("delivery.settled", { outcome: "awaiting-input" }, 4, 1, false),
      fact(
        "usage.recorded",
        { owner: { runId: "model-1" }, usage: { inputTokens: 7 } },
        4,
        2,
      ),
    ];
    const output = await collect(events, 4098);
    expect(eveSourceCursor(4098)).toEqual({ line: 4, offset: 2 });
    expect(output).toHaveLength(1);
    expect(output[0]).toMatchObject({
      cursor: 5120,
      boundary: "input",
      data: { modelId: "gpt-6-luna", usage: { inputTokens: 7 } },
    });
    expect(await collect(events, 5120)).toEqual([]);
  });
  it("maps interactions and tools into existing deterministic policy handling", async () => {
    const output = await collect([
      fact(
        "interaction.opened",
        { interactionId: "question-1", request: { prompt: "Approve?" } },
        0,
      ),
      fact("interaction.settled", { interactionId: "question-1" }, 1),
      fact(
        "call.requested",
        { capability: { kind: "tool", name: "unifapi_public_data" } },
        2,
      ),
      fact(
        "call.requested",
        { capability: { kind: "agent", name: "ungranted-agent" } },
        3,
      ),
    ]);
    expect(output[0]!.data?.requests).toEqual([
      {
        prompt: "Approve?",
        requestId: "question-1",
        interactionId: "question-1",
      },
    ]);
    expect(output[1]!.data?.resolutions).toEqual([{ requestId: "question-1" }]);
    expect(output.slice(2).map((e) => e.data?.actions)).toEqual([
      [{ kind: "tool-call", toolName: "unifapi.public_data" }],
      [{ kind: "tool-call", toolName: "ungranted-agent" }],
    ]);
  });
  it("does not promote reasoning or interrupted content to an answer", async () => {
    const output = await collect([
      fact(
        "content.completed",
        { kind: "text", phase: "thinking", value: "private" },
        0,
      ),
      fact(
        "content.completed",
        { kind: "text", phase: "reply", value: "partial", interrupted: true },
        1,
      ),
      fact(
        "content.completed",
        { kind: "text", phase: "reply", value: "final" },
        2,
      ),
    ]);
    expect(output.map((e) => e.type)).toEqual([
      "provider.content_observed",
      "provider.content_observed",
      "message.completed",
    ]);
    expect(output[2]!.data?.message).toBe("final");
  });
  it("refuses unavailable results and unsupported cursor positions rather than claiming success", async () => {
    await expect(
      collect([
        fact(
          "content.completed",
          { kind: "result", phase: "reply", valueRef: { withheld: true } },
          0,
        ),
      ]),
    ).rejects.toThrow("unavailable referenced content");
    await expect(
      collect([fact("turn.started", {}, 0, 1023, false)]),
    ).rejects.toThrow("Unsupported Eve source position");
    expect(() => eveSourceCursor(-1)).toThrow();
    expect(() => eveSourceCursor(2_147_483_648)).toThrow();
    const backwards = fact("delivery.settled", { outcome: "handled" }, 2);
    await expect(
      collect([{ ...backwards, meta: { ...backwards.meta, next: 1 } }]),
    ).rejects.toThrow("Invalid Eve source coverage");
  });
});
