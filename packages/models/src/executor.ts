import type { ApplicationId } from "@lantern/contracts";
import {
  addTelemetryCounter,
  normalizeError,
  recordTelemetryHistogram,
  withTelemetrySpan,
  type LanternLogger,
} from "@lantern/observability";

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
    applicationId: ApplicationId;
    agentRunId: string;
    experimentId?: string;
    model: string;
    estimatedCostMicros: string;
    idempotencyKey: string;
  }): Promise<ModelBudgetReservation>;
  settle(
    applicationId: ApplicationId,
    reservationId: string,
    actualCostMicros: string,
  ): Promise<void>;
  release(applicationId: ApplicationId, reservationId: string): Promise<void>;
}

export interface ModelExecutionGuard {
  assertAllowed(applicationId: ApplicationId): Promise<void>;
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
  applicationId: ApplicationId;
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
      logger?: LanternLogger;
    },
  ) {}

  async execute<T>(
    request: StructuredModelRequest<T>,
  ): Promise<StructuredModelResult<T>> {
    return withTelemetrySpan(
      "lantern.model.execute",
      { "gen_ai.request.model": this.dependencies.model },
      () => this.executeRequest(request),
    );
  }

  private async executeRequest<T>(
    request: StructuredModelRequest<T>,
  ): Promise<StructuredModelResult<T>> {
    const startedAt = process.hrtime.bigint();
    await this.dependencies.guard.assertAllowed(request.applicationId);
    const estimatedInput = estimatedTokens(
      `${request.instructions}\n${request.input}`,
    );
    const estimatedCost = tokenCostMicros(
      estimatedInput,
      BigInt(request.maxOutputTokens),
      this.dependencies.price,
    );
    const reservation = await this.dependencies.budget.reserve({
      applicationId: request.applicationId,
      agentRunId: request.agentRunId,
      ...(request.experimentId === undefined
        ? {}
        : { experimentId: request.experimentId }),
      model: this.dependencies.model,
      estimatedCostMicros: estimatedCost.toString(),
      idempotencyKey: request.idempotencyKey,
    });
    this.dependencies.logger?.info(
      {
        eventType: "model.budget_reserved",
        applicationId: request.applicationId,
        runId: request.agentRunId,
        model: this.dependencies.model,
        estimatedCostMicros: estimatedCost.toString(),
        reservationId: reservation.reservationId,
      },
      "Reserved model execution budget",
    );

    try {
      this.dependencies.logger?.info(
        {
          eventType: "model.request.started",
          applicationId: request.applicationId,
          runId: request.agentRunId,
          model: this.dependencies.model,
        },
        "OpenAI model request started",
      );
      const response = await this.dependencies.client.responses.create({
        model: this.dependencies.model,
        instructions: request.instructions,
        input: request.input,
        max_output_tokens: request.maxOutputTokens,
        store: false,
        metadata: {
          lantern_application_id: request.applicationId,
          lantern_request_id: request.agentRunId,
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
      const usageEstimated = response.usage == null;
      const inputTokens =
        response.usage?.input_tokens ?? Number(estimatedInput);
      const outputTokens =
        response.usage?.output_tokens ?? request.maxOutputTokens;
      const actualCost = tokenCostMicros(
        BigInt(inputTokens),
        BigInt(outputTokens),
        this.dependencies.price,
      );
      await this.dependencies.budget.settle(
        request.applicationId,
        reservation.reservationId,
        actualCost.toString(),
      );
      this.dependencies.logger?.info(
        {
          eventType: "model.request.completed",
          applicationId: request.applicationId,
          runId: request.agentRunId,
          model: this.dependencies.model,
          responseId: response.id,
          inputTokens,
          outputTokens,
          usageEstimated,
          actualCostMicros: actualCost.toString(),
        },
        "OpenAI model request completed",
      );
      addTelemetryCounter("lantern_model_requests_total", 1, {
        model: this.dependencies.model,
        outcome: "completed",
      });
      recordTelemetryHistogram(
        "lantern_model_request_duration_milliseconds",
        Number(process.hrtime.bigint() - startedAt) / 1e6,
        { model: this.dependencies.model, outcome: "completed" },
      );
      recordTelemetryHistogram(
        "lantern_model_cost_micros",
        Number(actualCost),
        { model: this.dependencies.model },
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
      try {
        await this.dependencies.budget.release(
          request.applicationId,
          reservation.reservationId,
        );
      } catch (releaseError) {
        this.dependencies.logger?.error(
          {
            err: normalizeError(releaseError),
            originalError: normalizeError(error),
            eventType: "model.budget_release_failed",
            applicationId: request.applicationId,
            runId: request.agentRunId,
            model: this.dependencies.model,
            reservationId: reservation.reservationId,
          },
          "Model request and budget release both failed",
        );
        throw new AggregateError(
          [normalizeError(error), normalizeError(releaseError)],
          "Model request failed and its budget reservation could not be released",
          { cause: releaseError },
        );
      }
      this.dependencies.logger?.error(
        {
          err: normalizeError(error),
          eventType: "model.request.failed",
          applicationId: request.applicationId,
          runId: request.agentRunId,
          model: this.dependencies.model,
          reservationId: reservation.reservationId,
        },
        "OpenAI model request failed; budget reservation released",
      );
      addTelemetryCounter("lantern_model_requests_total", 1, {
        model: this.dependencies.model,
        outcome: "failed",
      });
      recordTelemetryHistogram(
        "lantern_model_request_duration_milliseconds",
        Number(process.hrtime.bigint() - startedAt) / 1e6,
        { model: this.dependencies.model, outcome: "failed" },
      );
      throw error;
    }
  }
}
