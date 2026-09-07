import { requireOperatorUser } from "../../../operator-auth";
import { OperatorApplications } from "../../../components/OperatorApplications";
import { getLanternDashboardStore } from "../../../lantern-dashboard-store";

export default async function ApplicationsPage() {
  await requireOperatorUser("/applications");
  const cards = await getLanternDashboardStore().applicationCards();
  return <OperatorApplications cards={cards} />;
}
