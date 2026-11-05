import type {
  DashboardApplication,
  DashboardOperationalAlert,
  DashboardPendingApproval,
} from "./dashboard-store.js";
import type { Run } from "@lantern/company-model";
import { GrowthMissionStatusSchema } from "@lantern/contracts";

export type AttentionKind =
  | "approval"
  | "alert"
  | "collection"
  | "failed_work"
  | "blocked_deliverable"
  | "listing_proposal"
  | "stale_listing_proposal"
  | "dead_letter"
  | "ready_to_activate"
  | "product_feedback"
  | "mission_input";

export type AttentionSeverity = "critical" | "error" | "warning" | "info";

export type AttentionItem = {
  id: string;
  applicationId: string | null;
  applicationName: string;
  kind: AttentionKind;
  severity: AttentionSeverity;
  title: string;
  href: string;
  occurredAt: string;
};

export type AttentionApplication = Pick<
  DashboardApplication,
  | "id"
  | "slug"
  | "name"
  | "onboardingState"
  | "monthlyLimitMicros"
  | "spentMicros"
  | "reservedMicros"
  | "work"
  | "measurement"
  | "lifecycle"
  | "lastActivityAt"
> & {
  lastFailedRunAt?: string | null;
  lastFailedRunId?: string | null;
  missionAttention?: MissionAttentionSummary;
};
export type MissionAttentionSummary = {
  runId: string;
  missionId: string | null;
  assessedAt: string;
  userInputCount: number;
  requiresSystemAttention: boolean;
  requiresSafetyReview: boolean;
};
export type ScopedMissionRun = Pick<Run, "id" | "applicationId" | "status"> & {
  output?: unknown;
  assessedAt: Date | string | null;
};
/** Classifies only the newest application-scoped growth mission root. */
export function summarizeMissionAttention(
  applicationId: string,
  run: ScopedMissionRun | null,
): MissionAttentionSummary | null {
  if (!applicationId.trim()) throw new Error("Application scope is required");
  if (!run) return null;
  if (!run.applicationId)
    throw new Error("Mission run application scope is required");
  if (run.applicationId !== applicationId) return null;
  const assessedAt =
    run.assessedAt instanceof Date
      ? run.assessedAt.toISOString()
      : run.assessedAt;
  if (!assessedAt) throw new Error("Mission run assessment time is required");
  if (run.status === "queued" || run.status === "running") {
    return {
      runId: run.id,
      missionId: null,
      assessedAt,
      userInputCount: 0,
      requiresSystemAttention: false,
      requiresSafetyReview: false,
    };
  }
  if (run.status !== "completed") {
    return {
      runId: run.id,
      missionId: null,
      assessedAt,
      userInputCount: 0,
      requiresSystemAttention: true,
      requiresSafetyReview: false,
    };
  }
  const mission = GrowthMissionStatusSchema.safeParse(run.output);
  if (!mission.success) {
    return {
      runId: run.id,
      missionId: null,
      assessedAt,
      userInputCount: 0,
      requiresSystemAttention: true,
      requiresSafetyReview: false,
    };
  }
  const safetyRequest = mission.data.requests.some(
    (request) => request.kind === "safety_pause",
  );
  const observing = mission.data.state === "observing";
  return {
    runId: run.id,
    missionId: mission.data.missionId,
    assessedAt,
    userInputCount:
      mission.data.state === "awaiting_input"
        ? mission.data.requests.filter(
            (request) => request.kind === "user_input",
          ).length
        : 0,
    requiresSystemAttention:
      mission.data.state === "blocked" ||
      (!observing &&
        mission.data.requests.some(
          (request) => request.kind === "system_failure",
        )),
    requiresSafetyReview: mission.data.state === "paused" || safetyRequest,
  };
}

export type RunFailureHistory = {
  applicationId: string;
  applicationName: string;
  count: number;
  lastFailedAt: string | null;
  lastFailedRunId: string | null;
};

/** Terminal run records are history, not the current execution/decision state. */
export function deriveRunFailureHistory(
  input: AttentionSources,
): RunFailureHistory[] {
  return input.applications
    .filter((app) => app.work.failedRuns > 0)
    .map((app) => ({
      applicationId: app.id,
      applicationName: app.name,
      count: app.work.failedRuns,
      lastFailedAt: app.lastFailedRunAt ?? null,
      lastFailedRunId: app.lastFailedRunId ?? null,
    }));
}

export type AttentionCampaign = {
  id: string;
  applicationId: string;
  name: string;
  updatedAt: string;
  deliverables: readonly {
    id: string;
    name: string;
    updatedAt: string;
    readiness: { state: string };
  }[];
};

export type AttentionListingProposal = {
  id: string;
  applicationId: string;
  platform: "apple_app_store" | "google_play";
  status: "current" | "stale";
  createdAt: string;
  resolved: boolean;
};

