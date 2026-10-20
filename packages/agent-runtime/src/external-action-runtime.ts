import type { ExternalAction } from "@lantern/company-model";
import {
  githubIssueCreateAutonomyProfile,
  githubIssueCreateCapability,
  mastodonAutonomyProfile,
  mastodonPublicationCapability,
} from "@lantern/contracts";
import type {
  ExternalActionClaim,
  ExternalActionExecutionResult,
} from "@lantern/db";
import {
  addTelemetryCounter,
  normalizeError,
  recordOperationalAlert,
  recordTelemetryHistogram,
  withTelemetrySpan,
  type LanternLogger,
  type OperationalAlertRecorder,
} from "@lantern/observability";

export type ExternalActionAdapterContext = {
  action: ExternalAction;
  idempotencyKey: string;
  signal: AbortSignal;
  executionClaim?: { leaseId: string; attempt: number };
};

export interface ExternalActionAdapter {
  execute(
    context: ExternalActionAdapterContext,
  ): Promise<ExternalActionExecutionResult>;
}

export interface ExternalActionExecutionStore {
  claimNextApproved(
    capabilities: readonly string[],
    leaseDurationMs?: number,
    shutdownSafeCapabilities?: readonly string[],
  ): Promise<ExternalActionClaim | null>;
  succeed(
    claim: ExternalActionClaim,
    result: ExternalActionExecutionResult,
  ): Promise<ExternalAction>;
  retry(
    claim: ExternalActionClaim,
    errorCode: string,
    delayMs: number,
  ): Promise<ExternalAction>;
  reconcile(
    claim: ExternalActionClaim,
    errorCode: string,
  ): Promise<ExternalAction>;
  failExecution(
    claim: ExternalActionClaim,
    errorCode: string,
  ): Promise<ExternalAction>;
  recoverExpiredLeases(
    reconciliationSafeCapabilities?: readonly string[],
  ): Promise<number>;
}

export class ExternalActionExecutionError extends Error {
  override readonly name = "ExternalActionExecutionError";

