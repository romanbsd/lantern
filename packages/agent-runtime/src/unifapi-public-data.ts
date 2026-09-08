import {
  estimateUnifapiSeoSerpCostMicros,
  UnifapiError,
  UnifapiSeoSerpClient,
  UnifapiSeoSerpRequestSchema,
  UnifapiSeoSerpResultSchema,
  type UnifapiSeoSerpResult,
} from "@lantern/adapters";
import { resolveSecret } from "@lantern/config";
import {
  BilledToolAuthorizationSchema,
  BilledToolCallSchema,
  IntegrationConnectionIdSchema,
  unifapiPublicDataTool,
} from "@lantern/contracts";
import { z } from "zod";
import { lanternInternalUrl } from "./memory-recall-authorization.js";

export const UnifapiPublicDataToolInputSchema =
  UnifapiSeoSerpRequestSchema.extend({
    connectionId: IntegrationConnectionIdSchema,
  }).strict();

export type UnifapiPublicDataToolInput = z.infer<
  typeof UnifapiPublicDataToolInputSchema
>;

export const UnifapiPublicDataToolResultSchema = z
  .object({
    serp: UnifapiSeoSerpResultSchema,
    evidenceIds: z.array(z.uuid()),
    observationIds: z.array(z.uuid()),
    skippedResultCount: z.int().nonnegative(),
  })
  .strict();

export type UnifapiPublicDataToolResult = z.infer<
  typeof UnifapiPublicDataToolResultSchema
>;

export async function runUnifapiPublicDataTool(input: {
  request: UnifapiPublicDataToolInput;
  sessionId: string;
  callId: string;
  lanternUrl?: string;
  environment?: NodeJS.ProcessEnv;
  internalFetch?: typeof fetch;
  providerFetch?: typeof fetch;
  signal?: AbortSignal;
}): Promise<UnifapiPublicDataToolResult> {
  const parsed = UnifapiPublicDataToolInputSchema.parse(input.request);
  const request = withoutConnectionId(parsed);
  const internalFetch = input.internalFetch ?? fetch;
  const base = input.lanternUrl ?? lanternInternalUrl(input.environment);
  const authorization = BilledToolAuthorizationSchema.parse(
    await postInternal(internalFetch, base, input.sessionId, "authorize", {
      callId: input.callId,
      toolId: unifapiPublicDataTool,
      connectionId: parsed.connectionId,
      request: { operation: "seo.serp", ...request },
      estimatedCostMicros: estimateUnifapiSeoSerpCostMicros(),
    }),
  );

  if (authorization.disposition === "replay") {
    const outcome = authorization.call.outcome;
    if (outcome?.kind !== "success") {
      throw new Error("UnifAPI replay lacks a successful persisted outcome");
    }
    const serp = UnifapiSeoSerpResultSchema.parse(outcome.result);
    return projectEvidence(
      internalFetch,
      base,
      input.sessionId,
      input.callId,
      serp,
    );
  }

  let apiKey: string;
  try {
    apiKey = resolveSecret(input.environment ?? process.env, {
      name: authorization.secretRef,
      maxBytes: 16_384,
    }).reveal();
  } catch (error) {
    await postInternal(internalFetch, base, input.sessionId, "complete", {
      callId: input.callId,
      toolId: unifapiPublicDataTool,
      outcome: { kind: "release", reasonCode: "provider_secret_unavailable" },
    });
    throw new Error("Authorized UnifAPI secret could not be resolved", {
      cause: error,
    });
  }

  await postInternal(internalFetch, base, input.sessionId, "dispatch", {
    callId: input.callId,
    toolId: unifapiPublicDataTool,
  });
  let result: UnifapiSeoSerpResult;
  try {
    result = await new UnifapiSeoSerpClient(
      apiKey,
      30_000,
      input.providerFetch,
    ).search(request, input.callId, input.signal);
  } catch (error) {
    if (error instanceof UnifapiError && error.definitive) {
      await postInternal(internalFetch, base, input.sessionId, "complete", {
        callId: input.callId,
        toolId: unifapiPublicDataTool,
        outcome: {
          kind: "failure",
          actualCostMicros: error.actualCostMicros,
          providerRequestId: error.providerRequestId,
          errorCode: error.code,
          errorMessage: error.message,
          retryable: error.retryable,
        },
      });
      throw error;
    }
    await markAmbiguous(
      internalFetch,
      base,
      input.sessionId,
      input.callId,
      "provider_transport_uncertain",
      error,
    );
    throw error;
  }

  let completed: z.infer<typeof BilledToolCallSchema>;
  try {
    completed = BilledToolCallSchema.parse(
      await postInternal(internalFetch, base, input.sessionId, "complete", {
        callId: input.callId,
        toolId: unifapiPublicDataTool,
        outcome: {
          kind: "success",
          actualCostMicros: String(result.creditsCharged * 1_000),
          providerRequestId: result.providerRequestId,
          result,
        },
      }).then((value) => envelopeCall(value)),
    );
  } catch (error) {
    await markAmbiguous(
      internalFetch,
      base,
      input.sessionId,
      input.callId,
      "settlement_transport_uncertain",
      error,
    );
    throw error;
  }
  if (completed.state !== "succeeded") {
    throw new Error(`UnifAPI billed call settled as ${completed.state}`);
  }
  return projectEvidence(
    internalFetch,
    base,
    input.sessionId,
    input.callId,
    result,
  );
}

