import { notFound } from "next/navigation";
import {
  BilledToolRecoveryApplicationIdSchema,
  BilledToolRecoveryHistoryQuerySchema,
  validateBilledToolRecoveryHistory,
} from "@lantern/contracts";
import { BilledToolRecoveryHistoryNotFoundError } from "@lantern/db";
import { createLogger, normalizeError } from "@lantern/observability";
import { requireOperatorUser } from "../../../../../../../operator-auth";
import { getLanternBilledToolRecoveryHistoryStore } from "../../../../../../../lantern-dashboard-store";
import { OperatorBilledToolRecoveryHistory } from "../../../../../../../components/OperatorBilledToolRecoveryHistory";

const logger = createLogger({ service: "lantern-cms" });
export default async function RecoveryHistoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ applicationId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { applicationId: rawApplicationId } = await params;
  const operator = await requireOperatorUser(
    `/applications/${rawApplicationId}/autonomy/recovery/receipts`,
  );
  const scope =
    BilledToolRecoveryApplicationIdSchema.safeParse(rawApplicationId);
  if (!scope.success) notFound();
  const applicationId = scope.data;
  const raw = await searchParams;
  const parsed = BilledToolRecoveryHistoryQuerySchema.safeParse({
    ...raw,
    ...(raw.requestId === "" ? { requestId: undefined } : {}),
    ...(raw.billedToolCallId === "" ? { billedToolCallId: undefined } : {}),
  });
  let history = null;
  if (parsed.success) {
    try {
      history = validateBilledToolRecoveryHistory(
        await getLanternBilledToolRecoveryHistoryStore().list(
          applicationId,
          parsed.data,
        ),
        applicationId,
        parsed.data,
      );
    } catch (error) {
      if (error instanceof BilledToolRecoveryHistoryNotFoundError) {
        logger.warn(
          {
            eventType: "billed_tool.recovery_history_not_found",
            applicationId,
            actor: { kind: "human", id: operator.id },
            err: normalizeError(error),
          },
          "Scoped recovery history unavailable",
        );
        notFound();
      }
      throw error;
    }
  }
  return (
    <OperatorBilledToolRecoveryHistory
      applicationId={applicationId}
      history={history}
      query={
        parsed.success
          ? parsed.data
          : BilledToolRecoveryHistoryQuerySchema.parse({})
      }
      queryError={
        parsed.success
          ? null
          : "Use canonical request, call and cursor UUIDs and a limit within the supported bounds."
      }
    />
  );
}
