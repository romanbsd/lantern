import { afterEach, expect, it, vi } from "vitest";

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
      toolResults: unknown[];
    }) => Promise<unknown>;
  }
).model;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

it("checkpoints and returns a structured result only for the initial turn", async () => {
  vi.stubEnv("LANTERN_EVE_FIXTURE_STRUCTURED_RESULT", "1");
  const first = {
    lastUserMessage: "strategy",
    userMessageCount: 1,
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
      lastUserMessage: "strategy",
      userMessageCount: 1,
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
    toolResults: [],
  };
  await expect(model(first)).resolves.toEqual({
    toolCalls: [{ name: "restart_checkpoint", input: {} }],
  });
  await expect(model({ ...first, toolResults: [{}] })).resolves.toBe(
    "Lantern restart fixture completed",
  );
});
