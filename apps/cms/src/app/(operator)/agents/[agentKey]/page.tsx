import { AgentDetailContent } from "../../../../components/AgentDetailContent";
import { requireOperatorUser } from "../../../../operator-auth";

export default async function AgentPage({
  params,
}: {
  params: Promise<{ agentKey: string }>;
}) {
  const { agentKey } = await params;
  await requireOperatorUser(`/agents/${agentKey}`);
  return <AgentDetailContent />;
}
