import { notFound } from "next/navigation";
import {
  BilledToolRecoveryApplicationIdSchema,
  BilledToolRecoveryPreviewInputSchema,
  BilledToolDiagnosticQuerySchema,
  validateBilledToolDiagnostic,
} from "@lantern/contracts";
import { BilledToolDiagnosticNotFoundError } from "@lantern/db";
import { createLogger, normalizeError } from "@lantern/observability";
import { requireOperatorUser } from "../../../../../../../operator-auth";
import { getLanternBilledToolDiagnosticStore } from "../../../../../../../lantern-dashboard-store";
import { OperatorBilledToolDiagnostic } from "../../../../../../../components/OperatorBilledToolDiagnostic";
const logger = createLogger({ service: "lantern-cms" });

export default async function BilledToolDiagnosticPage({
  params,
  searchParams,
}: {
  params: Promise<{ applicationId: string; billedToolCallId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await params;
  const operator = await requireOperatorUser(
    `/applications/${raw.applicationId}/autonomy/calls/${raw.billedToolCallId}`,
  );
  const scope = BilledToolRecoveryApplicationIdSchema.safeParse(
    raw.applicationId,
  );
  const call = BilledToolRecoveryPreviewInputSchema.safeParse({
    billedToolCallId: raw.billedToolCallId,
  });
  if (!scope.success || !call.success) notFound();
  if (!BilledToolDiagnosticQuerySchema.safeParse(await searchParams).success)
    return (
      <p role="alert">
        This read-only diagnostic view does not accept query filters.
      </p>
    );
  const applicationId = scope.data;
  const billedToolCallId = call.data.billedToolCallId;
  try {
    const diagnostic = validateBilledToolDiagnostic(
      await getLanternBilledToolDiagnosticStore().get(
        applicationId,
        billedToolCallId,
      ),
      applicationId,
      billedToolCallId,
    );
    return <OperatorBilledToolDiagnostic diagnostic={diagnostic} />;
  } catch (error) {
    if (error instanceof BilledToolDiagnosticNotFoundError) {
      logger.warn(
        {
          eventType: "billed_tool.diagnostic_not_found",
          applicationId,
          billedToolCallId,
          actor: { kind: "human", id: operator.id },
          err: normalizeError(error),
        },
        "Scoped billed-call diagnostic unavailable",
      );
      notFound();
    }
    throw error;
  }
}
