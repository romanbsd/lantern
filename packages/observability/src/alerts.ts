export type OperationalAlertSeverity = "warning" | "error" | "critical";

export type OperationalAlertInput = {
  fingerprint: string;
  kind: string;
  severity: OperationalAlertSeverity;
  message: string;
  companyId?: string;
  applicationId?: string;
  runId?: string;
  details?: Record<string, unknown>;
};

/**
 * Records current operator-facing failure state. Implementations must treat
 * fingerprint as an idempotency key so retries update one alert, rather than
 * producing alert storms.
 */
export interface OperationalAlertRecorder {
  raise(input: OperationalAlertInput): Promise<void>;
  resolve?(fingerprint: string): Promise<boolean>;
}

export async function recordOperationalAlert(
  recorder: OperationalAlertRecorder | undefined,
  logger: { error(fields: object, message: string): void } | undefined,
  input: OperationalAlertInput,
): Promise<void> {
  if (!recorder) return;
  try {
    await recorder.raise(input);
  } catch (error) {
    logger?.error(
      {
        err:
          error instanceof Error
            ? error
            : new Error("Non-Error alert failure", { cause: error }),
        eventType: "operational_alert.write_failed",
        alertKind: input.kind,
        fingerprint: input.fingerprint,
      },
      "Failed to persist operational alert",
    );
  }
}

export async function resolveOperationalAlert(
  recorder: OperationalAlertRecorder | undefined,
  logger: { error(fields: object, message: string): void } | undefined,
  fingerprint: string,
): Promise<void> {
  if (!recorder?.resolve) return;
  try {
    await recorder.resolve(fingerprint);
  } catch (error) {
    logger?.error(
      {
        err:
          error instanceof Error
            ? error
            : new Error("Non-Error alert failure", { cause: error }),
        eventType: "operational_alert.resolve_failed",
        fingerprint,
      },
      "Failed to resolve operational alert",
    );
  }
}