function withoutConnectionId(
  input: UnifapiPublicDataToolInput,
): z.infer<typeof UnifapiSeoSerpRequestSchema> {
  return UnifapiSeoSerpRequestSchema.parse({
    query: input.query,
    ...(input.target === undefined ? {} : { target: input.target }),
    location: input.location,
    language: input.language,
    device: input.device,
    page: input.page,
    limit: input.limit,
  });
}

async function postInternal(
  fetchImplementation: typeof fetch,
  lanternUrl: string,
  sessionId: string,
  operation: "authorize" | "dispatch" | "complete" | "ambiguous",
  body: unknown,
): Promise<unknown> {
  const response = await fetchImplementation(
    `${lanternUrl.replace(/\/+$/, "")}/internal/billed-tools/${operation}`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-eve-session-id": sessionId,
      },
      body: JSON.stringify(body),
    },
  );
  if (!response.ok && !(operation === "ambiguous" && response.status === 409)) {
    const detail = (await response.text().catch(() => "")).trim().slice(0, 200);
    throw new Error(
      `Lantern billed-tool ${operation} failed with ${String(response.status)}${detail ? `: ${detail}` : ""}`,
    );
  }
  return response.json() as Promise<unknown>;
}

function envelopeCall(value: unknown): unknown {
  return z.object({ call: z.unknown() }).parse(value).call;
}

async function markAmbiguous(
  fetchImplementation: typeof fetch,
  lanternUrl: string,
  sessionId: string,
  callId: string,
  reasonCode: string,
  originalError: unknown,
): Promise<void> {
  try {
    await postInternal(
      fetchImplementation,
      lanternUrl,
      sessionId,
      "ambiguous",
      {
        callId,
        toolId: unifapiPublicDataTool,
        reasonCode,
      },
    );
  } catch (markError) {
    throw new AggregateError(
      [originalError, markError],
      "UnifAPI outcome and ambiguity persistence are uncertain",
      { cause: markError },
    );
  }
}

async function projectEvidence(
  fetchImplementation: typeof fetch,
  lanternUrl: string,
  sessionId: string,
  callId: string,
  serp: UnifapiSeoSerpResult,
): Promise<UnifapiPublicDataToolResult> {
  const response = await fetchImplementation(
    `${lanternUrl.replace(/\/+$/, "")}/internal/unifapi/serp-evidence`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-eve-session-id": sessionId,
      },
      body: JSON.stringify({ callId, toolId: unifapiPublicDataTool }),
    },
  );
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).trim().slice(0, 200);
    throw new Error(
      `Lantern UnifAPI evidence projection failed with ${String(response.status)}${detail ? `: ${detail}` : ""}`,
    );
  }
  const envelope = z
    .object({
      projection: UnifapiPublicDataToolResultSchema.omit({ serp: true }),
    })
    .parse(await response.json());
  return UnifapiPublicDataToolResultSchema.parse({
    serp,
    ...envelope.projection,
  });
}
