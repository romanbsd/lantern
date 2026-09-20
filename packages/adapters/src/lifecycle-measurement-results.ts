import {
  LifecycleMeasurementProviderResultEnvelopeSchema,
  type LifecycleMeasurementProviderResultEnvelope,
} from "@lantern/contracts";
import type { LanternLogger } from "@lantern/observability";
import { z } from "zod";

/**
 * Pinned reader for one measurement period of a provider-side experiment.
 *
 * Lantern does not compute significance and does not parse a provider's export
 * schema, so this port reads the aggregate the provider already calculated for
 * the period it is asked about and normalizes only the envelope around it. The
 * period is part of the request and echoed in the response: a provider that
 * answers for another period, another experiment, or another conversion window
 * is refused rather than re-labeled, because a readout's windows are graded
 * against the plan revision that precommitted them.
 *
 * The response is graded against the contract's envelope schema before
 * anything is kept, and the graded projection is what the readout cites as its
 * export: an unvaried copy of the provider's own bytes would put free-form
 * provider strings — a reference among them — into durable evidence. The body
 * is read incrementally and bounded here rather than downstream, where the
 * evidence store's content limit would fail an otherwise valid result only
 * after the whole payload had been buffered.
 */

/**
 * Bound on the provider response this reader accepts. The envelope it parses
 * out becomes the export evidence record a readout cites, and evidence content
 * is capped at 32 KiB of canonical JSON — escaping can roughly double a string
 * body, so the reader refuses anything that could not be stored as evidence
 * rather than reading a payload the admission would then reject.
 */
export const LIFECYCLE_MEASUREMENT_RESULTS_MAX_BODY_BYTES = 12 * 1_024;

export const lifecycleMeasurementResultsCredentialSchema = z
  .object({
    baseUrl: z.url().refine((value) => {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        url.username === "" &&
        url.password === "" &&
        url.search === "" &&
        url.hash === ""
      );
    }, "baseUrl must be a credential-free HTTPS URL without query or fragment"),
    apiKey: z.string().trim().min(8).max(500),
  })
  .strict();
export type LifecycleMeasurementResultsCredential = z.infer<
  typeof lifecycleMeasurementResultsCredentialSchema
>;

export class LifecycleMeasurementResultsCredentialError extends Error {
  override readonly name = "LifecycleMeasurementResultsCredentialError";
}

export function parseLifecycleMeasurementResultsCredential(
  raw: string,
): LifecycleMeasurementResultsCredential {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new LifecycleMeasurementResultsCredentialError(
      "Lifecycle measurement provider credential is not valid JSON",
      { cause: error },
    );
  }
  const credential =
    lifecycleMeasurementResultsCredentialSchema.safeParse(parsed);
  if (!credential.success) {
    throw new LifecycleMeasurementResultsCredentialError(
      "Lifecycle measurement provider credential must provide baseUrl and apiKey",
    );
  }
  return credential.data;
}

export type LifecycleMeasurementResultsErrorKind =
  | "rate_limited"
  | "server_error"
  | "unauthorized"
  | "invalid_request"
  | "not_found"
  | "timeout"
  | "network"
  | "invalid_response";

export class LifecycleMeasurementResultsError extends Error {
  override readonly name = "LifecycleMeasurementResultsError";