export type AttentionProductFeedback = {
  id: string;
  applicationId: string;
  category: string;
  status: "new" | "considering" | "planned" | "resolved" | "dismissed";
  priority: "low" | "normal" | "high" | "urgent";
  lifecycle: "active" | "redacted" | "deleted";
  occurredAt: string;
  updatedAt: string;
};

export type DeadLetteredProjection = {
  applicationId: string;
  applicationName: string;
  count: number;
  occurredAt: string;
};

export type AttentionSources = {
  generatedAt: string;
  applications: readonly AttentionApplication[];
  pendingApprovals: readonly DashboardPendingApproval[];
  operationalAlerts: readonly DashboardOperationalAlert[];
  campaigns: readonly AttentionCampaign[];
  storeListingProposals: readonly AttentionListingProposal[];
  productFeedback: readonly AttentionProductFeedback[];
  deadLetteredProjections: readonly DeadLetteredProjection[];
};

const severityRank: Readonly<Record<AttentionSeverity, number>> = {
  critical: 0,
  error: 1,
  warning: 2,
  info: 3,
};

export function deriveAttention(input: AttentionSources): AttentionItem[] {
  const applications = new Map(input.applications.map((app) => [app.id, app]));
  const items: AttentionItem[] = [];
  for (const app of input.applications) {
    const mission = app.missionAttention;
    if (!mission) continue;
    if (mission.requiresSystemAttention) {
      items.push({
        id: `mission-system:${app.id}:${mission.runId}`,
        applicationId: app.id,
        applicationName: app.name,
        kind: "alert",
        severity: "error",
        title: "Growth mission needs Lantern maintenance",
        href: `${applicationHref(app.id)}/runs/${mission.runId}`,
        occurredAt: mission.assessedAt,
      });
    } else if (mission.requiresSafetyReview) {
      items.push({
        id: `mission-safety:${app.id}:${mission.runId}`,
        applicationId: app.id,
        applicationName: app.name,
        kind: "alert",
        severity: "warning",
        title: "Growth mission is paused by safety controls",
        href: applicationHref(app.id),
        occurredAt: mission.assessedAt,
      });
    } else if (mission.userInputCount > 0) {
      const missionId = mission.missionId ?? mission.runId;
      items.push({
        id: `mission-input:${app.id}:${missionId}`,
        applicationId: app.id,
        applicationName: app.name,
        kind: "mission_input",
        severity: "warning",
        title: `Growth mission needs your input (${countLabel(mission.userInputCount, "request") ?? "requests"})`,
        href: applicationHref(app.id),
        occurredAt: mission.assessedAt,
      });
    }
  }

  for (const approval of input.pendingApprovals) {
    const application = requireApplication(
      applications,
      approval.applicationId,
    );
    items.push({
      id: `approval:${approval.approvalId}`,
      applicationId: application.id,
      applicationName: application.name,
      kind: "approval",
      severity: approvalSeverity(approval.risk),
      title: `${approval.subject} awaits approval`,
      href: "/approvals",
      occurredAt: approval.requestedAt,
    });
  }

  for (const alert of input.operationalAlerts) {
    if (alert.severity === "warning") continue;
    const application = alert.applicationId
      ? requireApplication(applications, alert.applicationId)
      : null;
    items.push({
      id: `alert:${alert.id}`,
      applicationId: application?.id ?? null,
      applicationName: application?.name ?? "Agent fleet",
      kind: "alert",
      severity: alert.severity,
      title: alert.message,
      href: application ? applicationHref(application.id) : "/agents",
      occurredAt: alert.lastSeenAt,
    });
  }

  for (const application of input.applications) {
    const lastActivityAt = application.lastActivityAt ?? input.generatedAt;
    for (const collection of application.measurement.collections) {
      if (collection.status !== "failed" && collection.status !== "stale") {
        continue;
      }
      items.push({
        id: `collection:${application.id}:${collection.provider}:${collection.stream}`,
        applicationId: application.id,
        applicationName: application.name,
        kind: "collection",
        severity: collection.status === "failed" ? "error" : "warning",
        title: `${collection.provider} ${collection.stream} collection is ${collection.status}`,
        href: `${applicationHref(application.id)}/measurement`,
        occurredAt: collection.lastAttemptAt,
      });
    }

    const failures = application.work.failedActions;
    if (failures > 0 || application.work.reconcilingActions > 0) {
      const details = [
        countLabel(application.work.failedActions, "failed action"),
        countLabel(application.work.reconcilingActions, "action reconciling"),
      ].filter((value): value is string => value !== null);
      items.push({
        id: `failed-work:${application.id}`,
        applicationId: application.id,
        applicationName: application.name,
        kind: "failed_work",
        severity: failures > 0 ? "error" : "warning",
        title: details.join(", "),
        href: applicationHref(application.id),
        occurredAt: lastActivityAt,
      });
    }

    if (application.onboardingState === "valid") {
      items.push({
        id: `ready-to-activate:${application.id}`,
        applicationId: application.id,
        applicationName: application.name,
        kind: "ready_to_activate",
        severity: "info",
        title: "Application setup is ready to activate",
        href: `${applicationHref(application.id)}/setup?section=profile`,
        occurredAt: lastActivityAt,
      });
    }
  }

  for (const campaign of input.campaigns) {
    const application = requireApplication(
      applications,
      campaign.applicationId,
    );
    for (const deliverable of campaign.deliverables) {
      if (deliverable.readiness.state !== "blocked") continue;
      items.push({
        id: `blocked-deliverable:${deliverable.id}`,
        applicationId: application.id,
        applicationName: application.name,
        kind: "blocked_deliverable",
        severity: "warning",
        title: `${campaign.name}: ${deliverable.name} is blocked`,
        href: `${applicationHref(application.id)}/campaigns`,
        occurredAt: deliverable.updatedAt || campaign.updatedAt,
      });
    }
  }

  for (const proposal of input.storeListingProposals) {
      if (proposal.resolved) continue;
    const application = requireApplication(
      applications,
      proposal.applicationId,
    );
    const stale = proposal.status === "stale";
    items.push({
      id: `listing-proposal:${proposal.id}`,
      applicationId: application.id,
      applicationName: application.name,
      kind: stale ? "stale_listing_proposal" : "listing_proposal",
      severity: stale ? "warning" : "info",
      title: `${platformName(proposal.platform)} listing proposal ${stale ? "is stale" : "awaits a decision"}`,
      href: `${applicationHref(application.id)}/listing`,
      occurredAt: proposal.createdAt,
    });
  }

  const seenProductFeedback = new Set<string>();
  for (const feedback of input.productFeedback) {
    if (!isActionableFeedback(feedback)) continue;
    const application = requireApplication(
      applications,
      feedback.applicationId,
    );
    if (seenProductFeedback.has(feedback.id)) continue;
    seenProductFeedback.add(feedback.id);
    items.push({
      id: `product-feedback:${feedback.id}`,
      applicationId: application.id,
      applicationName: application.name,
      kind: "product_feedback",
      severity:
        feedback.priority === "urgent"
          ? "error"
          : feedback.priority === "high"
            ? "warning"
            : "info",
      title: `${feedback.category.replaceAll("_", " ")} feedback needs triage`,
      href: `${applicationHref(application.id)}/learning`,
      occurredAt: feedback.updatedAt || feedback.occurredAt,
    });
  }

  for (const deadLetter of input.deadLetteredProjections) {
    const application = requireApplication(
      applications,
      deadLetter.applicationId,
    );
    if (deadLetter.count <= 0) continue;
    items.push({
      id: `dead-letter:${application.id}`,
      applicationId: application.id,
      applicationName: application.name,
      kind: "dead_letter",
      severity: "error",
      title: countLabel(deadLetter.count, "dead-lettered projection") ?? "",
      href: applicationHref(application.id),
      occurredAt: deadLetter.occurredAt,
    });
  }

  return items.sort(
    (left, right) =>
      severityRank[left.severity] - severityRank[right.severity] ||
      Date.parse(right.occurredAt) - Date.parse(left.occurredAt) ||
      left.id.localeCompare(right.id),
  );
}

function requireApplication(
  applications: ReadonlyMap<string, AttentionApplication>,
  applicationId: string,
): AttentionApplication {
  const application = applications.get(applicationId);
  if (!application) {
    throw new Error(
      `Attention source references unknown application ${applicationId}`,
    );
  }
  return application;
}

function applicationHref(applicationId: string): string {
  return `/applications/${encodeURIComponent(applicationId)}`;
}

function countLabel(count: number, singular: string): string | null {
  if (count <= 0) return null;
  return `${String(count)} ${singular}${count === 1 ? "" : "s"}`;
}

function approvalSeverity(risk: string): AttentionSeverity {
  if (risk === "critical" || risk === "prohibited" || risk === "3") {
    return "critical";
  }
  if (risk === "high" || risk === "2") return "error";
  return "warning";
}

function platformName(platform: AttentionListingProposal["platform"]): string {
  return platform === "google_play" ? "Google Play" : "Apple App Store";
}

function isActionableFeedback(feedback: AttentionProductFeedback): boolean {
  if (feedback.lifecycle !== "active") return false;
  if (feedback.status === "new") return true;
  return (
    feedback.status === "considering" &&
    (feedback.priority === "high" || feedback.priority === "urgent")
  );
}
