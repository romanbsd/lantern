import type { AdminViewServerProps } from "payload";
import { redirect } from "next/navigation";

export function AgentsFleetView(_props: AdminViewServerProps): never {
  redirect("/agents");
}
