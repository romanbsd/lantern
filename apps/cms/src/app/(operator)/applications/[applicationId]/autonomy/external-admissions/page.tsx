import { notFound } from "next/navigation";
import {
  ApplicationIdSchema,
  ExternalActionAdmissionHistoryQuerySchema,
  parseExternalActionAdmissionHistory,
} from "@lantern/contracts";
import { ExternalActionAdmissionNotFoundError } from "@lantern/db";
import { parseExternalActionTriage } from "@lantern/core";
import { createLogger, normalizeError } from "@lantern/observability";
import { requireOperatorUser } from "../../../../../../operator-auth";
import { getLanternExternalActionAdmissionReadStore } from "../../../../../../lantern-dashboard-store";
import { OperatorExternalActionAdmissions } from "../../../../../../components/OperatorExternalActionAdmissions";
import { externalActionAdmissionsPath } from "../../../../../../operator-ui/external-action-routes";

const logger = createLogger({ service: "lantern-cms" });
export default async function ExternalAdmissionHistoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ applicationId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { applicationId } = await params;
  const operator = await requireOperatorUser(
    externalActionAdmissionsPath(applicationId),
  );
  if (!ApplicationIdSchema.safeParse(applicationId).success) notFound();
  const raw = await searchParams;
  const parsed = ExternalActionAdmissionHistoryQuerySchema.safeParse({
    ...raw,
    ...(raw.decision === "" ? { decision: undefined } : {}),
    ...(raw.actionId === "" ? { actionId: undefined } : {}),
  });
  let history = null;
  let triage = null;
  if (parsed.success) {
    try {
      const store = getLanternExternalActionAdmissionReadStore();
      const [rawHistory, rawTriage] = await Promise.all([
        store.list(applicationId, parsed.data),
        parsed.data.actionId
          ? store.diagnose(applicationId, parsed.data.actionId)
          : Promise.resolve(null),
      ]);
      history = parseExternalActionAdmissionHistory(
        applicationId,
        parsed.data,
        rawHistory,
      );
      if (parsed.data.actionId)
        triage = parseExternalActionTriage(
          applicationId,
          parsed.data.actionId,
          rawTriage,
        );
    } catch (error) {
      if (error instanceof ExternalActionAdmissionNotFoundError) {
        logger.warn(
          {
            eventType: "external_action.admission_history_not_found",
            applicationId,
            actor: { kind: "human", id: operator.id },
            err: normalizeError(error),
          },
          "Scoped admission history unavailable",
        );
        notFound();
      }
      throw error;
    }
  }
  return (
    <OperatorExternalActionAdmissions
      applicationId={applicationId}
      history={history}
      triage={triage}
      query={parsed.success ? parsed.data : { limit: 25 }}
      queryError={
        parsed.success
          ? null
          : "Use a valid decision filter, canonical action UUID, cursor UUID and limit (1–100)."
      }
    />
  );
}