  constructor(
    message: string,
    readonly kind: LifecycleMeasurementResultsErrorKind,
    readonly retryable: boolean,
    readonly status?: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/**
 * One measurement period of one provider experiment, and the configuration the
 * read is for. `experiment` is the provider-side identity the connection
 * declares; everything else is the plan's own declared configuration, sent so
 * the provider can answer for the precommitted period and for the measurement
 * the plan precommitted rather than for whatever it would default to, and so
 * the answer can state what it computed for and be refused if that is not what
 * was asked.
 *
 * The assignment the arms were drawn from is deliberately not among the fields
 * sent. That identity is the provider's own record of the configuration it
 * randomized under, and an identity this call hands over is one the answer can
 * only echo: a provider aggregating arms a different seed, rule version, or arm
 * mapping produced would state the requested identity over the other
 * assignment's counts, and the plan's own precommitment would be the only thing
 * the comparison ever read. The read names the plan revision that precommits
 * the assignment instead, and the answer states the assignment it aggregated
 * under, which the caller holds to that precommitment.
 */
export type LifecycleMeasurementResultsRequest = {
  experiment: string;
  planKey: string;
  planRevision: number;
  planRevisionSha256: string;
  primaryMetricKey: string;
  guardrailMetricKeys: readonly string[];
  confidenceLevel: number;
  eligiblePopulationSha256: string;
  assignedUnit: string;
  assignmentMethod: string;
  allocation: {
    treatmentPercent: number;
    holdoutPercent: number;
  };
  exposureWindowStart: string;
  exposureWindowEnd: string;
  conversionWindowEnd: string;
};

export type LifecycleMeasurementResultsPortInput = {
  request: LifecycleMeasurementResultsRequest;
  signal: AbortSignal;
};

export type LifecycleMeasurementResultsRead = {
  /**
   * The validated response envelope, and the only thing a read answers with:
   * the aggregate is a field of it rather than a second value a reader could
   * disagree with itself about. It is graded by the contract's schema before
   * anything downstream sees it, and the caller projects the experiment
   * reference in it to a digest before anything durable is written.
   */
  payload: LifecycleMeasurementProviderResultEnvelope;
};

export interface LifecycleMeasurementResultsPort {
  read(
    input: LifecycleMeasurementResultsPortInput,
  ): Promise<LifecycleMeasurementResultsRead>;
}

/**
 * One pinned connection's reader: the credential belongs to the connection the
 * worker resolved it for, so it is fixed at construction rather than passed
 * with every read.
 */
export class HttpLifecycleMeasurementResultsClient implements LifecycleMeasurementResultsPort {
  constructor(
    private readonly credential: LifecycleMeasurementResultsCredential,
    private readonly timeoutMs: number,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly logger?: LanternLogger,
  ) {}

  async read(
    input: LifecycleMeasurementResultsPortInput,
  ): Promise<LifecycleMeasurementResultsRead> {
    const url = new URL(
      "api/v1/measurement-aggregates",
      ensureTrailingSlash(this.credential.baseUrl),
    );
    url.searchParams.set("experiment", input.request.experiment);
    url.searchParams.set("planKey", input.request.planKey);
    url.searchParams.set("planRevision", String(input.request.planRevision));
    url.searchParams.set(
      "planRevisionSha256",
      input.request.planRevisionSha256,
    );
    url.searchParams.set("primaryMetricKey", input.request.primaryMetricKey);
    url.searchParams.set(
      "eligiblePopulationSha256",
      input.request.eligiblePopulationSha256,
    );
    url.searchParams.set("assignedUnit", input.request.assignedUnit);
    url.searchParams.set("assignmentMethod", input.request.assignmentMethod);
    url.searchParams.set("periodStart", input.request.exposureWindowStart);
    url.searchParams.set("periodEnd", input.request.exposureWindowEnd);
    url.searchParams.set(
      "conversionWindowEnd",
      input.request.conversionWindowEnd,
    );
    // The deadline covers the whole exchange, not only the headers: a provider
    // that accepts the connection and then never finishes the body has not
    // answered the read, and the same instant that bounds dispatch bounds the
    // body the readout is taken from.
    const timeout = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      timeout.abort();
    }, this.timeoutMs);
    const onAbort = () => timeout.abort();
    input.signal.addEventListener("abort", onAbort, { once: true });
    try {
      const response = await this.dispatch(url, input, timeout.signal);
      const body = await readBoundedBody(response, {
        request: timeout.signal,
        cancellation: input.signal,
        timedOut: () => timedOut,
      });
      const payload = assertAggregateResponse(body, input.request);
      this.logger?.info(
        {
          eventType: "adapter.lifecycle_measurement.aggregate_read",
          // The experiment reference is not written to the log store, and
          // neither is a digest of it: the plan revision and connection a read
          // was made for are what a line is correlated by, and the reference is
          // caller configuration the connection row already holds.
          planKey: input.request.planKey,
          planRevision: input.request.planRevision,
          providerSnapshotId: payload.aggregate.providerSnapshotId,
          status: payload.aggregate.status,
        },
        "Lifecycle measurement aggregate read",
      );
      return { payload };
    } finally {
      clearTimeout(timer);
      input.signal.removeEventListener("abort", onAbort);
    }
  }

