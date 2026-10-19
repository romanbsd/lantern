import { notFound } from "next/navigation";
import { ApplicationIdSchema } from "@lantern/contracts";
import { OperatorSocialListeningMentions } from "../../../../../components/OperatorSocialListeningMentions";
import { requireOperatorUser } from "../../../../../operator-auth";
import {
  getLanternDashboardStore,
  getLanternSocialListeningStore,
} from "../../../../../lantern-dashboard-store";

export default async function SocialListeningPage({
  params,
}: {
  params: Promise<{ applicationId: string }>;
}) {
  const { applicationId: rawId } = await params;
  await requireOperatorUser(`/applications/${rawId}/social-listening`);
  const applicationId = ApplicationIdSchema.safeParse(rawId.trim());
  if (!applicationId.success) notFound();

  const normalizedApplicationId = applicationId.data.toLowerCase();
  // Page and layout work may run independently; this page must verify its own
  // application before loading the operator mention projection.
  const exists = await getLanternDashboardStore().applicationExists(
    normalizedApplicationId,
  );
  if (!exists) notFound();

  const mentions = await getLanternSocialListeningStore().listOperatorMentions(
    normalizedApplicationId,
  );
  return <OperatorSocialListeningMentions mentions={mentions} />;
}
