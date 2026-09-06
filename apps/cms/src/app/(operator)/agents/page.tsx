import { AgentsFleetContent } from "../../../components/AgentsFleetContent";
import { requireOperatorUser } from "../../../operator-auth";

export default async function AgentsPage() {
  await requireOperatorUser("/agents");
  return <AgentsFleetContent />;
}