  private async dispatch(
    url: URL,
    input: LifecycleMeasurementResultsPortInput,
    signal: AbortSignal,
  ): Promise<Response> {
    if (input.signal.aborted) {
      throw new LifecycleMeasurementResultsError(
        "Lifecycle measurement read was cancelled before dispatch",
        "timeout",
        false,
      );
    }
    try {
      return await this.fetchImplementation(url, {
        method: "GET",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${this.credential.apiKey}`,
        },
        redirect: "error",
        signal,
      });
    } catch (error) {
      if (
        error instanceof Error &&
        (error.name === "AbortError" || error.name === "TimeoutError")
      ) {
        throw new LifecycleMeasurementResultsError(
          isAborted(input.signal)
            ? "Lifecycle measurement read was cancelled during dispatch"
            : "Lifecycle measurement read timed out",
          "timeout",
          !isAborted(input.signal),
          undefined,
          { cause: error },
        );
      }
      throw new LifecycleMeasurementResultsError(
        "Lifecycle measurement provider request failed before a response was read",
        "network",
        true,
        undefined,
        { cause: error },
      );
    }
  }
}

/**
 * Status classes are mapped to whether a retry can help, never to a verdict: a
 * provider that is briefly unavailable and one that refuses the credential both
 * leave the measurement unread, and neither is evidence about the experiment.
 */
export function classifyLifecycleMeasurementResultsStatus(
  status: number,
): LifecycleMeasurementResultsError {
  if (status === 401 || status === 403) {
    return new LifecycleMeasurementResultsError(
      "Lifecycle measurement provider refused the connection credential",
      "unauthorized",
      false,
      status,
    );
  }
  if (status === 404) {
    return new LifecycleMeasurementResultsError(
      "Lifecycle measurement provider has no aggregate for this experiment and period",
      "not_found",
      false,
      status,
    );
  }
  if (status === 408 || status === 425) {
    // The provider asked for the read to be tried again — a request that timed
    // out at its end, or one it refused as too early to replay. Neither is a
    // verdict about the experiment, so it is retried rather than failed.
    return new LifecycleMeasurementResultsError(
      `Lifecycle measurement provider is temporarily unavailable (status ${String(status)})`,
      "server_error",
      true,
      status,
    );
  }
  if (status === 429) {
    return new LifecycleMeasurementResultsError(
      "Lifecycle measurement provider rate limited the read",
      "rate_limited",
      true,
      status,
    );
  }
  if (status >= 500) {
    return new LifecycleMeasurementResultsError(
      "Lifecycle measurement provider failed the read",
      "server_error",
      true,
      status,
    );
  }
  return new LifecycleMeasurementResultsError(
    `Lifecycle measurement provider refused the read with status ${String(status)}`,
    "invalid_request",
    false,
    status,
  );
}

/** The signals and deadline that govern one response body, read while it arrives. */
type LifecycleMeasurementBodyGuard = {
  /** Aborted by the deadline or by the caller's cancellation. */
  request: AbortSignal;
  /** The caller's own cancellation signal, when it has one. */
  cancellation: AbortSignal;
  /** True once the deadline itself fired. */
  timedOut: () => boolean;
};

/**
 * Read the body as it arrives rather than buffering it first. The cap has to
 * cancel the stream the moment a chunk would cross it, and the deadline and the
 * caller's cancellation have to keep ending the read after the headers are in:
 * `response.text()` would do neither, so a provider that dribbles an oversized
 * body or stalls mid-body would hold the read open and be read in full before
 * either limit could be applied.
 */
async function readBoundedBody(
  response: Response,
  guard: LifecycleMeasurementBodyGuard,
): Promise<string> {
  // Every exit that refuses the response outright still has to end its body:
  // the caller is about to stop reading, and a stream left open holds the
  // connection the pool handed out until it is cancelled or the process ends.
  if (!response.ok) {
    await discardBody(response);
    throw classifyLifecycleMeasurementResultsStatus(response.status);
  }
  const declared = response.headers.get("content-length");
  if (declared !== null) {
    const bytes = Number(declared);
    if (
      Number.isFinite(bytes) &&
      bytes > LIFECYCLE_MEASUREMENT_RESULTS_MAX_BODY_BYTES
    ) {
      await discardBody(response);
      throw bodyTooLarge(response.status);
    }
  }
  const body = response.body;
  if (body === null) {
    return "";
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await readChunk(reader, guard.request);
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > LIFECYCLE_MEASUREMENT_RESULTS_MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw bodyTooLarge(response.status);
      }
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    if (error instanceof LifecycleMeasurementResultsError) {
      throw error;
    }
    if (guard.cancellation.aborted) {
      throw new LifecycleMeasurementResultsError(
        "Lifecycle measurement read was cancelled while its response was being read",
        "timeout",
        false,
        undefined,
        { cause: error },
      );
    }
    if (guard.timedOut()) {
      throw new LifecycleMeasurementResultsError(
        "Lifecycle measurement read timed out while its response was being read",
        "timeout",
        true,
        undefined,
        { cause: error },
      );
    }
    throw new LifecycleMeasurementResultsError(
      "Lifecycle measurement provider response could not be read",
      "network",
      true,
      response.status,
      { cause: error },
    );
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

function bodyTooLarge(status: number): LifecycleMeasurementResultsError {
  return new LifecycleMeasurementResultsError(
    "Lifecycle measurement provider response is larger than one readout may retain",
    "invalid_response",
    false,
    status,
  );
}

/**
 * Ends a response body this read is refusing, so the connection it arrived on
 * is released rather than left open for a body no one will consume.
 */
async function discardBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined);
}

/**
 * One chunk, raced against the deadline. `fetch` errors the body stream itself
 * when the signal it was called with aborts, but the reader does not rely on
 * that: a body reached through a stream the signal never touches would
 * otherwise be read to completion after the read had already run out of time.
 */
async function readChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<
  Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]>>
> {
  if (signal.aborted) {
    throw abortReason(signal);
  }
  return await new Promise((resolve, reject) => {
    const onAbort = () => {
      reject(abortReason(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    reader.read().then(
      (result) => {
        signal.removeEventListener("abort", onAbort);
        resolve(result);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error("The lifecycle measurement read was aborted");
}

/**
 * The response has to answer for the period the plan precommitted. A provider
 * that returns another period's numbers, another experiment's, or another
 * conversion window's is a contract violation, not a stale result: nothing
 * downstream can tell those numbers apart from the ones that were asked for.
 * The envelope is graded by the same schema the retained export and the
 * snapshot are graded under, so what this reader keeps cannot be a string the
 * contract does not admit.
 */
function assertAggregateResponse(
  body: string,
  request: LifecycleMeasurementResultsRequest,
): LifecycleMeasurementProviderResultEnvelope {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (error) {
    throw new LifecycleMeasurementResultsError(
      "Lifecycle measurement provider returned a malformed JSON response",
      "invalid_response",
      false,
      undefined,
      { cause: error },
    );
  }
  const response =
    LifecycleMeasurementProviderResultEnvelopeSchema.safeParse(parsed);
  if (!response.success) {
    throw new LifecycleMeasurementResultsError(
      "Lifecycle measurement provider response is not a normalized aggregate",
      "invalid_response",
      false,
      undefined,
      { cause: response.error },
    );
  }
  const value = response.data;
  assertLifecycleMeasurementAnswerMatchesRequest(request, value);
  return value;
}

/**
 * Grades an answer against the read it answers, throwing the same refusal the
 * reader raises.
 *
 * The measured half of an answer cannot be checked anywhere — it is the
 * provider's, and nothing here can recompute it — but what it was *about* can
 * be, and an answer computed for another metric, population, unit, assignment
 * method, revision, experiment, or period is refused rather than relabeled as
 * the plan's. Naming the field is what makes the refusal actionable: an answer
 * that disagrees is either a reader's mistake or a provider's, and the two are
 * told apart by which field moved.
 *
 * The assignment identity is not among the fields compared here, because it is
 * not among the fields asked for: it is the provider's own statement of the
 * configuration it randomized under, so the caller holds it to the plan
 * revision's precommitment rather than to a value this call supplied.
 *
 * It is exported because the comparison binds the answer, not one reader. A
 * `LifecycleMeasurementResultsPort` is a seam a caller supplies, so a handler
 * that validated only the shape of what it was handed would let a reader that
 * skipped the comparison hand back an answer about another measurement and have
 * it filed under the plan's identity — the boundary has to hold whatever
 * answers.
 */
export function assertLifecycleMeasurementAnswerMatchesRequest(
  request: LifecycleMeasurementResultsRequest,
  value: LifecycleMeasurementProviderResultEnvelope,
): void {
  const disagreements = [
    value.experiment === request.experiment ? null : "experiment",
    value.configuration.planKey === request.planKey ? null : "planKey",
    value.configuration.planRevision === request.planRevision
      ? null
      : "planRevision",
    value.configuration.planRevisionSha256 === request.planRevisionSha256
      ? null
      : "planRevisionSha256",
    value.configuration.primaryMetricKey === request.primaryMetricKey
      ? null
      : "primaryMetricKey",
    value.configuration.eligiblePopulationSha256 ===
    request.eligiblePopulationSha256
      ? null
      : "eligiblePopulationSha256",
    value.configuration.assignedUnit === request.assignedUnit
      ? null
      : "assignedUnit",
    value.configuration.assignmentMethod === request.assignmentMethod
      ? null
      : "assignmentMethod",
    value.periodStart === request.exposureWindowStart ? null : "periodStart",
    value.periodEnd === request.exposureWindowEnd ? null : "periodEnd",
    value.conversionWindowEnd === request.conversionWindowEnd
      ? null
      : "conversionWindowEnd",
  ].filter((field) => field !== null);
  if (disagreements.length > 0) {
    throw new LifecycleMeasurementResultsError(
      `Lifecycle measurement provider answered for a measurement the plan did not precommit: ${disagreements.join(", ")}`,
      "invalid_response",
      false,
    );
  }
}

function ensureTrailingSlash(baseUrl: string): string {
  return baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
}

/**
 * Read through a barrier so the abort state is taken now rather than narrowed
 * by the pre-dispatch check, which control-flow analysis would otherwise keep
 * on the rest of the function even though the signal can abort during a read.
 */
function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}
