import { requireOperatorUser } from "../../operator-auth";
import { OperatorHome } from "../../components/OperatorHome";
import { getLanternDashboardStore } from "../../lantern-dashboard-store";

export default async function OperatorHomePage() {
  await requireOperatorUser("/");
  const home = await getLanternDashboardStore().portfolioHome();
  return <OperatorHome home={home} />;
}
