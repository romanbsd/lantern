import Link from "next/link";
import { createLogger, parseLogLevel } from "@lantern/observability";
import { requireOperatorUser } from "../../../operator-auth";
import {
  readOperationsHealth,
  type OperationsProbe,
} from "../../../operations-health";
import { OperationsRefresh } from "../../../components/OperationsRefresh";
import { Card } from "../../../operator-ui/card";
import { formatUtcDateTime } from "../../../operator-ui/date-time";
import { PageHeader } from "../../../operator-ui/page-header";
import { StatusPill } from "../../../operator-ui/status-pill";

export const dynamic = "force-dynamic";

const reasonText: Record<OperationsProbe["reason"], string> = {
  ok: "Responded and passed its database checks.",
  http_failure: "Responded with an error status.",
  invalid_response: "Responded, but not with the expected health report.",
  unreachable: "Did not respond. It may be stopped or restarting.",
};

const logger = createLogger({
  service: "lantern-cms",
  level: parseLogLevel(process.env.LANTERN_LOG_LEVEL),
});

export default async function OperationsPage() {
  const actor = await requireOperatorUser("/operations");
  const probes = await readOperationsHealth({
    host: process.env.LANTERN_OPERATIONS_HOST ?? "127.0.0.1",
    warn: (fields) =>
      logger.warn(
        { ...fields, actor: actor.id },
        "Local infrastructure health check failed",
      ),
  });
  const checkedAt = new Date().toISOString();
  return (
    <main className="space-y-6">
      <PageHeader
        title="Operations"
        description="Local infrastructure checks. No model calls, collection, publishing or automatic retries."
        actions={<OperationsRefresh />}
      />
      <p role="status">
        Checked{" "}
        <time dateTime={checkedAt}>{formatUtcDateTime(checkedAt)} UTC</time>.
        Refreshes every 15 seconds while this tab is visible; an old timestamp
        is stale, not proof of health.
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        {probes.map((probe) => (
          <Card key={probe.key}>
            <h2 className="text-xl font-semibold">
              {probe.key === "server"
                ? "API and operational database"
                : "Worker, queue and operational database"}
            </h2>
            <div className="mt-2">
              <StatusPill
                label={probe.status === "ready" ? "Ready" : "Unavailable"}
                tone={probe.status === "ready" ? "success" : "error"}
              />
            </div>
            <p className="mt-2">
              {reasonText[probe.reason]}{" "}
              <span className="text-xs text-lantern-muted">
                ({probe.reason})
              </span>
            </p>
            {probe.queueDepth !== null ? (
              <p>Queue depth: {probe.queueDepth}</p>
            ) : null}
            {probe.status !== "ready" ? (
              <p className="mt-2 text-sm">
                Next: pause affected applications, then run{" "}
                <code>./scripts/docker-local.sh status</code> and{" "}
                <code>
                  ./scripts/docker-local.sh logs{" "}
                  {probe.key === "server" ? "server" : "worker"}
                </code>{" "}
                on the Mac.
              </p>
            ) : null}
          </Card>
        ))}
      </div>
      <Card>
        <h2 className="text-xl font-semibold">Follow the work</h2>
        <ul className="list-disc space-y-2 pl-5">
          <li>
            <Link href="/">
              Portfolio attention, critical alerts and spending
            </Link>
          </li>
          <li>
            <Link href="/agents">
              All Eve roles, sessions, process health and restart controls
            </Link>
          </li>
          <li>
            <Link href="/applications">
              Per-app collection health, evidence, runs, budgets and learning
            </Link>
          </li>
          <li>
            <Link href="/approvals">
              Pending approvals and consequential actions
            </Link>
          </li>
        </ul>
        <p className="mt-4">
          These probes establish connectivity and database/queue checks only.
          They do not establish live-provider health, successful research,
          funding approval, or permission to publish. CMS availability is
          demonstrated by this authenticated render, not a separate database
          readiness certificate.
        </p>
      </Card>
      <Card>
        <h2 className="text-xl font-semibold">When something fails</h2>
        <p>
          First pause affected application schedules and model/external controls
          in application setup. Inspect the run or recovery ledger before
          retrying: an executing or ambiguous provider action must never be
          replayed blindly.
        </p>
        <p className="mt-2">
          Infrastructure logs remain on the Mac through{" "}
          <code>./scripts/docker-local.sh logs worker</code> (or server, cms,
          runwisp). Docker rotates them; durable audit and business state remain
          in PostgreSQL. If CMS itself is unavailable this page cannot report
          it: use the local doctor/check commands.
        </p>
        <p className="mt-2">
          There is no permanent AI bug-fixer behind this page. The coding agent
          can investigate while its session is active; infrastructure probes do
          not authorize code changes or external retries.
        </p>
      </Card>
    </main>
  );
}
