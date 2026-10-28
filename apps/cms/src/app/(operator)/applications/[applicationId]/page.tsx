import { notFound } from "next/navigation";
import { OperatorOverview } from "../../../../components/OperatorOverview";
import { requireOperatorUser } from "../../../../operator-auth";
import {
  getLanternDashboardStore,
  getLanternGrowthStageStore,
  getLanternRunStore,
  getLanternScheduleStore,
} from "../../../../lantern-dashboard-store";
import {
  GrowthMissionStatusSchema,
  growthMissionCapability,
} from "@lantern/contracts";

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
  const [
    chartWindow,
    researchRuns,
    missionRuns,
    schedules,
    drafts,
    pilotStage,
  ] = await Promise.all([
    store.applicationChartWindow(applicationId),
    getLanternRunStore().listRecentCompleted(
      applicationId,
      "marketing.research",
    ),
    getLanternRunStore().listRecent(applicationId, growthMissionCapability),
    getLanternScheduleStore().list(applicationId),
    getLanternRunStore().listRecentCompleted(applicationId, "marketing.aso"),
    getLanternGrowthStageStore().review(applicationId),
  ]);
  const missionRun = missionRuns[0] ?? null;
  const mission = GrowthMissionStatusSchema.safeParse(missionRun?.output);
  const stages =
    mission.success && missionRun?.applicationId === applicationId
      ? await getLanternRunStore().listMissionRuns(
          applicationId,
          mission.data.missionId,
        )
      : [];
  return (
    <OperatorOverview
      overview={overview}
      pilotStage={pilotStage}
      chartWindow={chartWindow}
      researchRuns={[...researchRuns, ...drafts]}
      missionRun={missionRun}
      missionStages={stages.map(
        ({ id, applicationId, capability, status, input }) => ({
          id,
          applicationId,
          capability,
          status,
          missionId:
            input !== null && typeof input === "object" && "missionId" in input
              ? input.missionId
              : null,
          cycle:
            input !== null && typeof input === "object" && "cycle" in input
              ? input.cycle
              : null,
        }),
      )}
      missionSchedule={
        schedules.find(
          (s) => s.template.capability === growthMissionCapability,
        ) ?? null
      }
    />
  );
}
