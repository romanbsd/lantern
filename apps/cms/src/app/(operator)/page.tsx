import { requireOperatorUser } from "../../operator-auth";

export default async function OperatorHomePage() {
  await requireOperatorUser("/");
  return <h1 className="text-3xl font-semibold tracking-tight">Home</h1>;
}
