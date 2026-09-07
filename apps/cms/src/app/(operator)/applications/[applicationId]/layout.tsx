import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import {
  ApplicationWorkspaceHeader,
  ApplicationWorkspaceNav,
} from "../../../../components/ApplicationWorkspaceHeader";
import { requireOperatorUser } from "../../../../operator-auth";
import { getLanternDashboardStore } from "../../../../lantern-dashboard-store";

export default async function ApplicationWorkspaceLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ applicationId: string }>;
}) {
  const { applicationId } = await params;
  await requireOperatorUser(`/applications/${applicationId}`);
  const store = getLanternDashboardStore();
  const [overview, applications] = await Promise.all([
    store.applicationOverview(applicationId),
    store.applicationCards(),
  ]);
  if (!overview) notFound();

  return (
    <div className="space-y-8">
      <ApplicationWorkspaceHeader
        overview={overview}
        applications={applications}
      />
      <ApplicationWorkspaceNav applicationId={overview.id} />
      {children}
    </div>
  );
}
