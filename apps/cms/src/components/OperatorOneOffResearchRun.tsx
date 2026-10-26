"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { ApplicationOverview } from "@lantern/db";
import {
  ApplicationIdSchema,
  OneOffResearchRunInputSchema,
  PayloadOperatorCommandSchema,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import {
  executeOperatorCommand,
  isOutcomeUnknown,
  type CommandStatus,
} from "../operator-ui/command-response";
import { ConfirmPanel } from "../operator-ui/confirm-panel";
import { formatMicrosAsUsd } from "../operator-ui/money";
import { Card } from "../operator-ui/card";

type ResearchOverview = Pick<
  ApplicationOverview,
  "id" | "name" | "status" | "controls" | "monthlyLimitMicros" | "spentMicros"
>;
type Stage = "edit" | "review" | "uncertain" | "queued";
type QueuedRun = { id: string; status: string };

function defaultObjective(name: string): string {
  return `Analyze current public market evidence for ${name}. Separate source facts from inference, identify one falsifiable promotion hypothesis, and propose no external action.`;
}

function runFromBody(body: unknown): QueuedRun | null {
  if (!body || typeof body !== "object") return null;
  const result = (body as { result?: unknown }).result;
  if (!result || typeof result !== "object") return null;
  const { id, status } = result as { id?: unknown; status?: unknown };
  return typeof id === "string" && typeof status === "string"
    ? { id, status }
    : null;
}

export function OperatorOneOffResearchRun({
  overview,
}: {
  overview: ResearchOverview;
}) {
  const [objective, setObjective] = useState(defaultObjective(overview.name));
  const [stage, setStage] = useState<Stage>("edit");
  const [status, setStatus] = useState<CommandStatus>({ kind: "idle" });
  const [queuedRun, setQueuedRun] = useState<QueuedRun | null>(null);
  const [storageReady, setStorageReady] = useState(false);
  const [pending, setPending] = useState<Extract<
    PayloadOperatorCommand,
    { type: "research.run_once" }
  > | null>(null);
  const inFlight = useRef(false);
  const currentApplicationId = useRef(overview.id);
  const storageKey = `lantern:research.run_once:${overview.id}`;
  const canQueue =
    storageReady &&
    overview.status === "active" &&
    overview.controls.modelActionsEnabled;

  useEffect(() => {
    currentApplicationId.current = overview.id;
    setPending(null);
    setQueuedRun(null);
    setObjective(defaultObjective(overview.name));
    setStage("edit");
    setStorageReady(false);
    try {
      const stored = sessionStorage.getItem(storageKey);
      if (stored) {
        const parsed = PayloadOperatorCommandSchema.safeParse(
          JSON.parse(stored),
        );
        if (
          !parsed.success ||
          parsed.data.type !== "research.run_once" ||
          parsed.data.applicationId !== overview.id
        ) {
          throw new Error("Saved research request is invalid");
        }
        setPending(parsed.data);
        setObjective(parsed.data.input.objective);
        setStage("uncertain");
      }
      setStorageReady(true);
    } catch {
      setStatus({
        kind: "error",
        message:
          "Cannot recover the saved request in this tab. Check browser session storage before submitting again.",
      });
    }
  }, [overview.id, overview.name, storageKey]);

  function review() {
    const parsed = OneOffResearchRunInputSchema.safeParse({
      objective,
    });
    if (!parsed.success) {
      setStatus({
        kind: "error",
        message: "Enter a 20–1,000 character objective.",
      });
      return;
    }
    setPending({
      type: "research.run_once",
      applicationId: ApplicationIdSchema.parse(overview.id),
      requestId:
        pending?.input.objective === parsed.data.objective
          ? pending.requestId
          : crypto.randomUUID(),
      input: parsed.data,
    });
    setStatus({ kind: "idle" });
    setStage("review");
  }

  async function dispatch() {
    if (inFlight.current || !pending) return;
    if (pending.applicationId !== overview.id) {
      setStatus({
        kind: "error",
        message:
          "Application changed. Review this application before submitting.",
      });
      setPending(null);
      setStage("edit");
      return;
    }
    inFlight.current = true;
    const command = pending;
    try {
      try {
        sessionStorage.setItem(storageKey, JSON.stringify(command));
      } catch {
        setStatus({
          kind: "error",
          message:
            "Cannot save the request for safe retry. No run was submitted.",
        });
        return;
      }
      const outcome = await executeOperatorCommand(command, (nextStatus) => {
        if (currentApplicationId.current === command.applicationId) {
          setStatus(nextStatus);
        }
      });
      if (currentApplicationId.current !== command.applicationId) {
        if (outcome.ok && runFromBody(outcome.body)) {
          try {
            sessionStorage.removeItem(storageKey);
          } catch {
            // The known result can only replay the same scoped request.
          }
        }
        return;
      }
      if (outcome.ok) {
        const run = runFromBody(outcome.body);
        if (!run) {
          setStatus({
            kind: "error",
            message:
              "The queue response lacked a run receipt. Retry the same request; do not create another.",
          });
          setStage("uncertain");
          return;
        }
        setQueuedRun(run);
        try {
          sessionStorage.removeItem(storageKey);
        } catch {
          // The known run receipt remains visible; a stale saved command can only replay it.
        }
        setPending(null);
        setStatus({ kind: "success", message: "Researcher run queued." });
        setStage("queued");
      } else if (isOutcomeUnknown(outcome)) {
        setStage("uncertain");
      } else {
        setStage("edit");
      }
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <Card>
      <h2 className="text-lg font-semibold">One-off market research</h2>
      <p className="mt-2 text-sm text-lantern-muted">
        Queues one application-scoped researcher turn. It cannot publish,
        message customers, release builds, or create a recurring schedule.
        Current application limit:{" "}
        {formatMicrosAsUsd(overview.monthlyLimitMicros)}; settled spend:{" "}
        {formatMicrosAsUsd(overview.spentMicros)}.
      </p>
      {!canQueue ? (
        <p className="mt-3 text-sm text-amber-800">
          Activate this application and enable model actions before queuing.
        </p>
      ) : null}
      {stage === "edit" ? (
        <div className="mt-4 space-y-3">
          <label
            className="block text-sm font-medium"
            htmlFor={`research-objective-${overview.id}`}
          >
            Research objective
          </label>
          <textarea
            id={`research-objective-${overview.id}`}
            value={objective}
            maxLength={1_000}
            rows={4}
            onChange={(event) => setObjective(event.target.value)}
            className="w-full rounded-md border border-lantern-line bg-white p-2 text-sm"
          />
          <button
            type="button"
            disabled={!canQueue}
            onClick={review}
            className="rounded-md bg-lantern-moss px-3.5 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60"
          >
            Review one-off run
          </button>
        </div>
      ) : null}
      {stage === "review" && pending ? (
        <div className="mt-4">
          <p className="text-sm text-lantern-muted">
            Objective: {pending.input.objective}
          </p>
          <ConfirmPanel
            question={`Queue one researcher turn for ${overview.name}?`}
            detail="Role researcher · marketing.research · one run only. Existing budget and kill switches still govern execution."
            confirmLabel="Queue researcher run"
            disabled={status.kind === "loading"}
            onConfirm={() => void dispatch()}
            onCancel={() => {
              try {
                sessionStorage.removeItem(storageKey);
              } catch {
                setStatus({
                  kind: "error",
                  message: "Could not clear the saved request.",
                });
                return;
              }
              setPending(null);
              setStage("edit");
            }}
          />
        </div>
      ) : null}
      {stage === "uncertain" ? (
        <div className="mt-4 space-y-2">
          <p className="text-sm text-amber-800">
            Queue outcome is unknown. Retrying uses the exact same request ID;
            do not start a new run.
          </p>
          <button
            type="button"
            disabled={status.kind === "loading"}
            onClick={() => void dispatch()}
            className="rounded-md bg-lantern-moss px-3.5 py-2 text-sm font-semibold text-white disabled:opacity-60"
          >
            Retry same request
          </button>
        </div>
      ) : null}
      {queuedRun ? (
        <p className="mt-4 text-sm" role="status">
          Run {queuedRun.id}: {queuedRun.status}.{" "}
          <Link
            className="underline"
            href={`/applications/${encodeURIComponent(overview.id)}/runs/${encodeURIComponent(queuedRun.id)}`}
          >
            Open run status
          </Link>
        </p>
      ) : null}
      {status.kind === "error" ? (
        <p className="mt-3 text-sm text-rose-700" role="alert">
          {status.message}
        </p>
      ) : null}
    </Card>
  );
}
