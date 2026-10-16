import { afterEach, expect, it, vi } from "vitest";
import type * as EveEvals from "eve/evals";

const waitForRelease = vi.hoisted(() =>
  vi.fn(async () => "Lantern restart fixture completed"),
);
vi.mock("eve", () => ({ defineAgent: (config: unknown) => config }));
vi.mock("eve/evals", () => ({ mockModel: (model: unknown) => model }));
vi.mock("../../apps/eve-host-fixture/agent/restart-state.js", () => ({
  waitForFixtureRelease: waitForRelease,
}));
import agent from "../../apps/eve-host-fixture/agent/agent.js";

const model = (
  agent as unknown as {
    model: (context: {
      lastUserMessage: string;
      userMessageCount: number;
      userMessages: readonly string[];
      toolResults: unknown[];
    }) => Promise<unknown>;
  }
).model;
const taskMessage = JSON.stringify({ task: { fixtureCheckpoint: true } });
const initialMessages = ["Lantern client-context instructions", taskMessage];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it("checkpoints and returns a structured result only for the initial turn", async () => {
  vi.stubEnv("LANTERN_EVE_FIXTURE_STRUCTURED_RESULT", "1");
  const first = {
    lastUserMessage: taskMessage,
    userMessageCount: 2,
    userMessages: initialMessages,
    toolResults: [],
  };
  await expect(model(first)).resolves.toEqual({
    toolCalls: [{ name: "memory_recall", input: {} }],
  });
  expect(waitForRelease).not.toHaveBeenCalled();
  await expect(model({ ...first, toolResults: [{}] })).resolves.toMatchObject({
    toolCalls: [
      {
        name: "eve__reply",
        input: { summary: "Lantern restart fixture completed" },
      },
    ],
  });
  expect(waitForRelease).toHaveBeenCalledTimes(1);
});

it.each([{ toolResults: [] }, { toolResults: [{}] }])(
  "answers later continuity turns without another checkpoint: %j",
  async ({ toolResults }) => {
    vi.stubEnv("LANTERN_EVE_FIXTURE_STRUCTURED_RESULT", "1");
    await expect(
      model({
        lastUserMessage: "continuity",
        userMessageCount: 2,
        userMessages: [...initialMessages, "continuity"],
        toolResults,
      }),
    ).resolves.toBe("Lantern fixture turn 2: continuity");
    expect(waitForRelease).not.toHaveBeenCalled();
  },
);

it("uses the release result as the structured summary", async () => {
  vi.stubEnv("LANTERN_EVE_FIXTURE_STRUCTURED_RESULT", "1");
  waitForRelease.mockResolvedValueOnce("independent release result");
  await expect(
    model({
      lastUserMessage: taskMessage,
      userMessageCount: 2,
      userMessages: initialMessages,
      toolResults: [{}],
    }),
  ).resolves.toMatchObject({
    toolCalls: [
      { name: "eve__reply", input: { summary: "independent release result" } },
    ],
  });
});

it("retains the legacy restart checkpoint when structured mode is off", async () => {
  vi.stubEnv("LANTERN_EVE_FIXTURE_STRUCTURED_RESULT", "0");
  const first = {
    lastUserMessage: "restart-checkpoint",
    userMessageCount: 1,
    userMessages: ["restart-checkpoint"],
    toolResults: [],
  };
  await expect(model(first)).resolves.toEqual({
    toolCalls: [{ name: "restart_checkpoint", input: {} }],
  });
  await expect(model({ ...first, toolResults: [{}] })).resolves.toBe(
    "Lantern restart fixture completed",
  );
});

it("uses real Eve mock normalization with client-context user-role scaffolding", async () => {
  vi.stubEnv("LANTERN_EVE_FIXTURE_STRUCTURED_RESULT", "1");
  const { mockModel } = await vi.importActual<typeof EveEvals>("eve/evals");
  const provider = mockModel(async (request) => {
    expect(request.userMessageCount).toBe(2);
    return (await model({
      ...request,
      lastUserMessage: request.lastUserMessage ?? "",
      toolResults: [...request.toolResults],
    })) as {
      toolCalls: { name: string; input: object }[];
    };
  }) as unknown as { doGenerate(options: unknown): Promise<unknown> };
  await expect(
    provider.doGenerate({
      prompt: initialMessages.map((text) => ({
        role: "user",
        content: [{ type: "text", text }],
      })),
    }),
  ).resolves.toMatchObject({
    content: [{ type: "tool-call", toolName: "memory_recall" }],
  });
  await expect(
    provider.doGenerate({
      prompt: [
        ...initialMessages.map((text) => ({
          role: "user",
          content: [{ type: "text", text }],
        })),
        {
          role: "assistant",
          content: [
            {
              type: "tool-call",
              toolCallId: "checkpoint",
              toolName: "memory_recall",
              input: {},
            },
          ],
        },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: "checkpoint",
              toolName: "memory_recall",
              output: {
                type: "text",
                value: "fixture side effect checkpointed",
              },
            },
          ],
        },
      ],
    }),
  ).resolves.toMatchObject({
    content: [
      {
        type: "tool-call",
        toolName: "eve__reply",
        input: expect.stringContaining(
          '"summary":"Lantern restart fixture completed"',
        ),
      },
    ],
  });
  expect(waitForRelease).toHaveBeenCalledTimes(1);
});

it("does not checkpoint repeated fixture intent in a later turn", async () => {
  vi.stubEnv("LANTERN_EVE_FIXTURE_STRUCTURED_RESULT", "1");
  await expect(
    model({
      lastUserMessage: taskMessage,
      userMessageCount: 3,
      userMessages: [...initialMessages, taskMessage],
      toolResults: [],
    }),
  ).resolves.toBe(`Lantern fixture turn 3: ${taskMessage}`);
  expect(waitForRelease).not.toHaveBeenCalled();
});
