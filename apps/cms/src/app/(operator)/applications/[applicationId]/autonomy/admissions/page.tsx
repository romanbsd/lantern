import { notFound } from "next/navigation";
import {
  ApplicationIdSchema,
  BilledToolAdmissionHistoryQuerySchema,
} from "@lantern/contracts";
import { BilledToolAdmissionNotFoundError } from "@lantern/db";
import { createLogger, normalizeError } from "@lantern/observability";
import { requireOperatorUser } from "../../../../../../operator-auth";
import { getLanternBilledToolAdmissionReadStore } from "../../../../../../lantern-dashboard-store";
import { OperatorBilledToolAdmissions } from "../../../../../../components/OperatorBilledToolAdmissions";

const logger = createLogger({ service: "lantern-cms" });

export default async function AdmissionHistoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ applicationId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { applicationId } = await params;
  const operator = await requireOperatorUser(
    `/applications/${applicationId}/autonomy/admissions`,
  );
  if (!ApplicationIdSchema.safeParse(applicationId).success) notFound();
  const raw = await searchParams;
  // Empty form fields mean no filter, never an empty UUID or a false decision.
  const parsed = BilledToolAdmissionHistoryQuerySchema.safeParse({
    ...raw,
    ...(raw.decision === "" ? { decision: undefined } : {}),
    ...(raw.billedToolCallId === "" ? { billedToolCallId: undefined } : {}),
  });
  let history = null;
  if (parsed.success) {
    try {
      history = await getLanternBilledToolAdmissionReadStore().list(
        applicationId,
        parsed.data,
      );
    } catch (error) {
      if (error instanceof BilledToolAdmissionNotFoundError) {
        logger.warn(
          {
            eventType: "billed_tool.admission_history_not_found",
            applicationId,
            actor: { kind: "human", id: String(operator.id) },
            err: normalizeError(error),
          },
          "Scoped admission history unavailable",
        );
        notFound();
      }
      throw error;
    }
  }
  if (history && history.applicationId !== applicationId)
    throw new Error("Admission history scope mismatch");
  return (
    <OperatorBilledToolAdmissions
      applicationId={applicationId}
      history={history}
      query={parsed.success ? parsed.data : { limit: 25 }}
      queryError={
        parsed.success
          ? null
          : "Use a valid decision filter, canonical call UUID, cursor UUID and limit (1–100)."
      }
    />
  );
}
