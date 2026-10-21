"use client";

import { useEffect, useRef, useState, type SubmitEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  IdempotencyKeySchema,
  SupportProductClusterDispositionInputSchema,
  SupportProductClusterProposeInputSchema,
  SupportProductClusterSchema,
  SupportProductMaterializationSchema,
  SupportProductMaterializeInputSchema,
  type ApplicationId,
  type PayloadOperatorCommand,
  type SupportProductCluster,
  type SupportProductMaterialization,
  type SupportProductSignal,
} from "@lantern/contracts";
import { submitLanternCommand } from "../lantern-command-endpoint";
import { Card } from "../operator-ui/card";
import { StatusPill } from "../operator-ui/status-pill";

type Props = {
  applicationId: ApplicationId;
  signals?: readonly SupportProductSignal[];
  clusters: readonly SupportProductCluster[];
  detail?: SupportProductCluster;
  receipt?: SupportProductMaterialization | null;
};
type Pending = {
  signature: string;
  command: PayloadOperatorCommand;
  requestId: string;
  idempotencyKey: ReturnType<typeof IdempotencyKeySchema.parse>;
  expected:
    | { kind: "cluster"; id: string; version: number; status?: string }
    | {
        kind: "proposal";
        signalKind: string;
        title: string;
        summary: string;
        memberSignalIds: string[];
      }
    | { kind: "materialization"; id: string; version: number };
};

