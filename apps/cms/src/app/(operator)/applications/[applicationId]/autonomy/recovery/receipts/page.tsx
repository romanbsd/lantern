import { notFound } from "next/navigation";
import {
  BilledToolRecoveryApplicationIdSchema,
  BilledToolRecoveryHistoryQuerySchema,
  BilledToolRecoveryHistorySchema,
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
      const result = BilledToolRecoveryHistorySchema.safeParse(
        await getLanternBilledToolRecoveryHistoryStore().list(
          applicationId,
          parsed.data,
        ),
      );
      if (!result.success)
        throw new Error("Invalid recovery history response", {
          cause: result.error,
        });
      if (
        result.data.applicationId !== applicationId ||
        result.data.items.length > parsed.data.limit ||
        result.data.items.some(
          (item) =>
            (parsed.data.requestId !== undefined &&
              item.requestId !== parsed.data.requestId) ||
            (parsed.data.billedToolCallId !== undefined &&
              item.billedToolCallId !== parsed.data.billedToolCallId),
        )
      )
        throw new Error("Recovery history scope or filter mismatch");
      history = result.data;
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
      query={parsed.success ? parsed.data : { limit: 25 }}
      queryError={
        parsed.success
          ? null
          : "Use canonical request, call and cursor UUIDs and a limit of 1–100."
      }
    />
  );
}
