import Link from "next/link";
import { notFound } from "next/navigation";
import { AgentRunIdSchema, ApplicationIdSchema } from "@lantern/contracts";
import { requireOperatorUser } from "../../../../../../operator-auth";
import { getLanternRunStore } from "../../../../../../lantern-dashboard-store";

function resultSummary(output: unknown): string | null {
  if (!output || typeof output !== "object") return null;
  const summary = (output as { summary?: unknown }).summary;
  return typeof summary === "string" ? summary.slice(0, 4_000) : null;
}

function failureCode(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && /^[a-zA-Z][a-zA-Z0-9_.-]{0,79}$/.test(code)
    ? code
    : null;
}

export default async function RunPage({
  params,
}: {
  params: Promise<{ applicationId: string; runId: string }>;
}) {
  const { applicationId, runId } = await params;
  if (
    !ApplicationIdSchema.safeParse(applicationId).success ||
    !AgentRunIdSchema.safeParse(runId).success
  )
    notFound();
  await requireOperatorUser(`/applications/${applicationId}/runs/${runId}`);
  const run = await getLanternRunStore().get(applicationId, runId);
  if (!run) notFound();
  const summary = resultSummary(run.output);
  const errorCode = failureCode(run.error);

  return (
    <main className="space-y-5">
      <header>
        <Link
          href={`/applications/${applicationId}`}
          className="text-sm underline"
        >
          ← Application overview
        </Link>
        <h1 className="mt-3 text-2xl font-semibold">
          {run.capability === "marketing.research"
            ? "Researcher run"
            : run.capability === "marketing.aso"
              ? "ASO draft run"
              : "Mission stage run"}
        </h1>
      </header>
      <section className="rounded-xl border border-lantern-line bg-white p-5 text-sm">
        <dl className="grid gap-3 sm:grid-cols-2">
          <div>
            <dt className="text-lantern-muted">Run ID</dt>
            <dd className="font-mono">{run.id}</dd>
          </div>
          <div>
            <dt className="text-lantern-muted">Status</dt>
            <dd role="status">{run.status}</dd>
          </div>
          <div>
            <dt className="text-lantern-muted">Role</dt>
            <dd>{run.role}</dd>
          </div>
          <div>
            <dt className="text-lantern-muted">Capability</dt>
            <dd>{run.capability}</dd>
          </div>
          <div>
            <dt className="text-lantern-muted">Created</dt>
            <dd>{run.createdAt}</dd>
          </div>
          <div>
            <dt className="text-lantern-muted">Completed</dt>
            <dd>{run.completedAt ?? "—"}</dd>
          </div>
        </dl>
        <form method="get" className="mt-5">
          <button
            type="submit"
            className="rounded-md border border-lantern-line-strong px-3 py-2 font-medium"
          >
            Refresh status
          </button>
        </form>
      </section>
      {summary ? (
        <section className="rounded-xl border border-lantern-line bg-white p-5">
          <h2 className="font-semibold">Result summary</h2>
          <p className="mt-2 whitespace-pre-wrap text-sm">{summary}</p>
        </section>
      ) : null}
      {run.status === "failed" || run.status === "dead_letter" ? (
        <p className="text-sm text-rose-700">
          The run failed{errorCode ? ` (${errorCode})` : ""}. Inspect the scoped
          recovery and operational logs before retrying; do not start a new
          request while its provider outcome is uncertain.
        </p>
      ) : null}
    </main>
  );
}
