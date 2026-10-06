import { notFound } from "next/navigation";
import {
  BilledToolRecoveryApplicationIdSchema,
  BilledToolRecoveryQueueQuerySchema,
} from "@lantern/contracts";
import { BilledToolRecoveryQueueNotFoundError } from "@lantern/db";
import { createLogger, normalizeError } from "@lantern/observability";
import { requireOperatorUser } from "../../../../../../operator-auth";
import { getLanternBilledToolRecoveryQueueStore } from "../../../../../../lantern-dashboard-store";
import { OperatorBilledToolRecoveryQueue } from "../../../../../../components/OperatorBilledToolRecoveryQueue";

const logger = createLogger({ service: "lantern-cms" });

export default async function RecoveryQueuePage({
  params,
  searchParams,
}: {
  params: Promise<{ applicationId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { applicationId: rawApplicationId } = await params;
  const operator = await requireOperatorUser(
    `/applications/${rawApplicationId}/autonomy/recovery`,
  );
  const scope =
    BilledToolRecoveryApplicationIdSchema.safeParse(rawApplicationId);
  if (!scope.success) notFound();
  const applicationId = scope.data;
  const raw = await searchParams;
  const parsed = BilledToolRecoveryQueueQuerySchema.safeParse({
    ...raw,
    ...(raw.state === "" ? { state: undefined } : {}),
  });
  let queue = null;
  if (parsed.success) {
    try {
      queue = await getLanternBilledToolRecoveryQueueStore().list(
        applicationId,
        parsed.data,
      );
    } catch (error) {
      if (error instanceof BilledToolRecoveryQueueNotFoundError) {
        logger.warn(
          {
            eventType: "billed_tool.recovery_queue_not_found",
            applicationId,
            actor: { kind: "human", id: operator.id },
            err: normalizeError(error),
          },
          "Scoped recovery queue unavailable",
        );
        notFound();
      }
      throw error;
    }
  }
  if (queue && queue.applicationId !== applicationId)
    throw new Error("Recovery queue scope mismatch");
  return (
    <OperatorBilledToolRecoveryQueue
      applicationId={applicationId}
      queue={queue}
      query={parsed.success ? parsed.data : { limit: 25 }}
      queryError={
        parsed.success
          ? null
          : "Use a supported call state, canonical cursor UUID and limit (1–100)."
      }
    />
  );
}
