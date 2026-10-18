"use client";

import { useEffect, useRef, useState, type SubmitEvent } from "react";
import { useRouter } from "next/navigation";
import {
  CapabilityReliabilityConfigBodySchema,
  PayloadOperatorCommandSchema,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import type { CapabilityReliabilityOverviewItem } from "@lantern/db";
import { submitLanternCommand } from "../lantern-command-endpoint";
import { Card } from "../operator-ui/card";

const starterConfig = {
  capability: "",
  actionType: "",
  windowDays: 30,
  minCompletedActions: 20,
  maxFailureRateBps: 500,
  maxUnresolvedReconciliationRateBps: 500,
  maxSeriousIncidents: 0,
  minEvidenceCoverageBps: 8000,
  reviewer: null,
  outcomeConfidence: null,
  cost: null,
};
const starterConfigJson = () => JSON.stringify(starterConfig, null, 2);

function findConfigById(
  items: readonly CapabilityReliabilityOverviewItem[],
  id: string,
) {
  return items.find((item) => item.config.id === id);
}

function parseCommand(value: unknown): PayloadOperatorCommand {
  const parsed = PayloadOperatorCommandSchema.safeParse(value);
  if (!parsed.success)
    throw new Error(
      parsed.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; "),
    );
  return parsed.data;
}

export function prepareReliabilityConfigCommand(input: {
  applicationId: string;
  rawConfig: string;
  selectedConfigId: string;
  reason: string;
  requestId: string;
  items: readonly CapabilityReliabilityOverviewItem[];
}): PayloadOperatorCommand {
  const raw: unknown = JSON.parse(input.rawConfig);
  const parsed = CapabilityReliabilityConfigBodySchema.safeParse(raw);
  if (!parsed.success)
    throw new Error(
      parsed.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; "),
    );
  const config = parsed.data;
  const selected = findConfigById(input.items, input.selectedConfigId);
  if (input.selectedConfigId && !selected)
    throw new Error(
      "Selected configuration is no longer on this page. Refresh.",
    );
  if (
    selected &&
    (config.capability !== selected.config.config.capability ||
      config.actionType !== selected.config.config.actionType)
  )
    throw new Error("A revision must retain its capability and action type.");
  if (
    !selected &&
    input.items.some(
      (item) =>
        item.config.config.capability === config.capability &&
        item.config.config.actionType === config.actionType,
    )
  )
    throw new Error("Select the existing configuration to revise this tuple.");
  return parseCommand({
    type: "capability_reliability.config.create",
    applicationId: input.applicationId,
    input: {
      requestId: input.requestId,
      expectedActiveConfigId: selected?.config.id ?? null,
      config,
      reason: input.reason.trim(),
    },
  });
}

export function prepareReliabilityRecomputeCommand(input: {
  applicationId: string;
  item: CapabilityReliabilityOverviewItem;
  cutoff: string;
}): PayloadOperatorCommand {
  return parseCommand({
    type: "capability_reliability.recompute",
    applicationId: input.applicationId,
    input: {
      capability: input.item.config.config.capability,
      actionType: input.item.config.config.actionType,
      cutoff: input.cutoff,
    },
  });
}

export function serverAnchoredReliabilityCutoff(
  serverNow: string,
  elapsedMs: number,
): string {
  return new Date(Date.parse(serverNow) + Math.max(0, elapsedMs)).toISOString();
}

/** A retry replays the exact command, including request ID or cutoff. */
export function OperatorReliabilityControls({
  applicationId,
  items,
  serverNow,
}: {
  applicationId: string;
  items: readonly CapabilityReliabilityOverviewItem[];
  serverNow: string;
}) {
  const router = useRouter();
  const [selectedConfigId, setSelectedConfigId] = useState("");
  const [rawConfig, setRawConfig] = useState(starterConfigJson);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState<PayloadOperatorCommand | null>(null);
  const [review, setReview] = useState<PayloadOperatorCommand | null>(null);
  const inFlight = useRef(false);
  const monotonicStart = useRef<number | null>(null);

  useEffect(() => {
    monotonicStart.current = performance.now();
  }, [serverNow]);

  useEffect(() => {
    if (selectedConfigId && !findConfigById(items, selectedConfigId)) {
      setSelectedConfigId("");
      setRawConfig(starterConfigJson());
      setReason("");
    }
  }, [items, selectedConfigId]);

  function cutoffFromServerClock(): string {
    const elapsed =
      monotonicStart.current === null
        ? 0
        : performance.now() - monotonicStart.current;
    return serverAnchoredReliabilityCutoff(serverNow, elapsed);
  }

  async function submit(command: PayloadOperatorCommand) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessage("");
    try {
      const response = await submitLanternCommand(command);
      const body = (await response.json().catch(() => null)) as {
        result?: unknown;
        message?: string;
        error?: string;
        issues?: { message: string }[];
      } | null;
      if (!response.ok) {
        if (response.status < 500) setPending(null);
        else setPending(command);
        setMessage(
          body?.issues?.map((issue) => issue.message).join("; ") ??
            body?.message ??
            body?.error ??
            (response.status < 500
              ? `Command rejected (${String(response.status)}).`
              : `Command failed (${String(response.status)}); outcome uncertain if the server processed it.`),
        );
        return;
      }
      if (body?.result === null || body?.result === undefined)
        throw new Error("Command returned no result");
      setPending(null);
      if (command.type === "capability_reliability.config.create") {
        setSelectedConfigId("");
        setRawConfig(starterConfigJson());
        setReason("");
      }
      setMessage(
        command.type === "capability_reliability.recompute"
          ? "Scorecard computed. Refreshing the overview. This does not change authority."
          : "Configuration saved. Refreshing the overview. This does not change authority.",
      );
      router.refresh();
    } catch (error) {
      setPending(command);
      setMessage(
        `${error instanceof Error ? error.message : "Command failed"}. Outcome uncertain; retry the identical operation.`,
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function createConfig(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    try {
      setReview(
        prepareReliabilityConfigCommand({
          applicationId,
          rawConfig,
          selectedConfigId,
          reason,
          requestId: crypto.randomUUID(),
          items,
        }),
      );
      setMessage("");
    } catch (error) {
      if (error instanceof SyntaxError) {
        setMessage("Enter valid JSON for the configuration.");
      } else if (error instanceof Error) {
        setMessage(error.message);
      } else {
        setMessage("Invalid configuration");
      }
    }
  }

  return (
    <Card>
      <div className="space-y-4">
        <div>
          <h3 className="font-semibold">Operator controls</h3>
          <p className="text-sm text-lantern-ink/70">
            Configurations are versioned. Recompute records an advisory
            scorecard; neither operation grants authority or clears a kill.
          </p>
        </div>
        <form onSubmit={createConfig} className="space-y-3">
          <label className="block text-sm">
            Configuration
            <select
              className="mt-1 w-full rounded-md border p-2"
              value={selectedConfigId}
              disabled={busy || pending !== null || review !== null}
              onChange={(event) => {
                const id = event.target.value;
                setSelectedConfigId(id);
                const selected = findConfigById(items, id);
                setRawConfig(
                  selected
                    ? JSON.stringify(selected.config.config, null, 2)
                    : starterConfigJson(),
                );
                setMessage("");
              }}
            >
              <option value="">New capability/action type</option>
              {items.map((item) => (
                <option key={item.config.id} value={item.config.id}>
                  {item.config.config.capability} ·{" "}
                  {item.config.config.actionType} · v{item.config.version}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            Versioned thresholds (JSON)
            <textarea
              className="mt-1 min-h-56 w-full rounded-md border p-2 font-mono text-xs"
              value={rawConfig}
              disabled={busy || pending !== null || review !== null}
              onChange={(event) => setRawConfig(event.target.value)}
              spellCheck={false}
            />
          </label>
          <label className="block text-sm">
            Reason for this configuration
            <input
              className="mt-1 w-full rounded-md border p-2"
              value={reason}
              disabled={busy || pending !== null || review !== null}
              onChange={(event) => setReason(event.target.value)}
              required
            />
          </label>
          <button
            className="rounded-md bg-lantern-moss px-3 py-2 text-sm font-semibold text-white disabled:opacity-60"
            disabled={busy || pending !== null || review !== null}
            type="submit"
          >
            Review configuration revision
          </button>
        </form>
        {review?.type === "capability_reliability.config.create" ? (
          <div className="space-y-2 rounded-md border border-orange-400 p-3 text-sm">
            <p className="font-semibold">Review before saving</p>
            <p>
              {review.input.expectedActiveConfigId
                ? `Replace active config ${review.input.expectedActiveConfigId}`
                : "Create a new exact capability/action-type configuration"}
              . This changes future reliability evaluations, not authority.
            </p>
            {selectedConfigId ? (
              <details>
                <summary>Current configuration</summary>
                <pre className="overflow-auto text-xs">
                  {JSON.stringify(
                    findConfigById(items, selectedConfigId)?.config.config,
                    null,
                    2,
                  )}
                </pre>
              </details>
            ) : null}
            <p>Proposed configuration and reason:</p>
            <pre className="overflow-auto text-xs">
              {JSON.stringify(review.input.config, null, 2)}
            </pre>
            <p>{review.input.reason}</p>
            <div className="flex gap-2">
              <button
                type="button"
                className="rounded-md bg-lantern-moss px-3 py-2 font-semibold text-white disabled:opacity-60"
                disabled={busy}
                onClick={() => {
                  setReview(null);
                  void submit(review);
                }}
              >
                Confirm and save
              </button>
              <button
                type="button"
                className="rounded-md border px-3 py-2"
                disabled={busy}
                onClick={() => setReview(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        ) : null}
        {items.length > 0 ? (
          <div className="space-y-2 text-sm">
            <p className="font-medium">Recompute active scorecard</p>
            {items.map((item) => (
              <div
                key={item.config.id}
                className="flex items-center justify-between gap-2"
              >
                <span>
                  {item.config.config.capability} ·{" "}
                  {item.config.config.actionType}
                </span>
                <button
                  type="button"
                  className="rounded-md border px-3 py-1 disabled:opacity-60"
                  disabled={busy || pending !== null || review !== null}
                  onClick={() => {
                    try {
                      void submit(
                        prepareReliabilityRecomputeCommand({
                          applicationId,
                          item,
                          cutoff: cutoffFromServerClock(),
                        }),
                      );
                    } catch (error) {
                      setMessage(
                        error instanceof Error
                          ? error.message
                          : "Invalid recompute request",
                      );
                    }
                  }}
                >
                  Recompute
                </button>
              </div>
            ))}
          </div>
        ) : null}
        {pending ? (
          <div className="space-y-2">
            <p className="text-sm text-orange-800">
              Outcome uncertain. Check the active configuration or scorecard
              before abandoning this retry; the operation may have completed.
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                className="rounded-md border px-3 py-2 text-sm disabled:opacity-60"
                disabled={busy}
                onClick={() => void submit(pending)}
              >
                Retry identical operation
              </button>
              <button
                type="button"
                className="rounded-md border px-3 py-2 text-sm disabled:opacity-60"
                disabled={busy}
                onClick={() => {
                  setPending(null);
                  setMessage(
                    "Retry dismissed. Verify the resulting state before another write.",
                  );
                  router.refresh();
                }}
              >
                Dismiss retry
              </button>
            </div>
          </div>
        ) : null}
        {message ? (
          <p role="status" className="text-sm">
            {message}
          </p>
        ) : null}
      </div>
    </Card>
  );
}
