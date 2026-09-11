import { createHash } from "node:crypto";
import {
  LifecycleDeliveryObservationSchema,
  LifecycleDeliveryActionRequestSchema,
  lifecycleDeliveryProvider,
  type LifecycleDeliveryActionRequest,
  type LifecycleDeliveryObservation,
} from "@lantern/contracts";
import type { LanternLogger } from "@lantern/observability";
import { z } from "zod";

/**
 * Provider-neutral lifecycle delivery port. Lantern never hands recipient
 * membership, consent identity, suppression lists, addresses, or device tokens
 * to this layer; every request is an application-scoped, digest-bound command
 * that the provider resolves against its own audience.
 */
export type LifecycleDeliveryProviderOutcome = {
  providerJourneyId: string;
  scheduleReference: string | null;
  observedAt: string;
  observation: LifecycleDeliveryObservation | null;
};

export type LifecycleDeliveryPortInput = {
  request: LifecycleDeliveryActionRequest;
  credential: DittofeedCredential;
  idempotencyKey: string;
  signal: AbortSignal;
};

export interface LifecycleDeliveryPort {
  createJourney(
    input: LifecycleDeliveryPortInput,
  ): Promise<LifecycleDeliveryProviderOutcome>;
  updateJourney(
    input: LifecycleDeliveryPortInput,
  ): Promise<LifecycleDeliveryProviderOutcome>;
  pauseJourney(
    input: LifecycleDeliveryPortInput,
  ): Promise<LifecycleDeliveryProviderOutcome>;
  sendTest(
    input: LifecycleDeliveryPortInput,
  ): Promise<LifecycleDeliveryProviderOutcome>;
  scheduleCohort(
    input: LifecycleDeliveryPortInput,
  ): Promise<LifecycleDeliveryProviderOutcome>;
  fetchObservation(input: {
    connectionId: string;
    journeyKey: string;
    scheduleReference: string | null;
    credential: DittofeedCredential;
    signal: AbortSignal;
  }): Promise<LifecycleDeliveryObservation>;
}

export const dittofeedCredentialSchema = z
  .object({
    baseUrl: z.url(),
    apiKey: z.string().trim().min(8).max(500),
  })
  .strict();
export type DittofeedCredential = z.infer<typeof dittofeedCredentialSchema>;

export class DittofeedCredentialError extends Error {
  override readonly name = "DittofeedCredentialError";
}

export type DittofeedErrorKind =
  | "rate_limited"
  | "server_error"
  | "unauthorized"
  | "invalid_request"
  | "conflict"
  | "not_found"
  | "timeout"
  | "network"
  | "observation_after_write"
  | "invalid_response";

export class DittofeedApiError extends Error {
  override readonly name = "DittofeedApiError";

