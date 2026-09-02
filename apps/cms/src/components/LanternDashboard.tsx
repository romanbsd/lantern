import { DefaultTemplate } from "@payloadcms/next/templates";
import type { AdminViewServerProps } from "payload";
import { DashboardSnapshotView } from "./DashboardSnapshotView";
import { getLanternDashboardStore } from "../lantern-dashboard-store";

export async function LanternDashboard(props: AdminViewServerProps) {
  const snapshot = await getLanternDashboardStore().snapshot();
  return (
    <DefaultTemplate
      i18n={props.i18n}
      payload={props.payload}
      viewType="dashboard"
      visibleEntities={
        props.visibleEntities ?? props.initPageResult.visibleEntities
      }
    >
      <DashboardSnapshotView snapshot={snapshot} />
    </DefaultTemplate>
  );
}