export function OperatorSupportClusters({
  applicationId,
  signals = [],
  clusters,
  detail,
  receipt = null,
}: Props) {
  const router = useRouter();
  const pending = useRef<Pending | null>(null);
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [conflictVersion, setConflictVersion] = useState<number | null>(null);
  const [unresolved, setUnresolved] = useState(false);
  const [selectedKind, setSelectedKind] = useState<"bug" | "feature_request">(
    "bug",
  );
  useEffect(() => {
    if (
      detail &&
      conflictVersion !== null &&
      detail.version !== conflictVersion
    ) {
      pending.current = null;
      setUnresolved(false);
      setConflictVersion(null);
      setMessage(
        "Latest cluster version loaded. Review the command and submit it explicitly.",
      );
    }
  }, [detail?.version, conflictVersion]);

  const appMatches = (candidate: string) => candidate === applicationId;
  async function dispatch(
    event: SubmitEvent<HTMLFormElement>,
    signature: string,
    makeCommand: (requestId: string) => PayloadOperatorCommand,
    expected: Pending["expected"],
  ) {
    event.preventDefault();
    if (inFlight.current) return;
    if (pending.current && pending.current.signature !== signature) {
      setMessage(
        "An earlier command is unresolved. Retry that same command before starting another.",
      );
      return;
    }
    const commandPending =
      pending.current ??
      (() => {
        const requestId = crypto.randomUUID();
        return {
          signature,
          requestId,
          command: makeCommand(requestId),
          idempotencyKey: IdempotencyKeySchema.parse(crypto.randomUUID()),
          expected,
        };
      })();
    pending.current = commandPending;
    setUnresolved(true);
    inFlight.current = true;
    setBusy(true);
    setMessage("");
    try {
      const response = await submitLanternCommand(
        commandPending.command,
        commandPending.idempotencyKey,
      );
      const body: unknown = await response.json().catch(() => null);
      const raw =
        body && typeof body === "object" && "result" in body
          ? body.result
          : null;
      let valid = false;
      if (expected.kind === "cluster") {
        const parsed = SupportProductClusterSchema.safeParse(raw);
        valid =
          !!parsed.success &&
          appMatches(parsed.data.applicationId) &&
          parsed.data.id === expected.id &&
          parsed.data.version === expected.version &&
          (!expected.status || parsed.data.status === expected.status);
      } else if (expected.kind === "proposal") {
        const parsed = SupportProductClusterSchema.safeParse(raw);
        valid =
          !!parsed.success &&
          appMatches(parsed.data.applicationId) &&
          parsed.data.signalKind === expected.signalKind &&
          parsed.data.title === expected.title &&
          parsed.data.summary === expected.summary &&
          JSON.stringify([...parsed.data.memberSignalIds].sort()) ===
            JSON.stringify([...expected.memberSignalIds].sort()) &&
          parsed.data.version === 1 &&
          parsed.data.status === "proposed";
      } else {
        const parsed = SupportProductMaterializationSchema.safeParse(raw);
        valid =
          !!parsed.success &&
          appMatches(parsed.data.applicationId) &&
          parsed.data.clusterId === expected.id &&
          parsed.data.clusterVersion === expected.version;
      }
      if (!response.ok || !valid) {
        const error =
          body && typeof body === "object" && "error" in body
            ? String(body.error)
            : "";
        if (
          response.status === 409 ||
          error.includes("version") ||
          error.includes("stale")
        ) {
          if (expected.kind === "proposal") {
            pending.current = null;
            setUnresolved(false);
            router.refresh();
          } else {
            setConflictVersion(detail?.version ?? null);
          }
          setMessage(
            "This cluster changed. Refresh, inspect its latest version, then review the command again.",
          );
        } else {
          setMessage(
            "The command outcome was not confirmed. Retry the same intent to reconcile it.",
          );
        }
        return;
      }
      pending.current = null;
      setUnresolved(false);
      setConflictVersion(null);
      router.refresh();
      if (expected.kind === "materialization") {
        const parsed = SupportProductMaterializationSchema.parse(raw);
        setMessage(
          `Feedback recorded: ${parsed.feedbackId}; evidence ${parsed.evidenceId}. This does not assert release attribution or a causal outcome.`,
        );
      }
    } catch {
      setMessage(
        "The command outcome was not confirmed. Retry the same intent to reconcile it.",
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function retryPending() {
    const saved = pending.current;
    if (!saved || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessage("");
    try {
      const response = await submitLanternCommand(
        saved.command,
        saved.idempotencyKey,
      );
      const body: unknown = await response.json().catch(() => null);
      const raw =
        body && typeof body === "object" && "result" in body
          ? body.result
          : null;
      let valid = false;
      if (saved.expected.kind === "cluster") {
        const parsed = SupportProductClusterSchema.safeParse(raw);
        valid =
          !!parsed.success &&
          appMatches(parsed.data.applicationId) &&
          parsed.data.id === saved.expected.id &&
          parsed.data.version === saved.expected.version &&
          (!saved.expected.status ||
            parsed.data.status === saved.expected.status);
      } else if (saved.expected.kind === "proposal") {
        const parsed = SupportProductClusterSchema.safeParse(raw);
        valid =
          !!parsed.success &&
          appMatches(parsed.data.applicationId) &&
          parsed.data.signalKind === saved.expected.signalKind &&
          parsed.data.title === saved.expected.title &&
          parsed.data.summary === saved.expected.summary &&
          JSON.stringify([...parsed.data.memberSignalIds].sort()) ===
            JSON.stringify([...saved.expected.memberSignalIds].sort()) &&
          parsed.data.version === 1 &&
          parsed.data.status === "proposed";
      } else {
        const parsed = SupportProductMaterializationSchema.safeParse(raw);
        valid =
          !!parsed.success &&
          appMatches(parsed.data.applicationId) &&
          parsed.data.clusterId === saved.expected.id &&
          parsed.data.clusterVersion === saved.expected.version;
      }
      if (!response.ok || !valid) {
        setMessage(
          "The command outcome was not confirmed. Retry this same intent to reconcile it.",
        );
        return;
      }
      pending.current = null;
      setUnresolved(false);
      router.refresh();
    } catch {
      setMessage(
        "The command outcome was not confirmed. Retry this same intent to reconcile it.",
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const eligible = signals.filter(
    (signal) =>
      appMatches(signal.applicationId) &&
      signal.status === "validated" &&
      !signal.recallBlocked &&
      !!signal.statement &&
      signal.signalKind === selectedKind,
  );
  const visibleClusters = clusters.filter((cluster) =>
    appMatches(cluster.applicationId),
  );
  // Exposes the bounded selectable count; no signal body or identifier is logged.

  function propose(event: SubmitEvent<HTMLFormElement>) {
    const form = new FormData(event.currentTarget);
    const kind = form.get("kind");
    const title = String(form.get("title") ?? "").trim();
    const summary = String(form.get("summary") ?? "").trim();
    const members = form
      .getAll("memberSignalId")
      .filter((x): x is string => typeof x === "string");
    const input = SupportProductClusterProposeInputSchema.safeParse({
      requestId: crypto.randomUUID(),
      signalKind: kind,
      title,
      summary,
      memberSignalIds: members,
      extractor: {
        kind: "human",
        id: "payload-support-cluster",
        revision: "v1",
      },
    });
    if (!input.success) {
      event.preventDefault();
      setMessage(
        "Choose one or more unique validated signals and enter policy-safe title and summary text.",
      );
      return;
    }
    const normalized = input.data;
    const signature = JSON.stringify([
      applicationId,
      normalized.signalKind,
      normalized.title,
      normalized.summary,
      normalized.memberSignalIds,
    ]);
    void dispatch(
      event,
      signature,
      (requestId) => ({
        type: "support_product_cluster.propose",
        applicationId,
        input: { ...normalized, requestId },
      }),
      {
        kind: "proposal",
        signalKind: normalized.signalKind,
        title: normalized.title,
        summary: normalized.summary,
        memberSignalIds: normalized.memberSignalIds,
      },
    );
  }

  function disposition(
    event: SubmitEvent<HTMLFormElement>,
    status: "validated" | "rejected",
  ) {
    if (!detail) return;
    const form = new FormData(event.currentTarget);
    const parsed = SupportProductClusterDispositionInputSchema.safeParse({
      requestId: crypto.randomUUID(),
      expectedVersion: detail.version,
      status,
      reason: String(form.get("reason") ?? "").trim(),
    });
    if (!parsed.success) {
      event.preventDefault();
      setMessage(
        "Enter a valid policy-safe reason before recording this decision.",
      );
      return;
    }
    const input = parsed.data;
    const signature = JSON.stringify([
      applicationId,
      detail.id,
      detail.version,
      status,
      input.reason,
    ]);
    void dispatch(
      event,
      signature,
      (requestId) => ({
        type: "support_product_cluster.disposition",
        applicationId,
        clusterId: detail.id,
        input: { ...input, requestId },
      }),
      { kind: "cluster", id: detail.id, version: detail.version + 1, status },
    );
  }

  function materialize(event: SubmitEvent<HTMLFormElement>) {
    if (!detail) return;
    const parsed = SupportProductMaterializeInputSchema.safeParse({
      requestId: crypto.randomUUID(),
      expectedVersion: detail.version,
    });
    if (!parsed.success) {
      event.preventDefault();
      setMessage(
        "This cluster cannot be materialized with its current version.",
      );
      return;
    }
    const input = parsed.data;
    const signature = JSON.stringify([
      applicationId,
      detail.id,
      detail.version,
      "materialize",
    ]);
    void dispatch(
      event,
      signature,
      (requestId) => ({
        type: "support_product_cluster.materialize_feedback",
        applicationId,
        clusterId: detail.id,
        input: { ...input, requestId },
      }),
      { kind: "materialization", id: detail.id, version: detail.version },
    );
  }

  if (detail) {
    const supported =
      detail.signalKind === "bug" || detail.signalKind === "feature_request";
    const blocked = detail.recallBlocked || !detail.title || !detail.summary;
    const currentReceipt =
      !!receipt &&
      !blocked &&
      detail.status === "validated" &&
      detail.canonicalSha256 === receipt.clusterSha256 &&
      detail.version === receipt.clusterVersion + 1;
    const actionsAllowed =
      conflictVersion === null || detail.version !== conflictVersion;
    return (
      <main className="space-y-5">
        <Link
          className="underline"
          href={`/applications/${applicationId}/support-signals`}
        >
          Back to support signals
        </Link>
        <Card className="space-y-4">
          <header className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="text-2xl font-semibold">
              {blocked ? "Cluster text withheld by policy" : detail.title}
            </h1>
            <StatusPill label={detail.status} />
          </header>
          <p>{blocked ? "Summary withheld by policy." : detail.summary}</p>
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div>
              <dt>Kind</dt>
              <dd>{detail.signalKind}</dd>
            </div>
            <div>
              <dt>Version</dt>
              <dd>{detail.version}</dd>
            </div>
            <div>
              <dt>Members</dt>
              <dd>{detail.memberSignalIds.length} signals</dd>
            </div>
            <div>
              <dt>Sources</dt>
              <dd>{detail.distinctSourceCount} distinct sources</dd>
            </div>
            <div>
              <dt>Evidence</dt>
              <dd>{detail.sourceEvidenceIds.length} identifiers</dd>
            </div>
          </dl>
          {!supported ? (
            <p>
              This cluster kind is read-only in this workflow; feedback mapping
              is not configured here.
            </p>
          ) : null}
          {supported && !blocked && detail.status === "proposed" ? (
            <form
              className="space-y-3"
              onSubmit={(event) => disposition(event, "validated")}
            >
              <label className="block">
                Reason
                <textarea
                  name="reason"
                  required
                  maxLength={500}
                  disabled={busy || unresolved}
                  className="mt-1 block w-full rounded border p-2"
                />
              </label>
              <button
                disabled={busy || unresolved || !actionsAllowed}
                className="rounded bg-lantern-moss px-3 py-2 text-white"
              >
                Validate cluster
              </button>
            </form>
          ) : null}
          {supported && !blocked && detail.status === "proposed" ? (
            <form
              className="space-y-3"
              onSubmit={(event) => disposition(event, "rejected")}
            >
              <label className="block">
                Rejection reason
                <textarea
                  name="reason"
                  required
                  maxLength={500}
                  disabled={busy || unresolved}
                  className="mt-1 block w-full rounded border p-2"
                />
              </label>
              <button
                disabled={busy || unresolved || !actionsAllowed}
                className="rounded border px-3 py-2"
              >
                Reject cluster
              </button>
            </form>
          ) : null}
          {currentReceipt ? (
            <Receipt receipt={receipt!} />
          ) : receipt ? (
            <p>
              Previous materialization receipt is historical; it does not prove
              this cluster revision is current.
            </p>
          ) : null}
          {conflictVersion !== null ? (
            <button
              type="button"
              onClick={() => router.refresh()}
              className="underline"
            >
              Refresh cluster for re-review
            </button>
          ) : null}
          {supported &&
          !blocked &&
          detail.status === "validated" &&
          !currentReceipt ? (
            <form onSubmit={materialize}>
              <button
                disabled={busy || unresolved || !actionsAllowed}
                className="rounded bg-lantern-ink px-3 py-2 text-white"
              >
                Materialize feedback
              </button>
            </form>
          ) : null}
          {message ? <p role="status">{message}</p> : null}
          {pending.current ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void retryPending()}
              className="underline"
            >
              Retry same command
            </button>
          ) : null}
        </Card>
      </main>
    );
  }

  return (
    <section className="space-y-5">
      <Card className="space-y-4">
        <h2 className="text-xl font-semibold">Support clusters</h2>
        <p className="text-sm text-lantern-ink/65">
          Newest 200 clusters. Human review and canonical policy checks remain
          required.
        </p>
        {visibleClusters.map((cluster) => (
          <Link
            key={cluster.id}
            className="block rounded border p-3 underline"
            href={`/applications/${applicationId}/support-signals/${cluster.id}`}
          >
            <strong className="block">
              {cluster.recallBlocked || !cluster.title
                ? "Title withheld by policy"
                : cluster.title}
            </strong>
            <span className="block">
              {cluster.recallBlocked || !cluster.summary
                ? "Summary withheld by policy."
                : cluster.summary}
            </span>
            <span className="block">
              {cluster.signalKind} · {cluster.status} · v{cluster.version}
            </span>
            <span className="block text-sm text-lantern-ink/65">
              {cluster.memberSignalIds.length} signals ·{" "}
              {cluster.distinctSourceCount} distinct sources ·{" "}
              {cluster.sourceEvidenceIds.length} evidence identifiers
            </span>
          </Link>
        ))}
        {visibleClusters.length === 0 ? (
          <p>No support clusters are available.</p>
        ) : null}
      </Card>
      <Card className="space-y-4">
        <h2 className="text-xl font-semibold">Propose a cluster</h2>
        <p>
          Only currently validated, policy-authorized bug and feature request
          signals are selectable. The canonical service rechecks scope and
          current eligibility.
        </p>
        <form className="space-y-3" onSubmit={propose}>
          <label className="block">
            Kind
            <select
              name="kind"
              value={selectedKind}
              onChange={(event) =>
                setSelectedKind(
                  event.currentTarget.value as "bug" | "feature_request",
                )
              }
              disabled={unresolved}
              className="mt-1 block rounded border p-2"
            >
              <option value="bug">Bug</option>
              <option value="feature_request">Feature request</option>
            </select>
          </label>
          <label className="block">
            Title
            <input
              name="title"
              required
              maxLength={120}
              disabled={unresolved}
              className="mt-1 block w-full rounded border p-2"
            />
          </label>
          <label className="block">
            Summary
            <textarea
              name="summary"
              required
              maxLength={1000}
              disabled={unresolved}
              className="mt-1 block w-full rounded border p-2"
            />
          </label>
          <fieldset disabled={unresolved} className="space-y-2">
            <legend>Validated signals ({eligible.length} available)</legend>
            {eligible.map((signal) => (
              <label key={signal.id} className="flex gap-2">
                <input
                  type="checkbox"
                  name="memberSignalId"
                  value={signal.id}
                />
                {signal.statement} ({signal.signalKind})
              </label>
            ))}
            {eligible.length === 0 ? (
              <p>No selectable validated signals.</p>
            ) : null}
          </fieldset>
          <button
            disabled={busy || unresolved || eligible.length === 0}
            className="rounded bg-lantern-ink px-3 py-2 text-white"
          >
            Propose cluster
          </button>
        </form>
        {message ? <p role="status">{message}</p> : null}
        {pending.current ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void retryPending()}
            className="underline"
          >
            Retry same command
          </button>
        ) : null}
      </Card>
    </section>
  );
}

function Receipt({ receipt }: { receipt: SupportProductMaterialization }) {
  return (
    <section
      aria-label="Current materialization receipt"
      className="rounded border p-3"
    >
      <h2 className="font-semibold">Current feedback receipt</h2>
      <p>
        Feedback {receipt.feedbackId}; evidence {receipt.evidenceId}; category{" "}
        {receipt.category}. This records feedback only, not release attribution
        or causal impact.
      </p>
    </section>
  );
}
