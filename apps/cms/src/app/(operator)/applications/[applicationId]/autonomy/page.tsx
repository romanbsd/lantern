import { notFound } from "next/navigation";
import {
  ApplicationIdSchema,
  CapabilityNameSchema,
  CapabilityActionTypeSchema,
  mastodonPublicationCapability,
} from "@lantern/contracts";
import { OperatorAutonomy } from "../../../../../components/OperatorAutonomy";
import {
  getLanternCapabilityAutonomyStore,
  getLanternExternalActionStore,
} from "../../../../../lantern-dashboard-store";
import { OperatorActionAutonomyPreview } from "../../../../../components/OperatorActionAutonomyPreview";
import { requireOperatorUser } from "../../../../../operator-auth";
import { autonomyActivationReviews } from "../../../../../autonomy-activation-reviews";

const HISTORY_PAGE_SIZE = 50;

export default async function AutonomyPage({
  params,
  searchParams,
}: {
  params: Promise<{ applicationId: string }>;
  searchParams: Promise<{
    capability?: string | string[];
    actionType?: string | string[];
  }>;
}) {
  const { applicationId } = await params;
  await requireOperatorUser(`/applications/${applicationId}/autonomy`);
  if (!ApplicationIdSchema.safeParse(applicationId).success) notFound();
  const query = await searchParams;
  const candidates =
    await getLanternExternalActionStore().autonomyPreviewCandidates(
      applicationId,
      mastodonPublicationCapability,
    );
  const capability = CapabilityNameSchema.safeParse(query.capability);
  const actionType = CapabilityActionTypeSchema.safeParse(query.actionType);
  const store = getLanternCapabilityAutonomyStore();
  const context =
    capability.success && actionType.success
      ? await store.evaluationContext(
          applicationId,
          capability.data,
          actionType.data,
        )
      : null;
  if (capability.success && actionType.success && !context) notFound();
  const revisions =
    context && capability.success && actionType.success
      ? await store.listRevisions(
          applicationId,
          capability.data,
          actionType.data,
          HISTORY_PAGE_SIZE + 1,
        )
      : [];
  const capabilityValue =
    typeof query.capability === "string" ? query.capability : "";
  const actionTypeValue =
    typeof query.actionType === "string" ? query.actionType : "";
  return (
    <>
      <OperatorActionAutonomyPreview
        key={applicationId}
        applicationId={applicationId}
        candidates={candidates}
      />
      <OperatorAutonomy
        key={`${applicationId}:${capabilityValue}:${actionTypeValue}`}
        applicationId={applicationId}
        capability={capabilityValue}
        actionType={actionTypeValue}
        externalActionsEnabled={context?.externalActionsEnabled ?? null}
        activeRevision={context?.activeRevisions[0] ?? null}
        killControl={context?.killControl ?? null}
        revisions={revisions.slice(0, HISTORY_PAGE_SIZE)}
        activationReviews={
          context && capability.success && actionType.success
            ? autonomyActivationReviews(
                applicationId,
                capability.data,
                actionType.data,
                context.activeRevisions[0] ?? null,
                revisions.slice(0, HISTORY_PAGE_SIZE),
              )
            : []
        }
        hasMore={revisions.length > HISTORY_PAGE_SIZE}
        queryError={
          (query.capability || query.actionType) &&
          (!capability.success || !actionType.success)
            ? "Enter an exact capability and action type; wildcards are not supported."
            : null
        }
      />
    </>
  );
}
