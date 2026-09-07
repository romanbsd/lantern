import { requireOperatorUser } from "../../../operator-auth";
import { OperatorApprovals } from "../../../components/OperatorApprovals";
import { getLanternDashboardStore } from "../../../lantern-dashboard-store";

export default async function ApprovalsPage() {
  await requireOperatorUser("/approvals");
  const approvals = await getLanternDashboardStore().pendingApprovals();
  return <OperatorApprovals approvals={approvals} />;
}
