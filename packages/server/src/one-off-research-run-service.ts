import type { Run } from "@lantern/company-model";
import {
  ApplicationIdSchema,
  OneOffResearchRunInputSchema,
  type OneOffResearchRunInput,
} from "@lantern/contracts";
import type { ApplicationStore } from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { queueCapabilityRunWithoutConnection } from "./capability-run-queue.js";
import { missingApplication } from "./operator-command-helpers.js";
import type { RunControl } from "./routes/runs.js";

export class OneOffResearchRunStateError extends Error {
  override readonly name = "OneOffResearchRunStateError";
}

/** Staff-only, single-run admission; the worker remains authoritative for spend. */
export class OneOffResearchRunService {
  constructor(
    private readonly applications: Pick<ApplicationStore, "list" | "companyId">,
    private readonly runs: RunControl,
    private readonly audit: AuditRecorder,
  ) {}

  async queue(
    rawApplicationId: string,
    rawInput: OneOffResearchRunInput,
    actorId: string,
  ): Promise<Run> {
    const applicationId = ApplicationIdSchema.parse(rawApplicationId);
    const input = OneOffResearchRunInputSchema.parse(rawInput);
    const application = (await this.applications.list()).find(
      (candidate) => candidate.id === applicationId,
    );
    if (!application) throw missingApplication(applicationId);
    if (application.status !== "active") {
      throw new OneOffResearchRunStateError(
        "Only active applications can queue research",
      );
    }
    if (!application.controls.modelActionsEnabled) {
      throw new OneOffResearchRunStateError(
        "Model actions are disabled for this application",
      );
    }
    const companyId = await this.applications.companyId(applicationId);
    if (!companyId) throw missingApplication(applicationId);

    return queueCapabilityRunWithoutConnection({
      runControl: this.runs,
      audit: this.audit,
      companyId,
      applicationId,
      actorId,
      role: "researcher",
      capability: "marketing.research",
      input: {
        objective: input.objective,
        ...(input.sourceEvidenceId
          ? { sourceEvidenceId: input.sourceEvidenceId }
          : {}),
      },
      idempotencyKey: `research:once:${input.requestId}`,
      auditEventType: "research.run_once_queued",
      auditMessage: "One-off researcher run queued",
      auditMetadata: {
        requestId: input.requestId,
        ...(input.sourceEvidenceId
          ? { sourceEvidenceId: input.sourceEvidenceId }
          : {}),
      },
    });
  }
}
