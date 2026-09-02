import { randomUUID } from "node:crypto";
import type { ProjectId } from "@lantern/contracts";

export interface OutputValidator<T> {
  parse(value: unknown): T;
}

export type ModelPrice = {
  inputMicrosPerMillionTokens: bigint;
  outputMicrosPerMillionTokens: bigint;
};

export type ModelBudgetReservation = {
  reservationId: string;
};

export interface ModelBudgetPort {
  reserve(input: {
    projectId: ProjectId;
    agentRunId: string;
    experimentId?: string;
    model: string;
    estimatedCostMicros: string;
    idempotencyKey: string;
  }): Promise<ModelBudgetReservation>;
  settle(
    projectId: ProjectId,
    reservationId: string,
    actualCostMicros: string,
  ): Promise<void>;
  release(projectId: ProjectId, reservationId: string): Promise<void>;
}

export interface ModelExecutionGuard {
  assertAllowed(projectId: ProjectId): Promise<void>;
}

export interface ResponsesClient {
  responses: {
    create(input: {
      model: string;
      instructions: string;
      input: string;
      max_output_tokens: number;
      store: false;
      metadata: Record<string, string>;
      text: {
        format: {
          type: "json_schema";
          name: string;
          strict: true;
          schema: Record<string, unknown>;
        };
      };
    }): Promise<{
      id: string;
      status?: string;
      output_text: string;
      usage?: { input_tokens: number; output_tokens: number } | null;
    }>;
  };
}

export type StructuredModelRequest<T> = {
  projectId: ProjectId;
  agentRunId: string;
  experimentId?: string;
  idempotencyKey: string;
  schemaName: string;
  jsonSchema: Record<string, unknown>;
  outputSchema: OutputValidator<T>;
  instructions: string;
  input: string;
  maxOutputTokens: number;
};

export type StructuredModelResult<T> = {
  responseId: string;
  value: T;
  inputTokens: number;
  outputTokens: number;
  actualCostMicros: string;
};

function estimatedTokens(text: string): bigint {
  return BigInt(Math.max(1, Math.ceil(text.length / 4)));
}

function tokenCostMicros(
  inputTokens: bigint,
  outputTokens: bigint,
  price: ModelPrice,
): bigint {
  const numerator =
    inputTokens * price.inputMicrosPerMillionTokens +
    outputTokens * price.outputMicrosPerMillionTokens;
  return (numerator + 999_999n) / 1_000_000n;
}

export class StructuredModelExecutor {
  constructor(
    private readonly dependencies: {
      client: ResponsesClient;
      budget: ModelBudgetPort;
      guard: ModelExecutionGuard;
      model: string;
      price: ModelPrice;
    },
  ) {}

  async execute<T>(
    request: StructuredModelRequest<T>,
  ): Promise<StructuredModelResult<T>> {
    await this.dependencies.guard.assertAllowed(request.projectId);
    const estimatedInput = estimatedTokens(
      `${request.instructions}\n${request.input}`,
    );
    const estimatedCost = tokenCostMicros(
      estimatedInput,
      BigInt(request.maxOutputTokens),
      this.dependencies.price,
    );
    const reservation = await this.dependencies.budget.reserve({
      projectId: request.projectId,
      agentRunId: request.agentRunId,
      ...(request.experimentId === undefined
        ? {}
        : { experimentId: request.experimentId }),
      model: this.dependencies.model,
      estimatedCostMicros: estimatedCost.toString(),
      idempotencyKey: request.idempotencyKey,
    });

    try {
      const response = await this.dependencies.client.responses.create({
        model: this.dependencies.model,
        instructions: request.instructions,
        input: request.input,
        max_output_tokens: request.maxOutputTokens,
        store: false,
        metadata: {
          lantern_project_id: request.projectId,
          lantern_request_id: randomUUID(),
        },
        text: {
          format: {
            type: "json_schema",
            name: request.schemaName,
            strict: true,
            schema: request.jsonSchema,
          },
        },
      });
      if (response.status && response.status !== "completed") {
        throw new Error(`OpenAI response did not complete: ${response.status}`);
      }
      const value = request.outputSchema.parse(
        JSON.parse(response.output_text),
      );
      const inputTokens = response.usage?.input_tokens ?? 0;
      const outputTokens = response.usage?.output_tokens ?? 0;
      const actualCost = tokenCostMicros(
        BigInt(inputTokens),
        BigInt(outputTokens),
        this.dependencies.price,
      );
      await this.dependencies.budget.settle(
        request.projectId,
        reservation.reservationId,
        actualCost.toString(),
      );
      return {
        responseId: response.id,
        value,
        inputTokens,
        outputTokens,
        actualCostMicros: actualCost.toString(),
      };
    } catch (error) {
      // Free the estimate so a failed attempt does not hold budget. A later
      // retry of the same idempotency key reuses this reservation and settles
      // it, which the budget store permits for released reservations.
      // Known limitation: if the provider actually completed but settlement
      // failed, the spend is not recorded (no provider-side idempotency), so a
      // retry may spend twice at the provider.
      await this.dependencies.budget.release(
        request.projectId,
        reservation.reservationId,
      );
      throw error;
    }
  }
}
