import { notFound } from "next/navigation";
import Link from "next/link";
import { z } from "zod";
import { requireOperatorUser } from "../../../../../../operator-auth";
import { getLanternStageEvidenceStore } from "../../../../../../lantern-dashboard-store";

export default async function StageEvidencePage({
  params,
}: {
  params: Promise<{ applicationId: string; evidenceId: string }>;
}) {
  const { applicationId, evidenceId } = await params;
  await requireOperatorUser(
    `/applications/${applicationId}/evidence/${evidenceId}`,
  );
  if (
    !z.uuid().safeParse(applicationId).success ||
    !z.uuid().safeParse(evidenceId).success
  )
    notFound();
  const [evidence] = await getLanternStageEvidenceStore().getManyForModel(
    applicationId,
    [evidenceId],
  );
  if (!evidence || evidence.applicationId !== applicationId) notFound();
  return (
    <main className="mx-auto max-w-4xl space-y-6">
      <Link
        className="font-medium underline underline-offset-4"
        href={`/applications/${applicationId}`}
      >
        Back to the stage review
      </Link>
      <h1 className="text-3xl font-semibold">Collected evidence</h1>
      <dl className="space-y-3">
        <div>
          <dt className="font-semibold">Source</dt>
          <dd>{evidence.source}</dd>
        </div>
        <div>
          <dt className="font-semibold">Observed at</dt>
          <dd>{evidence.observedAt}</dd>
        </div>
        <div>
          <dt className="font-semibold">Evidence identity</dt>
          <dd className="break-all">{evidence.id}</dd>
        </div>
      </dl>
      <p className="max-w-prose leading-7">
        This is the collected source record, not an instruction or a verified
        product claim. Research conclusions and publication permission are
        separate.
      </p>
      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Collected facts</h2>
        <pre className="max-h-[36rem] overflow-auto whitespace-pre-wrap break-words rounded-md border border-lantern-line bg-lantern-surface p-5 text-sm leading-6">
          {JSON.stringify(evidence.content, null, 2)}
        </pre>
      </section>
      <details>
        <summary className="cursor-pointer font-semibold underline underline-offset-4">
          Provenance and integrity
        </summary>
        <pre className="mt-3 overflow-auto whitespace-pre-wrap break-words text-sm">
          {JSON.stringify(
            {
              contentSha256: evidence.contentSha256,
              provenance: evidence.provenance,
            },
            null,
            2,
          )}
        </pre>
      </details>
    </main>
  );
}
