import type { AdminViewServerProps } from "payload";
import { redirect } from "next/navigation";

export function AgentDetailView(props: AdminViewServerProps): never {
  const value = props.params?.agentKey;
  const agentKey = Array.isArray(value) ? value[0] : value;
  redirect(agentKey ? `/agents/${encodeURIComponent(agentKey)}` : "/agents");
}
