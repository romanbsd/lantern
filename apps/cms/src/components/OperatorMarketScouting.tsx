"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
  type SubmitEvent,
} from "react";
import {
  ApplicationIdSchema,
  MARKET_SCOUTING_CYCLE_MAX_COST_MICROS,
  MARKET_SCOUTING_DAILY_MAX_COST_MICROS,
  MarketScoutingPreviewResponseSchema,
  MarketScoutingPolicyConfigSchema,
  PayloadOperatorCommandSchema,
  publicForumProvider,
  type PayloadOperatorCommand,
  type MarketScoutingStatus,
  type MarketScoutingPreviewResponse,
  type MarketScoutingPolicyConfig,
  MarketScoutingStatusSchema,
} from "@lantern/contracts";
import { publicForumSourceProfile } from "@lantern/adapters/public-forum-source-profile";
import { Card } from "../operator-ui/card";
import {
  executeOperatorCommand,
  isOutcomeUnknown,
  type CommandStatus,
} from "../operator-ui/command-response";
import { StatusPill, type StatusTone } from "../operator-ui/status-pill";

const statusLabel: Record<string, string> = {
  not_configured: "Not configured",
  paused: "Paused",
  not_due: "Waiting for next check",
  unchanged: "No new evidence today",
  observed: "Evidence collected",
  partial: "Partial coverage",
  failed: "Check failed",
  running: "Check in progress",
  unknown: "Outcome unknown",
};

const statusTone: Record<string, StatusTone> = {
  not_configured: "neutral",
  paused: "warning",
  not_due: "info",
  unchanged: "neutral",
  observed: "success",
  partial: "warning",
  failed: "error",
  running: "info",
  unknown: "error",
};

function displayDate(value: string | null): string {
  if (!value) return "Not recorded";
  return value
    .replace("T", " ")
    .replace(/\.\d{3}Z$/, " UTC")
    .replace(/Z$/, " UTC");
}

function resultFromBody(body: unknown): unknown {
  if (typeof body !== "object" || body === null || !("result" in body)) {
    throw new Error("Scouting status response did not contain a result.");
  }
  return body.result;
}

