import Link from "next/link";
import {
  GrowthMissionRequestSchema,
  GrowthMissionStatusSchema,
  type RunSchedule,
} from "@lantern/contracts";
import type { MissionRun } from "./OperatorGrowthMission";

export function getMissionAttention(
  applicationId: string,
  run: MissionRun | null | undefined,
  schedule?: RunSchedule | null,
) {
  const scopedRun = run?.applicationId === applicationId ? run : null;
  const parsed = GrowthMissionStatusSchema.safeParse(scopedRun?.output);
  const mission = parsed.success ? parsed.data : null;
  const failed =
    scopedRun != null &&
    ["failed", "dead_letter", "cancelled", "waiting"].includes(
      scopedRun.status,
    );
  const invalid = scopedRun?.status === "completed" && !parsed.success;
  const requests =
    failed || invalid
      ? [
          {
            key: "stage_failure" as const,
            action: "run" as const,
            kind: "system_failure" as const,
            runId: scopedRun.id,
            question: failed
              ? "The saved mission check did not complete successfully."
              : "The saved mission check has no valid status receipt.",
            reason:
              "System maintenance must inspect the saved check. No configuration answer is requested, and work will not be blindly retried.",
          },
        ]
      : (mission?.requests ?? []);
  const classifiedRequests = requests.map((request) =>
    GrowthMissionRequestSchema.parse(request),
  );
  const kind = missionAttentionKind(classifiedRequests);
  const scopedSchedule =
    schedule?.applicationId === applicationId ? schedule : null;
  const scheduleStatus =
    scopedSchedule === null
      ? ("unknown" as const)
      : scopedSchedule.enabled
        ? ("enabled" as const)
        : ("disabled" as const);
  const nextRunAt =
    scopedSchedule?.enabled &&
    Number.isFinite(Date.parse(scopedSchedule.nextRunAt))
      ? scopedSchedule.nextRunAt
      : null;
  return {
    requests: classifiedRequests,
    kind,
    nextAction: kind ? messages[kind].next : null,
    missionPaused: mission?.state === "paused",
    runId:
      failed || invalid ? scopedRun.id : (mission?.runIds[0] ?? scopedRun?.id),
    scheduleStatus,
    nextRunAt,
  };
}

const messages = {
  system_failure: {
    title: "System attention",
    owner: "Lantern maintenance",
    next: "Inspect saved work and diagnose the failure before any retry. No setup answer is requested.",
  },
  safety_pause: {
    title: "Safety pause",
    owner: "Authorized operator",
    next: "Review the existing safety controls. Lantern will not enable them or bypass approval on its own.",
  },
  user_input: {
    title: "Your input is needed",
    owner: "You",
    next: "Complete the specific request below. Lantern rechecks prerequisites automatically; you do not need to restart the mission.",
  },
  approval_required: {
    title: "Approval required",
    owner: "You",
    next: "Review the exact saved proposal before deciding. No approval is granted by a worker check.",
  },
  awaiting_data: {
    title: "Waiting for reporting data",
    owner: "Data provider",
    next: "No new answer is needed. Lantern rechecks available observations; missing data is not zero activity.",
  },
};
type ClassifiedRequest = ReturnType<typeof GrowthMissionRequestSchema.parse>;
export function missionAttentionKind(requests: ClassifiedRequest[]) {
  const order = [
    "system_failure",
    "safety_pause",
    "user_input",
    "approval_required",
    "awaiting_data",
  ] as const;
  return (
    order.find((candidate) =>
      requests.some((request) => request.kind === candidate),
    ) ?? null
  );
}

export function MissionAttention({
  applicationId,
  attention,
  showSchedule = true,
}: {
  applicationId: string;
  attention: ReturnType<typeof getMissionAttention>;
  showSchedule?: boolean;
}) {
  if (!attention.requests.length) return null;
  return (
    <section className="space-y-5" aria-label="Mission next steps">
      {showSchedule ? (
        <p className="text-sm text-lantern-muted">
          {attention.scheduleStatus === "unknown" ? (
            "Next scheduled status check: unknown; no application-scoped schedule is available."
          ) : attention.scheduleStatus === "disabled" ? (
            "Next scheduled status check: disabled."
          ) : attention.nextRunAt ? (
            <>
              Next scheduled status check:{" "}
              <time dateTime={attention.nextRunAt}>
                {new Date(attention.nextRunAt).toLocaleString("en-GB", {
                  timeZone: "UTC",
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </time>{" "}
              UTC.
            </>
          ) : (
            "Next scheduled status check: unknown; the enabled schedule has no valid reported time."
          )}
        </p>
      ) : null}
      {Object.entries(messages).map(([kind, message]) => {
        const requests = attention.requests.filter(
          (request) => request.kind === kind,
        );
        if (!requests.length) return null;
        return (
          <section key={kind} className="space-y-2" aria-label={message.title}>
            <h3 className="text-lg font-semibold">{message.title}</h3>
            <p className="text-sm">
              Action owner: {message.owner}.{" "}
              {attention.missionPaused
                ? attention.scheduleStatus === "enabled"
                  ? "The saved mission is paused. This scheduled status check will not resume it, retry work, advance stages, or grant approval."
                  : "The saved mission is paused; it will not retry work, advance stages, or grant approval automatically."
                : message.next}
            </p>
            {requests.map((request) => {
              const savedRunId = request.runId ?? attention.runId;
              return (
                <div key={request.key} className="space-y-1">
                  <p className="text-sm font-medium">{request.question}</p>
                  <p className="max-w-prose text-sm text-lantern-muted">
                    {request.reason}
                  </p>
                  <Link
                    className="inline-block text-sm underline underline-offset-4"
                    href={
                      request.action === "run" && savedRunId
                        ? `/applications/${applicationId}/runs/${savedRunId}`
                        : `/applications/${applicationId}/${request.action === "run" ? "autonomy/recovery" : request.action}${request.key === "verified_claims" ? "?section=profile" : ""}`
                    }
                  >
                    {request.action === "run"
                      ? "Inspect saved work"
                      : request.action === "setup"
                        ? "Open required setup"
                        : request.action === "listing"
                          ? "Review saved listing"
                          : "View measurement coverage"}
                  </Link>
                </div>
              );
            })}
          </section>
        );
      })}
    </section>
  );
}
