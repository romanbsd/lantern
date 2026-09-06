import { requireOperatorUser } from "../../../../operator-auth";

export default async function ApplicationPage({
  params,
}: {
  params: Promise<{ applicationId: string }>;
}) {
  const { applicationId } = await params;
  await requireOperatorUser(`/applications/${applicationId}`);
  return <h1 className="text-3xl font-semibold tracking-tight">Application</h1>;
}