export function OperatorMarketScouting({
  applicationId,
}: {
  applicationId: string;
}) {
  const [status, setStatus] = useState<CommandStatus>({ kind: "loading" });
  const [data, setData] = useState<MarketScoutingStatus | null>(null);
  const inFlight = useRef(false);

  const refresh = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const statusCommand: PayloadOperatorCommand = {
        type: "market_scouting.status",
        applicationId: ApplicationIdSchema.parse(applicationId),
      };
      const outcome = await executeOperatorCommand(statusCommand, setStatus);
      if (!outcome.ok) return;
      setData(MarketScoutingStatusSchema.parse(resultFromBody(outcome.body)));
      setStatus({ kind: "idle" });
    } catch (error) {
      setStatus({
        kind: "error",
        message:
          error instanceof Error
            ? error.message
            : "Scouting status could not be read.",
      });
    } finally {
      inFlight.current = false;
    }
  }, [applicationId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const pause = async () => {
    if (!data?.policy || inFlight.current) return;
    inFlight.current = true;
    try {
      const command: PayloadOperatorCommand = {
        type: "market_scouting.pause",
        applicationId: ApplicationIdSchema.parse(applicationId),
        input: { expectedRevision: data.policy.revision },
      };
      const outcome = await executeOperatorCommand(command, setStatus, {
        onConflict: () => undefined,
      });
      inFlight.current = false;
      if (outcome.ok || outcome.status === 409) await refresh();
    } finally {
      inFlight.current = false;
    }
  };

  const summary = data?.dailySummary;
  const forumReady =
    data?.readiness.sources.some(
      (source) =>
        source.channel === "forums" && source.readiness === "configured",
    ) ?? false;
  const hasForumPolicy = data?.policy?.config.sources.some(
    (source) => source.channel === "forums",
  );
  const forumBlocker =
    data?.readiness.sources.find(
      (source) =>
        source.channel === "forums" && source.readiness !== "configured",
    )?.reason ??
    (hasForumPolicy
      ? "The saved forum source is not currently ready."
      : "Configure an approved public forum connection for this application.");
  const base = `/applications/${encodeURIComponent(applicationId)}`;
  return (
    <section className="space-y-4" aria-labelledby="market-scouting-heading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2
            id="market-scouting-heading"
            className="text-xl font-semibold tracking-tight"
          >
            Community scouting
          </h2>
          <p className="mt-1 text-sm text-lantern-muted">
            Public forum evidence is reviewed as a separate learning stream
            beside the experiment observation.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            className="rounded-md border border-lantern-line px-3 py-2 text-sm font-medium"
            disabled={status.kind === "loading"}
            onClick={() => void refresh()}
          >
            Refresh status
          </button>
          {data?.policy?.lifecycle === "active" ? (
            <button
              type="button"
              className="rounded-md border border-lantern-line px-3 py-2 text-sm font-medium"
              disabled={status.kind === "loading"}
              onClick={() => void pause()}
            >
              Pause scouting
            </button>
          ) : null}
        </div>
      </div>

      {status.kind === "error" ? (
        <p role="alert" className="text-sm text-red-800">
          {status.message}
        </p>
      ) : null}
      {!data || !summary ? (
        <Card>
          <p role="status" className="text-sm text-lantern-muted">
            {status.kind === "loading"
              ? "Loading scouting status…"
              : "Scouting status is unavailable. Refresh to try again."}
          </p>
        </Card>
      ) : (
        <>
          <Card>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-lantern-muted">
                  UTC daily view · {summary.day}
                </p>
                <h3 className="mt-2 font-semibold">{summary.nextAction}</h3>
              </div>
              <StatusPill
                label={statusLabel[summary.state] ?? "Status unknown"}
                tone={statusTone[summary.state] ?? "neutral"}
              />
            </div>
            <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <dt className="text-xs text-lantern-muted">Source checks</dt>
                <dd className="mt-1 font-medium">
                  {summary.cycleCount ?? "Unavailable"}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-lantern-muted">
                  Checks in progress
                </dt>
                <dd className="mt-1 font-medium">{summary.activeCycleCount}</dd>
              </div>
              <div>
                <dt className="text-xs text-lantern-muted">New evidence</dt>
                <dd className="mt-1 font-medium">
                  {summary.newEvidenceCount ?? "Unavailable"}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-lantern-muted">
                  Duplicate evidence
                </dt>
                <dd className="mt-1 font-medium">
                  {summary.duplicateEvidenceCount ?? "Unavailable"}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-lantern-muted">New findings</dt>
                <dd className="mt-1 font-medium">
                  {summary.findingCount ?? "Not projected"}
                </dd>
              </div>
            </dl>
            <p className="mt-4 text-xs text-lantern-muted">
              {summary.coverage === "partial"
                ? "Daily history exceeded the bounded read. Exact totals and cost are unavailable. "
                : ""}
              Latest attempt {displayDate(summary.latestAttemptAt)} · latest
              source date {displayDate(summary.latestSourceAt)} · next check{" "}
              {displayDate(summary.nextDueAt)} · cost{" "}
              {summary.costMicros === null
                ? "unknown"
                : `${summary.costStatus}, ${summary.costMicros} micros`}
            </p>
          </Card>

          <div className="grid gap-4 md:grid-cols-3">
            <ChannelCard
              title="Public forums"
              readiness={forumReady ? "configured" : "access_needed"}
              detail={
                forumReady
                  ? "The saved application-scoped forum source is ready."
                  : forumBlocker
              }
              href={`${base}/setup?section=connections`}
            />
            <ChannelCard
              title="Reddit"
              readiness="access_needed"
              detail="Requires approved commercial Data API access and an application-scoped provider connection."
              href="https://support.reddithelp.com/hc/en-us/articles/14945211791892-Developer-Platform-Accessing-Reddit-Data"
              external
            />
            <ChannelCard
              title="X"
              readiness="access_needed"
              detail="Requires a scoped developer API read connection with available credits."
              href="https://docs.x.com/x-api/getting-started/pricing"
              external
            />
          </div>

          {data.readiness.blockers.length > 0 ? (
            <Card>
              <h3 className="font-semibold">Scouting readiness</h3>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-lantern-muted">
                {data.readiness.blockers.map((blocker) => (
                  <li key={blocker}>{blocker.replaceAll("_", " ")}</li>
                ))}
              </ul>
            </Card>
          ) : null}

          <MarketScoutingPolicyControls
            applicationId={applicationId}
            data={data}
            status={status}
            setStatus={setStatus}
            refresh={refresh}
          />

          {data.findings.length > 0 ? (
            <Card>
              <h3 className="font-semibold">Proposed findings</h3>
              <p className="mt-1 text-xs text-lantern-muted">
                Deterministic, low-confidence proposals. Review their source and
                product fit before making a decision.
              </p>
              <ul className="mt-3 space-y-3 text-sm">
                {data.findings.map((finding) => (
                  <li
                    key={finding.opportunityId}
                    className="rounded border border-lantern-border p-3"
                  >
                    <p className="font-medium">{finding.claim}</p>
                    <p className="mt-1 text-xs text-lantern-muted">
                      Rank {(finding.rank * 100).toFixed(0)} · source date{" "}
                      {finding.sourceDateUnknown
                        ? "unknown"
                        : displayDate(finding.sourceDate)}
                    </p>
                    <div className="mt-2 flex flex-wrap gap-3 text-xs">
                      <Link
                        className="underline underline-offset-2"
                        href={`${base}/evidence/${encodeURIComponent(finding.evidenceId)}`}
                      >
                        Review canonical evidence
                      </Link>
                      <a
                        className="underline underline-offset-2"
                        href={finding.sourceUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Open original discussion
                      </a>
                    </div>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
          {data.latest?.sources.some((source) => source.evidenceIds.length) ? (
            <Card>
              <h3 className="font-semibold">Canonical source evidence</h3>
              <ul className="mt-2 space-y-2 text-sm">
                {data.latest.sources.flatMap((source) =>
                  source.evidenceIds.map((evidenceId) => (
                    <li key={evidenceId}>
                      <Link
                        className="underline underline-offset-2"
                        href={`${base}/evidence/${encodeURIComponent(evidenceId)}`}
                      >
                        View evidence captured from {source.channel}
                      </Link>
                    </li>
                  )),
                )}
              </ul>
            </Card>
          ) : (
            <p className="text-sm text-lantern-muted">
              No source evidence is recorded in the latest cycle.
            </p>
          )}
        </>
      )}
    </section>
  );
}

function ChannelCard({
  title,
  readiness,
  detail,
  href,
  external = false,
}: {
  title: string;
  readiness: "configured" | "access_needed";
  detail: string;
  href: string;
  external?: boolean;
}) {
  return (
    <Card>
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">{title}</h3>
        <StatusPill
          label={readiness === "configured" ? "Configured" : "Access needed"}
          tone={readiness === "configured" ? "success" : "warning"}
        />
      </div>
      <p className="mt-3 text-sm text-lantern-muted">{detail}</p>
      {external ? (
        <a
          className="mt-3 inline-block text-sm font-medium underline underline-offset-2"
          href={href}
          target="_blank"
          rel="noreferrer"
        >
          Access requirements
        </a>
      ) : (
        <Link
          className="mt-3 inline-block text-sm font-medium underline underline-offset-2"
          href={href}
        >
          Configure sources
        </Link>
      )}
    </Card>
  );
}

type MarketScoutingActivationCommand = Extract<
  PayloadOperatorCommand,
  { type: "market_scouting.activate" }
>;

const marketScoutingFieldClass =
  "w-full rounded-xl border border-lantern-line-strong bg-white px-3 py-2 text-sm focus:border-lantern-moss focus:outline-none disabled:opacity-60";

function buildForumPolicy(
  connection: MarketScoutingStatus["forumConnections"][number],
  rawQueries: string,
  cadenceHours: number,
): MarketScoutingPolicyConfig {
  const origin = new URL(connection.accountIdentity);
  if (
    origin.protocol !== "https:" ||
    (origin.port !== "" && origin.port !== "443") ||
    origin.origin !== publicForumSourceProfile.origin ||
    origin.origin !== connection.accountIdentity ||
    origin.username !== "" ||
    origin.password !== "" ||
    origin.hash !== ""
  ) {
    throw new Error(
      "The saved connection must contain one exact HTTPS origin.",
    );
  }
  const queries = rawQueries
    .split(/[\n,]/)
    .map((query) => query.trim())
    .filter(Boolean);
  return MarketScoutingPolicyConfigSchema.parse({
    schemaVersion: 1,
    cadenceHours,
    sources: [
      {
        sourceId: publicForumSourceProfile.sourceId,
        channel: "forums",
        provider: publicForumProvider,
        connectionId: connection.id,
        allowedHosts: [...publicForumSourceProfile.allowedHosts],
        discoveryUrls: [...publicForumSourceProfile.discoveryUrls],
        queries,
        maxSearches: 12,
        maxPageReads: 20,
        maxCandidates: 50,
      },
    ],
    limits: {
      maxSearches: 12,
      maxPageReads: 20,
      maxCandidates: 50,
      maxCycleCostMicros: MARKET_SCOUTING_CYCLE_MAX_COST_MICROS,
      maxDailyCostMicros: MARKET_SCOUTING_DAILY_MAX_COST_MICROS,
    },
  });
}

function MarketScoutingPolicyControls({
  applicationId,
  data,
  status,
  setStatus,
  refresh,
}: {
  applicationId: string;
  data: MarketScoutingStatus;
  status: CommandStatus;
  setStatus: Dispatch<SetStateAction<CommandStatus>>;
  refresh: () => Promise<void>;
}) {
  const [connectionId, setConnectionId] = useState("");
  const [queries, setQueries] = useState("");
  const [cadenceHours, setCadenceHours] = useState(6);
  const [preview, setPreview] = useState<MarketScoutingPreviewResponse | null>(
    null,
  );
  const [previewConfig, setPreviewConfig] = useState<string | null>(null);
  const [pendingActivation, setPendingActivation] =
    useState<MarketScoutingActivationCommand | null>(null);
  const inFlight = useRef(false);
  const storageKey = `lantern:market-scouting-activation:${applicationId}`;
  const selectedConnection = data.forumConnections.find(
    (connection) => connection.id === connectionId,
  );
  useEffect(() => {
    if (!connectionId && data.forumConnections[0])
      setConnectionId(data.forumConnections[0].id);
  }, [connectionId, data.forumConnections]);
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(storageKey);
      if (!saved) return;
      const parsed = PayloadOperatorCommandSchema.parse(JSON.parse(saved));
      if (
        parsed.type === "market_scouting.activate" &&
        parsed.applicationId === applicationId
      )
        setPendingActivation(parsed);
      else sessionStorage.removeItem(storageKey);
    } catch {
      sessionStorage.removeItem(storageKey);
      setStatus({
        kind: "error",
        message:
          "The previous scouting activation could not be recovered. Refresh and inspect the saved policy before retrying.",
      });
    }
  }, [applicationId, setStatus, storageKey]);

  const config = (() => {
    if (data.policy?.lifecycle === "paused") return data.policy.config;
    if (!selectedConnection) return null;
    try {
      return buildForumPolicy(selectedConnection, queries, cadenceHours);
    } catch {
      return null;
    }
  })();
  const configFingerprint = config ? JSON.stringify(config) : null;
  const currentPreview =
    preview && previewConfig === configFingerprint ? preview : null;
  const clearPreview = () => {
    setPreview(null);
    setPreviewConfig(null);
  };
  const connectionReady =
    selectedConnection?.enabled === true &&
    selectedConnection.healthStatus === "healthy";

  async function preparePreview(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!config || inFlight.current) return;
    if (pendingActivation) {
      setStatus({
        kind: "error",
        message:
          "Resolve the saved activation request before previewing another configuration.",
      });
      return;
    }
    if (!data.policy && (!selectedConnection || !connectionReady)) {
      setStatus({
        kind: "error",
        message:
          "Enable the saved forum connection and complete its health check before previewing scouting.",
      });
      return;
    }
    inFlight.current = true;
    try {
      const outcome = await executeOperatorCommand(
        {
          type: "market_scouting.preview",
          applicationId: ApplicationIdSchema.parse(applicationId),
          input: { config },
        },
        setStatus,
      );
      if (!outcome.ok) return;
      const next = MarketScoutingPreviewResponseSchema.parse(
        resultFromBody(outcome.body),
      );
      setPreview(next);
      setPreviewConfig(JSON.stringify(next.config));
      setStatus({ kind: "idle" });
    } catch (error) {
      setStatus({
        kind: "error",
        message:
          error instanceof Error
            ? error.message
            : "Scouting policy preview could not be prepared.",
      });
    } finally {
      inFlight.current = false;
    }
  }

  async function activate() {
    if (!currentPreview?.activatable || inFlight.current) return;
    inFlight.current = true;
    try {
      let command = pendingActivation;
      if (
        command &&
        JSON.stringify(command.input.config) !== configFingerprint
      ) {
        setStatus({
          kind: "error",
          message:
            "A prior activation outcome is unresolved. Retry its saved request before changing scouting configuration.",
        });
        return;
      }
      if (!command) {
        command = {
          type: "market_scouting.activate",
          applicationId: ApplicationIdSchema.parse(applicationId),
          input: {
            requestId: crypto.randomUUID(),
            previewDigest: currentPreview.previewDigest,
            config: currentPreview.config,
          },
        };
        sessionStorage.setItem(storageKey, JSON.stringify(command));
        setPendingActivation(command);
      }
      const outcome = await executeOperatorCommand(command, setStatus);
      if (!isOutcomeUnknown(outcome)) {
        sessionStorage.removeItem(storageKey);
        setPendingActivation(null);
      }
      if (outcome.ok) await refresh();
    } catch (error) {
      setStatus({
        kind: "error",
        message:
          error instanceof Error
            ? error.message
            : "Scouting activation could not be submitted.",
      });
    } finally {
      inFlight.current = false;
    }
  }
  async function retryPendingActivation() {
    if (!pendingActivation || inFlight.current) return;
    inFlight.current = true;
    try {
      const outcome = await executeOperatorCommand(
        pendingActivation,
        setStatus,
      );
      if (!isOutcomeUnknown(outcome)) {
        sessionStorage.removeItem(storageKey);
        setPendingActivation(null);
      }
      if (outcome.ok || ("status" in outcome && outcome.status === 409))
        await refresh();
    } finally {
      inFlight.current = false;
    }
  }

  if (data.policy?.lifecycle === "active") return null;
  return (
    <Card>
      <h3 className="font-semibold">
        {data.policy
          ? "Resume community scouting"
          : "Set up community scouting"}
      </h3>
      {data.policy ? (
        <p className="mt-2 text-sm text-lantern-muted">
          Review the saved source policy before reactivating its scheduled
          checks.
        </p>
      ) : data.forumConnections.length === 0 ? (
        <p className="mt-2 text-sm text-lantern-muted">
          Create a disabled, application-scoped public forum connection in Setup
          first. Enable it and complete its health check before previewing.
        </p>
      ) : null}
      {!data.policy && data.forumConnections.length > 0 ? (
        <form
          className="mt-4 space-y-3"
          onSubmit={(event) => void preparePreview(event)}
        >
          <label className="block space-y-1 text-sm">
            <span>Application forum connection</span>
            <select
              className={marketScoutingFieldClass}
              value={connectionId}
              disabled={status.kind === "loading"}
              onChange={(event) => {
                setConnectionId(event.target.value);
                clearPreview();
              }}
            >
              {data.forumConnections.map((connection) => (
                <option key={connection.id} value={connection.id}>
                  {connection.displayName} · {connection.accountIdentity}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1 text-sm">
            <span>Public forum search queries</span>
            <textarea
              className={marketScoutingFieldClass}
              value={queries}
              placeholder="Enter one product-relevant query per line"
              required
              rows={3}
              disabled={status.kind === "loading"}
              onChange={(event) => {
                setQueries(event.target.value);
                clearPreview();
              }}
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span>Check interval</span>
            <select
              className={marketScoutingFieldClass}
              value={cadenceHours}
              disabled={status.kind === "loading"}
              onChange={(event) => {
                setCadenceHours(Number(event.target.value));
                clearPreview();
              }}
            >
              {[6, 12, 24].map((hours) => (
                <option key={hours} value={hours}>
                  Every {hours} hours
                </option>
              ))}
            </select>
          </label>
          {!connectionReady ? (
            <p role="status" className="text-sm text-lantern-muted">
              This connection is{" "}
              {selectedConnection?.enabled ? "not healthy" : "disabled"}. Enable
              it and check its health in Setup before previewing.{" "}
              <Link
                className="underline"
                href={`/applications/${encodeURIComponent(applicationId)}/setup?section=connections`}
              >
                Open connection setup
              </Link>
            </p>
          ) : null}
          <PolicyControlButton
            status={status}
            disabled={
              !connectionReady || !queries.trim() || pendingActivation !== null
            }
            label="Preview scouting policy"
          />
        </form>
      ) : null}
      {data.policy ? (
        <form className="mt-4" onSubmit={(event) => void preparePreview(event)}>
          <PolicyControlButton
            status={status}
            disabled={status.kind === "loading" || pendingActivation !== null}
            label="Preview saved policy"
          />
        </form>
      ) : null}
      {currentPreview ? (
        <div className="mt-4 space-y-3 border-t border-lantern-line pt-4">
          <h4 className="text-sm font-semibold">Previewed policy</h4>
          <p className="text-sm text-lantern-muted">
            Every {currentPreview.cadenceHours} hours · up to 12 searches, 20
            page reads, and 50 candidates · maximum $0.50 per cycle and $1.00
            per UTC day. No publication or model analysis is included.
          </p>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {currentPreview.sources.map((source) => (
              <li key={source.sourceId}>
                {source.channel} · {source.readiness.replaceAll("_", " ")}
                {source.reason ? ` · ${source.reason}` : ""}
              </li>
            ))}
          </ul>
          {currentPreview.blockers.length > 0 ? (
            <ul
              aria-label="Scouting activation blockers"
              className="list-disc space-y-1 pl-5 text-sm text-amber-800"
            >
              {currentPreview.blockers.map((blocker) => (
                <li key={blocker}>{blocker.replaceAll("_", " ")}</li>
              ))}
            </ul>
          ) : null}
          <button
            type="button"
            className="rounded-md bg-lantern-moss px-3.5 py-2 text-sm font-semibold text-white disabled:opacity-60"
            disabled={
              !currentPreview.activatable ||
              status.kind === "loading" ||
              (pendingActivation !== null &&
                JSON.stringify(pendingActivation.input.config) !==
                  configFingerprint)
            }
            onClick={() => void activate()}
          >
            {pendingActivation &&
            JSON.stringify(pendingActivation.input.config) === configFingerprint
              ? "Retry same activation request"
              : "Activate scheduled scouting"}
          </button>
          {pendingActivation ? (
            <p className="text-xs text-amber-800">
              The activation outcome is unresolved. Retry uses the same request
              ID.
            </p>
          ) : null}
        </div>
      ) : null}
      {pendingActivation &&
      (!currentPreview ||
        JSON.stringify(pendingActivation.input.config) !==
          configFingerprint) ? (
        <div className="mt-4 space-y-2 border-t border-lantern-line pt-4">
          <p role="status" className="text-sm text-amber-800">
            The saved activation outcome is unresolved. Retry uses its original
            request ID and reviewed configuration.
          </p>
          <button
            type="button"
            className="rounded-md border border-amber-700 px-3.5 py-2 text-sm font-semibold disabled:opacity-60"
            disabled={status.kind === "loading"}
            onClick={() => void retryPendingActivation()}
          >
            Retry saved activation request
          </button>
        </div>
      ) : null}
    </Card>
  );
}

function PolicyControlButton({
  status,
  disabled,
  label,
}: {
  status: CommandStatus;
  disabled: boolean;
  label: string;
}) {
  return (
    <button
      type="submit"
      className="rounded-md border border-lantern-line-strong bg-white px-3.5 py-2 text-sm font-semibold disabled:opacity-60"
      disabled={disabled || status.kind === "loading"}
    >
      {label}
    </button>
  );
}
