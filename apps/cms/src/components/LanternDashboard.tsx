import type { AdminViewServerProps } from "payload";
import { redirect } from "next/navigation";

export function LanternDashboard(_props: AdminViewServerProps): never {
  redirect("/");
}