  constructor(
    message: string,
    readonly kind: DittofeedErrorKind,
    readonly retryable: boolean,
    readonly outcomeUnknown = false,
    readonly status?: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export function parseDittofeedCredential(raw: string): DittofeedCredential {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new DittofeedCredentialError(
      "Dittofeed credential is not valid JSON",
      { cause: error },
    );
  }
  const credential = dittofeedCredentialSchema.safeParse(parsed);
  if (!credential.success) {
    throw new DittofeedCredentialError(
      "Dittofeed credential must provide baseUrl and apiKey",
    );
  }
  return credential.data;
}

const JourneyResponseSchema = z
  .object({ id: z.string().trim().min(1).max(200) })
  .strict();

/**
 * Full reconciliation read used before a create is retried. It must prove that
 * the provider's existing journey is the same approved revision and selection
 * policy, otherwise an old or independently-created journey would be accepted
 * as a successful create.
 */
const JourneyLookupSchema = z
  .object({
    id: z.string().trim().min(1).max(200),
    externalId: z.string().trim().min(1).max(200),
    revision: z.number().int().positive().max(1_000_000),
    selectionPolicySha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

const ScheduleResponseSchema = z
  .object({ id: z.string().trim().min(1).max(200) })
  .strict();

/**
 * Writes that were dispatched but returned an unparseable body are ambiguous:
 * the provider may have applied the mutation, so they must reconcile rather
 * than be treated as known failures.
 */
function invalidWriteResponse(kind: string): DittofeedApiError {
  return new DittofeedApiError(
    `Dittofeed returned an invalid ${kind} write response`,
    "invalid_response",
    false,
    true,
  );
}

function parseJourneyResponse(raw: unknown): { id: string } {
  const parsed = JourneyResponseSchema.safeParse(raw);
  if (!parsed.success) throw invalidWriteResponse("journey");
  return parsed.data;
}

function parseScheduleResponse(raw: unknown): { id: string } {
  const parsed = ScheduleResponseSchema.safeParse(raw);
  if (!parsed.success) throw invalidWriteResponse("schedule");
  return parsed.data;
}

const ObservationCountsSchema = z
  .object({
    accepted: z.number().int().nonnegative(),
    delivered: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    unsubscribed: z.number().int().nonnegative(),
    suppressed: z.number().int().nonnegative(),
    paused: z.number().int().nonnegative(),
  })
  .strict();

const ObservationResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("no_data") }).strict(),
  z
    .object({
      status: z.literal("observed"),
      snapshotId: z.string().trim().min(1).max(500),
      observedAt: z.iso.datetime({ offset: true }),
      counts: ObservationCountsSchema,
    })
    .strict(),
]);

export class DittofeedLifecycleDeliveryClient implements LifecycleDeliveryPort {
  constructor(
    private readonly timeoutMs: number,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly logger?: LanternLogger,
  ) {}

