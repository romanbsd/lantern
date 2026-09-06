import { requireOperatorUser } from "../../../operator-auth";

export default async function ApplicationsPage() {
  await requireOperatorUser("/applications");
  return (
    <h1 className="text-3xl font-semibold tracking-tight">Applications</h1>
  );
}