  constructor(
    message: string,
    readonly code: string,
    readonly retryable: boolean,
    readonly outcomeUnknown = false,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export type ExternalActionRegistrationOptions = {
  /** Approval-only is not transactional capability-policy admission. */
  policyAdmission:
    | "approval_only"
    | typeof mastodonAutonomyProfile
    | typeof githubIssueCreateAutonomyProfile;
  retryAfterExpiredLease?: boolean;
  shutdownSafe?: boolean;
};

const capabilityPolicies: ReadonlyMap<
  string,
  {
    policyAdmission: ExternalActionRegistrationOptions["policyAdmission"];
    forbidsExpiredLeaseReplayOrShutdownSafe: boolean;
  }
> = new Map([
  [
    mastodonPublicationCapability,
    {
      policyAdmission: mastodonAutonomyProfile,
      forbidsExpiredLeaseReplayOrShutdownSafe: false,
    },
  ],
  [
    githubIssueCreateCapability,
    {
      policyAdmission: githubIssueCreateAutonomyProfile,
      forbidsExpiredLeaseReplayOrShutdownSafe: true,
    },
  ],
]);

export class ExternalActionAdapterRegistry {
  private readonly adapters = new Map<
    string,
    {
      adapter: ExternalActionAdapter;
      policyAdmission: ExternalActionRegistrationOptions["policyAdmission"];
      retryAfterExpiredLease: boolean;
      shutdownSafe: boolean;
    }
  >();

  register(
    capability: string,
    adapter: ExternalActionAdapter,
    options: ExternalActionRegistrationOptions | undefined,
  ): void {
    if (!capability.trim()) throw new Error("Adapter capability is required");
    if (this.adapters.has(capability))
      throw new Error(
        `External-action adapter already registered: ${capability}`,
      );
    const capabilityPolicy = capabilityPolicies.get(capability);
    const requiredAdmission =
      capabilityPolicy?.policyAdmission ?? "approval_only";
    if (options?.policyAdmission !== requiredAdmission)
      throw new Error(
        `Explicit, supported policy admission coverage is required: ${capability}`,
      );
    if (
      capabilityPolicy?.forbidsExpiredLeaseReplayOrShutdownSafe === true &&
      (options.retryAfterExpiredLease === true || options.shutdownSafe === true)
    )
      throw new Error(
        `External-action capability '${capability}' does not permit expired-lease replay or shutdown-safe execution`,
      );
    this.adapters.set(capability, {
      adapter,
      policyAdmission: options.policyAdmission,
      retryAfterExpiredLease: options.retryAfterExpiredLease === true,
      shutdownSafe: options.shutdownSafe === true,
    });
  }

  capabilities(): readonly string[] {
    return this.registrations().map(([capability]) => capability);
  }

  retryAfterExpiredLeaseCapabilities(): readonly string[] {
    return this.registrations()
      .filter(([, registration]) => registration.retryAfterExpiredLease)
      .map(([capability]) => capability);
  }

  shutdownSafeCapabilities(): readonly string[] {
    return this.registrations()
      .filter(([, registration]) => registration.shutdownSafe)
      .map(([capability]) => capability);
  }

  resolve(capability: string): ExternalActionAdapter | null {
    return this.adapters.get(capability)?.adapter ?? null;
  }

  admissionCoverage(): {
    capability: string;
    policyAdmission: ExternalActionRegistrationOptions["policyAdmission"];
  }[] {
    return this.registrations().map(([capability, registration]) => ({
      capability,
      policyAdmission: registration.policyAdmission,
    }));
  }

  private registrations() {
    return [...this.adapters.entries()].sort(([left], [right]) => {
      if (left < right) return -1;
      if (left > right) return 1;
      return 0;
    });
  }
}

export class ExternalActionRuntime {
  private timer: NodeJS.Timeout | undefined;
  private draining = false;

  constructor(
    private readonly store: ExternalActionExecutionStore,
    private readonly registry: ExternalActionAdapterRegistry,
    private readonly logger: LanternLogger,
    private readonly options: {
      pollIntervalMs: number;
      leaseDurationMs: number;
      executionTimeoutMs: number;
      maxAttempts: number;
    },
    private readonly alerts?: OperationalAlertRecorder,
  ) {}

  async start(): Promise<void> {
    const recovered = await this.store.recoverExpiredLeases(
      this.registry.retryAfterExpiredLeaseCapabilities(),
    );
    this.logger.info(
      {
        eventType: "external_action.runtime_started",
        adapterCount: this.registry.capabilities().length,
        admissionCoverage: this.registry.admissionCoverage(),
        recoveredExpiredLeases: recovered,
      },
      "External-action runtime started",
    );
    await this.drainAvailable();
    this.timer = setInterval(
      () =>
        void this.drainAvailable().catch((error: unknown) => {
          this.logger.error(
            {
              err: normalizeError(error),
              eventType: "external_action.poll_failed",
            },
            "External-action polling failed",
          );
        }),
      this.options.pollIntervalMs,
    );
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async drainAvailable(): Promise<number> {
    if (this.draining) return 0;
    this.draining = true;
    let processed = 0;
    try {
      while (await this.drainOnce()) processed += 1;
      return processed;
    } finally {
      this.draining = false;
    }
  }

  async drainOnce(): Promise<boolean> {
    const claim = await this.store.claimNextApproved(
      this.registry.capabilities(),
      this.options.leaseDurationMs,
      this.registry.shutdownSafeCapabilities(),
    );
    if (!claim) return false;
    const adapter = this.registry.resolve(claim.action.capability);
    if (!adapter) {
      await this.store.failExecution(claim, "adapter_not_registered");
      addTelemetryCounter("lantern_external_actions_total", 1, {
        capability: claim.action.capability,
        outcome: "failed",
      });
      await recordOperationalAlert(this.alerts, this.logger, {
        fingerprint: `external-action:${claim.action.id}:failed`,
        kind: "external_action.permanent_failure",
        severity: "error",
        message: `No adapter registered for ${claim.action.capability}`,
        companyId: claim.action.companyId,
        applicationId: claim.action.applicationId,
        ...(claim.action.runId ? { runId: claim.action.runId } : {}),
        details: { capability: claim.action.capability },
      });
      return true;
    }
    const startedAt = process.hrtime.bigint();
    try {
      const result = await withTelemetrySpan(
        "lantern.external_action.execute",
        { "lantern.capability": claim.action.capability },
        () =>
          adapter.execute({
            action: claim.action,
            idempotencyKey: claim.action.idempotencyKey,
            signal: AbortSignal.timeout(this.options.executionTimeoutMs),
            executionClaim: { leaseId: claim.leaseId, attempt: claim.attempt },
          }),
      );
      await this.store.succeed(claim, result);
      addTelemetryCounter("lantern_external_actions_total", 1, {
        capability: claim.action.capability,
        outcome: "succeeded",
      });
      this.logger.info(
        {
          eventType: "external_action.succeeded",
          actionId: claim.action.id,
          applicationId: claim.action.applicationId,
          capability: claim.action.capability,
          attempt: claim.attempt,
          providerReference: result.providerReference,
        },
        "External action succeeded",
      );
    } catch (error) {
      const classified = classifyExecutionError(error);
      const finalFailure =
        !classified.outcomeUnknown &&
        (!classified.retryable || claim.attempt >= this.options.maxAttempts);
      if (classified.outcomeUnknown) {
        await this.store.reconcile(claim, classified.code);
      } else if (
        classified.retryable &&
        claim.attempt < this.options.maxAttempts
      ) {
        await this.store.retry(
          claim,
          classified.code,
          retryDelayMs(claim.attempt),
        );
      } else {
        await this.store.failExecution(claim, classified.code);
      }
      this.logger.error(
        {
          err: normalizeError(error),
          eventType: "external_action.execution_failed",
          actionId: claim.action.id,
          applicationId: claim.action.applicationId,
          capability: claim.action.capability,
          attempt: claim.attempt,
          outcomeUnknown: classified.outcomeUnknown,
          retryable: classified.retryable,
        },
        "External action execution failed",
      );
      addTelemetryCounter("lantern_external_actions_total", 1, {
        capability: claim.action.capability,
        outcome: classified.outcomeUnknown
          ? "reconciliation_required"
          : finalFailure
            ? "failed"
            : "retry",
      });
      if (classified.outcomeUnknown || finalFailure) {
        await recordOperationalAlert(this.alerts, this.logger, {
          fingerprint: `external-action:${claim.action.id}:${classified.outcomeUnknown ? "reconcile" : "failed"}`,
          kind: classified.outcomeUnknown
            ? "external_action.reconciliation_required"
            : "external_action.permanent_failure",
          severity: classified.outcomeUnknown ? "critical" : "error",
          message: classified.message,
          companyId: claim.action.companyId,
          applicationId: claim.action.applicationId,
          ...(claim.action.runId ? { runId: claim.action.runId } : {}),
          details: {
            capability: claim.action.capability,
            code: classified.code,
            attempt: claim.attempt,
          },
        });
      }
    }
    recordTelemetryHistogram(
      "lantern_external_action_duration_milliseconds",
      Number(process.hrtime.bigint() - startedAt) / 1e6,
      { capability: claim.action.capability },
    );
    return true;
  }
}

function classifyExecutionError(error: unknown): ExternalActionExecutionError {
  if (error instanceof ExternalActionExecutionError) return error;
  if (error instanceof DOMException && error.name === "TimeoutError") {
    return new ExternalActionExecutionError(
      "External action timed out with an unknown provider outcome",
      "execution_timeout",
      false,
      true,
      { cause: error },
    );
  }
  return new ExternalActionExecutionError(
    error instanceof Error ? error.message : "Unknown external-action failure",
    error instanceof Error ? error.name : "unknown_execution_error",
    false,
    false,
    { cause: error },
  );
}

function retryDelayMs(attempt: number): number {
  return Math.min(60_000, 1_000 * 2 ** Math.max(attempt - 1, 0));
}
