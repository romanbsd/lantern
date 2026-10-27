"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { PostgresRunStore } from "@lantern/db";
import {
  GrowthMissionStatusSchema,
  PayloadOperatorCommandSchema,
  type PayloadOperatorCommand,
  type RunSchedule,
} from "@lantern/contracts";
import {
  executeOperatorCommand,
  isOutcomeUnknown,
  type CommandStatus,
} from "../operator-ui/command-response";
import { Card } from "../operator-ui/card";
export type MissionRun = Pick<
  NonNullable<Awaited<ReturnType<PostgresRunStore["get"]>>>,
  "id" | "applicationId" | "status" | "output"
>;

export function OperatorGrowthMission({
  applicationId,
  schedule,
  run,
}: {
  applicationId: string;
  schedule: RunSchedule | null;
  run: MissionRun | null;
}) {
  const router = useRouter();
  const [status, setStatus] = useState<CommandStatus>({ kind: "idle" });
  const [pending, setPending] = useState<PayloadOperatorCommand | null>(null);
  const [ready, setReady] = useState(false);
  const inFlight = useRef(false);
  const storageKey = `lantern:growth-mission:${applicationId}`;
  const scopedSchedule =
    schedule?.applicationId === applicationId ? schedule : null;
  const scopedRun = run?.applicationId === applicationId ? run : null;
  const parsed = GrowthMissionStatusSchema.safeParse(scopedRun?.output);
  const mission = parsed.success ? parsed.data : null;

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(storageKey);
      if (saved) {
        const command = PayloadOperatorCommandSchema.parse(JSON.parse(saved));
        if (
          !("applicationId" in command) ||
          command.applicationId !== applicationId ||
          !["growth_mission.start", "schedule.update"].includes(command.type)
        )
          throw new Error("Invalid saved mission command");
        setPending(command);
      }
      setReady(true);
    } catch {
      setStatus({
        kind: "error",
        message:
          "Cannot recover the mission command. Check browser storage before submitting again.",
      });
    }
  }, [applicationId, storageKey]);

  useEffect(() => {
    if (!scopedSchedule?.enabled || status.kind === "loading") return;
    const timer = setInterval(() => router.refresh(), 30_000);
    return () => clearInterval(timer);
  }, [scopedSchedule?.enabled, router, status.kind]);

  async function submit() {
    if (inFlight.current || !ready) return;
    inFlight.current = true;
    try {
      const command =
        pending ??
        PayloadOperatorCommandSchema.parse(
          scopedSchedule
            ? {
                type: "schedule.update",
                applicationId,
                scheduleId: scopedSchedule.id,
                expectedVersion: scopedSchedule.version,
                input: { enabled: !scopedSchedule.enabled },
              }
            : {
                type: "growth_mission.start",
                applicationId,
                input: { requestId: crypto.randomUUID() },
              },
        );
      sessionStorage.setItem(storageKey, JSON.stringify(command));
      setPending(command);
      const outcome = await executeOperatorCommand(command, setStatus);
      if (!isOutcomeUnknown(outcome)) {
        sessionStorage.removeItem(storageKey);
        setPending(null);
      }
      if (outcome.ok) {
        setStatus({
          kind: "success",
          message:
            "Mission schedule saved. Worker progress appears here after its next wake-up.",
        });
        router.refresh();
      }
    } catch (error) {
      setStatus({
        kind: "error",
        message:
          error instanceof Error ? error.message : "Mission command failed",
      });
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <Card>
      <h2 className="text-xl font-semibold">Autonomous growth mission</h2>
      <p className="mt-2 text-sm text-lantern-muted">
        Public Play evidence → research → concrete ASO draft → observation.
        Existing budgets and kill switches apply. No automatic publication.
      </p>
      <p className="mt-2">
        {scopedSchedule
          ? scopedSchedule.enabled
            ? "Schedule active"
            : "Schedule paused"
          : "Not started"}
      </p>
      {scopedSchedule?.enabled ? (
        <p className="text-sm">Next worker check: {scopedSchedule.nextRunAt}</p>
      ) : null}
      {mission ? (
        <>
          <p className="mt-2 font-medium">
            {mission.state.replaceAll("_", " ")}
          </p>
          <p className="text-sm">{mission.summary}</p>
          <p className="text-sm">
            Next evidence cycle: {mission.nextObservationAt}
          </p>
          {mission.blockers.map((blocker) => (
            <p key={blocker} role="note" className="mt-2 text-sm">
              {blocker}
            </p>
          ))}
          <ul>
            {mission.runIds.map((id) => (
              <li key={id}>
                <Link
                  className="text-sm underline"
                  href={`/applications/${applicationId}/runs/${id}`}
                >
                  Open mission stage {id}
                </Link>
              </li>
            ))}
          </ul>
        </>
      ) : scopedRun ? (
        <p className="mt-2 text-sm">
          Latest worker check: {scopedRun.status}.{" "}
          <Link
            className="underline"
            href={`/applications/${applicationId}/runs/${scopedRun.id}`}
          >
            Inspect check
          </Link>
        </p>
      ) : null}
      <button
        className="mt-3 rounded-md bg-lantern-moss px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
        type="button"
        disabled={!ready || status.kind === "loading"}
        onClick={() => void submit()}
      >
        {pending
          ? "Retry saved mission command"
          : scopedSchedule
            ? scopedSchedule.enabled
              ? "Pause mission"
              : "Resume mission"
            : "Start bounded mission"}
      </button>
      {status.kind !== "idle" ? (
        <p role="status" className="mt-2 text-sm">
          {status.kind === "loading" ? "Saving mission…" : status.message}
        </p>
      ) : null}
    </Card>
  );
}
