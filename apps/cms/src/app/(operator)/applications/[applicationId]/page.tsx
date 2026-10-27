import { notFound } from "next/navigation";
import { OperatorOverview } from "../../../../components/OperatorOverview";
import { requireOperatorUser } from "../../../../operator-auth";
import {
  getLanternDashboardStore,
  getLanternRunStore,
  getLanternScheduleStore,
} from "../../../../lantern-dashboard-store";
import { growthMissionCapability } from "@lantern/contracts";

export default async function ApplicationPage({
  params,
}: {
  params: Promise<{ applicationId: string }>;
}) {
  const { applicationId } = await params;
  await requireOperatorUser(`/applications/${applicationId}`);
  const store = getLanternDashboardStore();
  const overview = await store.applicationOverview(applicationId);
  if (!overview) notFound();
  const [chartWindow, researchRuns, missionRuns, schedules, drafts] =
    await Promise.all([
      store.applicationChartWindow(applicationId),
      getLanternRunStore().listRecentCompleted(
        applicationId,
        "marketing.research",
      ),
      getLanternRunStore().listRecent(applicationId, growthMissionCapability),
      getLanternScheduleStore().list(applicationId),
      getLanternRunStore().listRecentCompleted(applicationId, "marketing.aso"),
    ]);
  return (
    <OperatorOverview
      overview={overview}
      chartWindow={chartWindow}
      researchRuns={[...researchRuns, ...drafts]}
      missionRun={missionRuns[0] ?? null}
      missionSchedule={
        schedules.find(
          (s) => s.template.capability === growthMissionCapability,
        ) ?? null
      }
    />
  );
}
