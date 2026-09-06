import { requireOperatorUser } from "../../../operator-auth";

export default async function ApprovalsPage() {
  await requireOperatorUser("/approvals");
  return <h1 className="text-3xl font-semibold tracking-tight">Approvals</h1>;
}