  /** Validates the credential with an authenticated read; 404 means it works. */
  async verify(
    credential: DittofeedCredential,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      await this.request(
        credential,
        "GET",
        "/api/v1/journeys/by-external-id/lantern-health-check",
        undefined,
        { signal },
      );
    } catch (error) {
      if (error instanceof DittofeedApiError && error.kind === "not_found") {
        return;
      }
      throw error;
    }
  }

  async createJourney(
    input: LifecycleDeliveryPortInput,
  ): Promise<LifecycleDeliveryProviderOutcome> {
    const request = LifecycleDeliveryActionRequestSchema.parse(input.request);
    const journeyId = providerJourneyId(request);
    // Get-before-write: reconcile a prior attempt that may have landed before a
    // timeout, so a retry never creates a duplicate journey. The provider must
    // return the same revision and selection policy or this fails closed.
    const existing = await this.getJourney(input.credential, journeyId, input);
    if (existing) {
      if (
        existing.revision !== request.journey.revision ||
        existing.selectionPolicySha256 !== request.selectionPolicySha256
      ) {
        throw new DittofeedApiError(
          "Dittofeed already has a different journey under this external id",
          "conflict",
          false,
        );
      }
      return {
        providerJourneyId: existing.id,
        scheduleReference: null,
        observedAt: new Date().toISOString(),
        observation: null,
      };
    }
    const response = parseJourneyResponse(
      await this.request(
        input.credential,
        "POST",
        "/api/v1/journeys",
        {
          externalId: journeyId,
          journeyKey: request.journey.journeyKey,
          revision: request.journey.revision,
          channel: request.journey.channel,
          purpose: request.journey.purpose,
          selectionPolicySha256: request.selectionPolicySha256,
          localePolicy: request.journey.localePolicy,
          frequencyCap: request.journey.frequencyCap,
          suppressionClasses: request.journey.suppressionClasses,
        },
        input,
      ),
    );
    this.logger?.info(
      {
        eventType: "adapter.dittofeed.journey_created",
        journeyKey: request.journey.journeyKey,
        revision: request.journey.revision,
        actionKind: request.kind,
      },
      "Dittofeed journey created",
    );
    return {
      providerJourneyId: response.id,
      scheduleReference: null,
      observedAt: new Date().toISOString(),
      observation: null,
    };
  }

  async updateJourney(
    input: LifecycleDeliveryPortInput,
  ): Promise<LifecycleDeliveryProviderOutcome> {
    const request = LifecycleDeliveryActionRequestSchema.parse(input.request);
    const externalId = providerJourneyId(request);
    const existing = await this.getJourney(input.credential, externalId, input);
    if (!existing) {
      throw new DittofeedApiError(
        "Dittofeed journey was not found for this external id",
        "not_found",
        true,
        false,
        404,
      );
    }
    if (
      existing.revision > request.journey.revision ||
      (existing.revision === request.journey.revision &&
        existing.selectionPolicySha256 !== request.selectionPolicySha256)
    ) {
      throw new DittofeedApiError(
        "Dittofeed journey is already at a divergent newer revision",
        "conflict",
        false,
        false,
        409,
      );
    }
    if (existing.revision === request.journey.revision) {
      // The approved update is already applied; reconcile instead of re-writing.
      return {
        providerJourneyId: existing.id,
        scheduleReference: null,
        observedAt: new Date().toISOString(),
        observation: null,
      };
    }
    const response = parseJourneyResponse(
      await this.request(
        input.credential,
        "PATCH",
        `/api/v1/journeys/${encodeURIComponent(existing.id)}`,
        {
          journeyKey: request.journey.journeyKey,
          revision: request.journey.revision,
          channel: request.journey.channel,
          purpose: request.journey.purpose,
          selectionPolicySha256: request.selectionPolicySha256,
          localePolicy: request.journey.localePolicy,
          frequencyCap: request.journey.frequencyCap,
          suppressionClasses: request.journey.suppressionClasses,
        },
        input,
      ),
    );
    return {
      providerJourneyId: response.id,
      scheduleReference: null,
      observedAt: new Date().toISOString(),
      observation: null,
    };
  }

  async pauseJourney(
    input: LifecycleDeliveryPortInput,
  ): Promise<LifecycleDeliveryProviderOutcome> {
    const request = LifecycleDeliveryActionRequestSchema.parse(input.request);
    const journeyId = await this.resolveJourneyId(
      input.credential,
      request,
      input,
    );
    const response = parseJourneyResponse(
      await this.request(
        input.credential,
        "POST",
        `/api/v1/journeys/${encodeURIComponent(journeyId)}/pause`,
        {},
        input,
      ),
    );
    return {
      providerJourneyId: response.id,
      scheduleReference: null,
      observedAt: new Date().toISOString(),
      observation: null,
    };
  }

  async sendTest(
    input: LifecycleDeliveryPortInput,
  ): Promise<LifecycleDeliveryProviderOutcome> {
    const request = LifecycleDeliveryActionRequestSchema.parse(input.request);
    const command = request.command;
    if (command.kind !== "test_send") {
      throw new DittofeedApiError(
        "sendTest received a non-test command",
        "invalid_request",
        false,
      );
    }
    const journeyId = await this.resolveJourneyId(
      input.credential,
      request,
      input,
    );
    await this.request(
      input.credential,
      "POST",
      `/api/v1/journeys/${encodeURIComponent(journeyId)}/test`,
      {
        templateKey: command.templateKey,
        recipientRef: command.testRecipientRef,
      },
      input,
    );
    const observation = await this.observeAfterWrite(input);
    return {
      providerJourneyId: journeyId,
      scheduleReference: null,
      observedAt: observation.observedAt,
      observation,
    };
  }

  async scheduleCohort(
    input: LifecycleDeliveryPortInput,
  ): Promise<LifecycleDeliveryProviderOutcome> {
    const request = LifecycleDeliveryActionRequestSchema.parse(input.request);
    const command = request.command;
    if (command.kind !== "schedule_cohort") {
      throw new DittofeedApiError(
        "scheduleCohort received a non-schedule command",
        "invalid_request",
        false,
      );
    }
    const journeyId = await this.resolveJourneyId(
      input.credential,
      request,
      input,
    );
    const schedule = parseScheduleResponse(
      await this.request(
        input.credential,
        "POST",
        `/api/v1/journeys/${encodeURIComponent(journeyId)}/schedules`,
        {
          cohortKey: command.cohortKey,
          cohortSize: command.cohortSize,
          scheduledAt: command.scheduledAt,
        },
        input,
      ),
    );
    const observation = await this.tryObserveAfterWrite(input, schedule.id);
    return {
      providerJourneyId: journeyId,
      scheduleReference: schedule.id,
      observedAt: observation?.observedAt ?? new Date().toISOString(),
      observation,
    };
  }

  /**
   * The immediate post-schedule read is opportunistic. A transient failure
   * must not discard the accepted schedule reference, because the deferred
   * observation action collects the outcome later.
   */
  private async tryObserveAfterWrite(
    input: LifecycleDeliveryPortInput,
    scheduleReference: string,
  ): Promise<LifecycleDeliveryObservation | null> {
    try {
      return await this.observeAfterWrite(input, scheduleReference);
    } catch {
      return null;
    }
  }

  /**
   * A failed observation read after an accepted mutation must not be treated as
   * a retryable mutation failure: the send/schedule already happened, so the
   * outcome is ambiguous and must be reconciled instead of replayed.
   */
  private async observeAfterWrite(
    input: LifecycleDeliveryPortInput,
    scheduleReference: string | null = null,
  ): Promise<LifecycleDeliveryObservation> {
    try {
      return await this.fetchObservation({
        connectionId: input.request.connectionId,
        journeyKey: input.request.journey.journeyKey,
        scheduleReference,
        credential: input.credential,
        signal: input.signal,
      });
    } catch (error) {
      if (error instanceof DittofeedApiError) {
        throw new DittofeedApiError(
          "Dittofeed accepted the command but the observation could not be read",
          "observation_after_write",
          false,
          true,
          error.status,
          { cause: error },
        );
      }
      throw error;
    }
  }

  async fetchObservation(input: {
    connectionId: string;
    journeyKey: string;
    scheduleReference: string | null;
    credential: DittofeedCredential;
    signal: AbortSignal;
  }): Promise<LifecycleDeliveryObservation> {
    const journeyId = `${input.connectionId}:${input.journeyKey}`;
    const providerReference = input.scheduleReference ?? journeyId;
    const existing = await this.getJourney(input.credential, journeyId, input);
    if (!existing) return noDataObservation(providerReference);
    const path = input.scheduleReference
      ? `/api/v1/journeys/${encodeURIComponent(existing.id)}/schedules/${encodeURIComponent(input.scheduleReference)}/observations`
      : `/api/v1/journeys/${encodeURIComponent(existing.id)}/observations`;
    let raw: unknown;
    try {
      raw = await this.request(input.credential, "GET", path, undefined, input);
    } catch (error) {
      if (error instanceof DittofeedApiError && error.kind === "not_found") {
        return noDataObservation(providerReference);
      }
      throw error;
    }
    const parsed = ObservationResponseSchema.safeParse(raw);
    if (!parsed.success) {
      throw new DittofeedApiError(
        "Dittofeed observation response was invalid",
        "invalid_response",
        false,
      );
    }
    if (parsed.data.status === "no_data") {
      return noDataObservation(providerReference);
    }
    return LifecycleDeliveryObservationSchema.parse({
      provider: lifecycleDeliveryProvider,
      providerReference,
      providerSnapshotId: sha256(parsed.data.snapshotId),
      observedAt: parsed.data.observedAt,
      sourceSha256: sha256(JSON.stringify(parsed.data)),
      status: "observed",
      counts: parsed.data.counts,
    });
  }

  /**
   * Resolves the provider's internal journey id from our stable external id
   * before a follow-up write, since Dittofeed distinguishes the two. Non-update
   * operations fail closed unless the provider journey still matches the
   * approved revision and selection policy.
   */
  private async resolveJourneyId(
    credential: DittofeedCredential,
    request: LifecycleDeliveryActionRequest,
    input: { signal: AbortSignal },
  ): Promise<string> {
    const externalId = providerJourneyId(request);
    const existing = await this.getJourney(credential, externalId, input);
    if (!existing) {
      throw new DittofeedApiError(
        "Dittofeed journey was not found for this external id",
        "not_found",
        true,
        false,
        404,
      );
    }
    if (
      existing.revision !== request.journey.revision ||
      existing.selectionPolicySha256 !== request.selectionPolicySha256
    ) {
      throw new DittofeedApiError(
        "Dittofeed journey does not match the approved revision",
        "conflict",
        false,
        false,
        409,
      );
    }
    return existing.id;
  }

  private async getJourney(
    credential: DittofeedCredential,
    journeyId: string,
    input: { signal: AbortSignal },
  ): Promise<{
    id: string;
    revision: number;
    selectionPolicySha256: string;
  } | null> {
    try {
      const parsed = JourneyLookupSchema.safeParse(
        await this.request(
          credential,
          "GET",
          `/api/v1/journeys/by-external-id/${encodeURIComponent(journeyId)}`,
          undefined,
          input,
        ),
      );
      if (!parsed.success) {
        throw new DittofeedApiError(
          "Dittofeed journey lookup response was invalid",
          "invalid_response",
          false,
        );
      }
      const response = parsed.data;
      if (response.externalId !== journeyId) {
        throw new DittofeedApiError(
          "Dittofeed returned a mismatched journey external id",
          "invalid_response",
          false,
        );
      }
      return {
        id: response.id,
        revision: response.revision,
        selectionPolicySha256: response.selectionPolicySha256,
      };
    } catch (error) {
      if (error instanceof DittofeedApiError && error.kind === "not_found") {
        return null;
      }
      throw error;
    }
  }

  private async request(
    credential: DittofeedCredential,
    method: "GET" | "POST" | "PATCH",
    path: string,
    body: unknown,
    input: { signal: AbortSignal; idempotencyKey?: string },
  ): Promise<unknown> {
    if (input.signal.aborted) {
      throw new DittofeedApiError(
        "Dittofeed request was cancelled before dispatch",
        "timeout",
        false,
        false,
      );
    }
    const url = new URL(path, ensureTrailingSlash(credential.baseUrl));
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), this.timeoutMs);
    const onAbort = () => timeout.abort();
    input.signal.addEventListener("abort", onAbort, { once: true });
    try {
      const response = await this.fetchImplementation(url, {
        method,
        headers: {
          accept: "application/json",
          authorization: `Bearer ${credential.apiKey}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...(method !== "GET" && input.idempotencyKey
            ? { "idempotency-key": input.idempotencyKey }
            : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "error",
        signal: timeout.signal,
      });
      const text = await readBoundedText(response, method !== "GET");
      if (!response.ok) {
        throw classifyStatus(response.status, text, method);
      }
      if (text.length === 0) return {};
      try {
        return JSON.parse(text);
      } catch (error) {
        const mutating = method !== "GET";
        throw new DittofeedApiError(
          mutating
            ? "Dittofeed returned a malformed response after a write with an unknown provider outcome"
            : "Dittofeed returned a malformed JSON response",
          "invalid_response",
          false,
          mutating,
          response.status,
          { cause: error },
        );
      }
    } catch (error) {
      if (error instanceof DittofeedApiError) throw error;
      if (
        error instanceof Error &&
        (error.name === "AbortError" || error.name === "TimeoutError")
      ) {
        const mutating = method !== "GET";
        if (isAborted(input.signal)) {
          // The caller cancelled during dispatch: a mutating request may already
          // have been applied, so its outcome is ambiguous.
          throw new DittofeedApiError(
            "Dittofeed request was cancelled during dispatch",
            "timeout",
            false,
            mutating,
            undefined,
            { cause: error },
          );
        }
        throw new DittofeedApiError(
          mutating
            ? "Dittofeed request timed out with an unknown provider outcome"
            : "Dittofeed read request timed out",
          "timeout",
          !mutating,
          mutating,
          undefined,
          { cause: error },
        );
      }
      const mutating = method !== "GET";
      throw new DittofeedApiError(
        mutating
          ? "Dittofeed request failed after dispatch with an unknown provider outcome"
          : "Dittofeed request failed before a response was read",
        "network",
        !mutating,
        mutating,
        undefined,
        { cause: error },
      );
    } finally {
      clearTimeout(timer);
      input.signal.removeEventListener("abort", onAbort);
    }
  }
}

function classifyStatus(
  status: number,
  body: string,
  method: "GET" | "POST" | "PATCH",
): DittofeedApiError {
  const code = providerErrorCode(body);
  const suffix = code ? ` (provider code ${code})` : "";
  const mutating = method !== "GET";
  if (status === 404) {
    return new DittofeedApiError(
      `Dittofeed resource was not found${suffix}`,
      "not_found",
      false,
      false,
      status,
    );
  }
  if (status === 409) {
    return new DittofeedApiError(
      `Dittofeed reported a conflict${suffix}`,
      "conflict",
      false,
      false,
      status,
    );
  }
  if (status === 401 || status === 403) {
    return new DittofeedApiError(
      `Dittofeed rejected the credential${suffix}`,
      "unauthorized",
      false,
      false,
      status,
    );
  }
  if (status === 429) {
    // A rate limit is rejected before the mutation is applied, so a retry is
    // safe even for writes.
    return new DittofeedApiError(
      `Dittofeed rate limited the request (status 429)`,
      "rate_limited",
      true,
      false,
      status,
    );
  }
  if (status === 408 || status === 425 || status >= 500) {
    // A write that fails after dispatch may have already been applied.
    return new DittofeedApiError(
      `Dittofeed is temporarily unavailable (status ${String(status)})`,
      "server_error",
      !mutating,
      mutating,
      status,
    );
  }
  return new DittofeedApiError(
    `Dittofeed rejected the request (status ${String(status)})${suffix}`,
    "invalid_request",
    false,
    false,
    status,
  );
}

function noDataObservation(
  providerReference: string,
): LifecycleDeliveryObservation {
  return LifecycleDeliveryObservationSchema.parse({
    provider: lifecycleDeliveryProvider,
    providerReference,
    providerSnapshotId: sha256(`no_data:${providerReference}`),
    observedAt: new Date().toISOString(),
    sourceSha256: sha256(`no_data:${providerReference}`),
    status: "no_data",
    counts: {
      accepted: 0,
      delivered: 0,
      failed: 0,
      unsubscribed: 0,
      suppressed: 0,
      paused: 0,
    },
  });
}

function providerJourneyId(request: LifecycleDeliveryActionRequest): string {
  return `${request.connectionId}:${request.journey.journeyKey}`;
}

function ensureTrailingSlash(baseUrl: string): string {
  return baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
}

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

const MAX_DITTOFEED_RESPONSE_BYTES = 256 * 1_024;

/**
 * Reads a provider response with a hard byte ceiling so an unbounded or
 * malicious body cannot exhaust worker memory. Exceeding the limit on a write
 * is ambiguous because the provider may already have applied the mutation.
 */
async function readBoundedText(
  response: Response,
  mutating: boolean,
): Promise<string> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (
    response.headers.has("content-length") &&
    Number.isFinite(declaredLength) &&
    declaredLength > MAX_DITTOFEED_RESPONSE_BYTES
  ) {
    throw responseTooLarge(mutating);
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_DITTOFEED_RESPONSE_BYTES) {
      await reader.cancel();
      throw responseTooLarge(mutating);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString(
    "utf8",
  );
}

function responseTooLarge(mutating: boolean): DittofeedApiError {
  return new DittofeedApiError(
    "Dittofeed response exceeded the byte limit",
    "invalid_response",
    false,
    mutating,
  );
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * Extracts only a short, well-formed provider error code from a response body.
 * Raw provider output is never embedded in an error because it may echo
 * recipient references or other sensitive diagnostics.
 */
function providerErrorCode(body: string): string | null {
  if (body.length === 0 || body.length > 4_096) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const candidate = record.code ?? record.error;
  return typeof candidate === "string" &&
    /^[A-Za-z0-9_.-]{1,80}$/.test(candidate)
    ? candidate
    : null;
}
