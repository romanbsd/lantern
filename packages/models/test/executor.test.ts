import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { ApplicationId } from "@lantern/contracts";
import {
  createOpenAIClientFromEnvironment,
  StructuredModelExecutor,
  type ModelBudgetPort,
  type ModelExecutionGuard,
  type ResponsesClient,
} from "../src/index.js";

const applicationId = "11111111-1111-4111-8111-111111111111" as ApplicationId;
const outputSchema = z
  .object({ decision: z.enum(["stop", "continue", "scale"]) })
  .strict();
const request = {
  applicationId,
  agentRunId: "22222222-2222-4222-8222-222222222222",
  idempotencyKey: "model-execution-0000001",
  schemaName: "experiment_decision",
  jsonSchema: {
    type: "object",
    properties: {
      decision: { type: "string", enum: ["stop", "continue", "scale"] },
    },
    required: ["decision"],
    additionalProperties: false,
  },
  outputSchema,
  instructions: "Choose a decision from supplied evidence.",
  input: "Evidence says the result is inconclusive.",
  maxOutputTokens: 100,
};

function harness(
  overrides: {
    responseText?: string;
    allowed?: boolean;
    settleError?: Error;
    releaseError?: Error;
    omitUsage?: boolean;
  } = {},
) {
  const events: string[] = [];
  const client: ResponsesClient = {
    responses: {
      create: async (input) => {
        events.push(`call:${String(input.store)}:${input.text.format.type}`);
        return {
          id: "resp_test",
          status: "completed",
          output_text: overrides.responseText ?? '{"decision":"continue"}',
          usage: overrides.omitUsage
            ? undefined
            : { input_tokens: 1_000_000, output_tokens: 500_000 },
        };
      },
    },
  };
  const budget: ModelBudgetPort = {
    reserve: async ({ estimatedCostMicros }) => {
      events.push(`reserve:${estimatedCostMicros}`);
      return { reservationId: "reservation-1" };
    },
    settle: async (_applicationId, _reservationId, cost) => {
      events.push(`settle:${cost}`);
      if (overrides.settleError) throw overrides.settleError;
    },
    release: async () => {
      events.push("release");
      if (overrides.releaseError) throw overrides.releaseError;
    },
  };
  const guard: ModelExecutionGuard = {
    assertAllowed: async () => {
      events.push("guard");
      if (overrides.allowed === false)
        throw new Error("model kill switch disabled");
    },
  };
  return {
    events,
    executor: new StructuredModelExecutor({
      client,
      budget,
      guard,
      model: "configured-model",
      price: {
        inputMicrosPerMillionTokens: 2_000_000n,
        outputMicrosPerMillionTokens: 8_000_000n,
      },
    }),
  };
}

describe("StructuredModelExecutor", () => {
  it("guards and reserves before the call, disables storage, and settles actual usage", async () => {
    const { executor, events } = harness();
    await expect(executor.execute(request)).resolves.toMatchObject({
      value: { decision: "continue" },
      actualCostMicros: "6000000",
    });
    expect(events[0]).toBe("guard");
    expect(events[1]).toMatch(/^reserve:/);
    expect(events[2]).toBe("call:false:json_schema");
    expect(events[3]).toBe("settle:6000000");
  });

  it("does not reserve or call when the application kill switch is disabled", async () => {
    const { executor, events } = harness({ allowed: false });
    await expect(executor.execute(request)).rejects.toThrow(/kill switch/);
    expect(events).toEqual(["guard"]);
  });

  it("settles the conservative estimate when the provider omits usage", async () => {
    const { executor, events } = harness({ omitUsage: true });
    const result = await executor.execute(request);
    expect(BigInt(result.actualCostMicros)).toBeGreaterThan(0n);
    expect(events.at(-1)).toBe(`settle:${result.actualCostMicros}`);
  });

  it("releases the reservation when structured output fails validation", async () => {
    const { executor, events } = harness({
      responseText: '{"decision":"invent"}',
    });
    await expect(executor.execute(request)).rejects.toBeInstanceOf(z.ZodError);
    expect(events.at(-1)).toBe("release");
    expect(events.some((event) => event.startsWith("settle:"))).toBe(false);
  });

  it("releases the reservation when settlement fails after the provider completed", async () => {
    const { executor, events } = harness({
      settleError: new Error("ledger offline"),
    });
    await expect(executor.execute(request)).rejects.toThrow("ledger offline");
    expect(events.some((event) => event.startsWith("settle:"))).toBe(true);
    expect(events.at(-1)).toBe("release");
  });

  it("preserves both the model and release failures", async () => {
    const { executor } = harness({
      responseText: '{"decision":"invalid"}',
      releaseError: new Error("ledger unavailable"),
    });
    const failure = await executor
      .execute(request)
      .catch((error: unknown) =>
        error instanceof AggregateError ? error : null,
      );
    expect(failure).toBeInstanceOf(AggregateError);
    const errors = (failure?.errors ?? []) as readonly unknown[];
    expect(errors.map((error) => (error as Error).message)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Invalid option"),
        "ledger unavailable",
      ]),
    );
  });
});

describe("createOpenAIClientFromEnvironment", () => {
  it("requires OPENAI_API_KEY and takes it from the process environment", () => {
    const previous = process.env.OPENAI_API_KEY;
    try {
      delete process.env.OPENAI_API_KEY;
      expect(() => createOpenAIClientFromEnvironment()).toThrow(
        "OPENAI_API_KEY is required in the process environment",
      );

      process.env.OPENAI_API_KEY = "test-key-not-used-for-a-network-call";
      expect(createOpenAIClientFromEnvironment()).toBeDefined();
    } finally {
      if (previous === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = previous;
    }
  });
});
