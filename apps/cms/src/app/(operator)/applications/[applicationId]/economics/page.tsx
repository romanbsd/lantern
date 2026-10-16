import {
  ApplicationIdSchema,
  EconomicsQuerySchema,
  appleAppStoreConnectProvider,
} from "@lantern/contracts";
import { notFound } from "next/navigation";
import {
  EconomicsFilters,
  OperatorEconomics,
} from "../../../../../components/OperatorEconomics";
import { getLanternApplicationEconomicsStore } from "../../../../../lantern-dashboard-store";
import { requireOperatorUser } from "../../../../../operator-auth";

export default async function EconomicsPage({
  params,
  searchParams,
}: {
  params: Promise<{ applicationId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { applicationId } = await params;
  await requireOperatorUser(`/applications/${applicationId}/economics`);
  if (!ApplicationIdSchema.safeParse(applicationId).success) notFound();
  const to = new Date().toISOString().slice(0, 10);
  const defaults = EconomicsQuerySchema.parse({
    from: new Date(Date.parse(to) - 30 * 86_400_000).toISOString().slice(0, 10),
    to,
    provider: appleAppStoreConnectProvider,
    currency: "USD",
  });
  const parsed = EconomicsQuerySchema.safeParse({
    ...defaults,
    ...(await searchParams),
  });
  if (!parsed.success)
    return (
      <section>
        <h1>Economics</h1>
        <p role="alert">
          Invalid filters. Choose 1–93 UTC days, one store source and its
          currency. Apple proceeds require USD.
        </p>
        <EconomicsFilters query={defaults} />
      </section>
    );
  const report = await getLanternApplicationEconomicsStore().report(
    applicationId,
    parsed.data,
  );
  if (!report) notFound();
  return <OperatorEconomics report={report} />;
}
