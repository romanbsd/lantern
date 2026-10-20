import {
  ApplicationIdSchema,
  SupportProductSignalExtractLabelInputSchema,
  SupportProductSignalExtractLabelsInputSchema,
  SupportProductSignalExtractLabelsOutputSchema,
  supportProductSignalExtractLabelsCapability,
  type SupportProductSignalExtractLabelInput,
} from "@lantern/contracts";
import {
  type ApplicationStore,
  ApplicationNotFoundError,
  SupportProductSignalConflictError,
  type PostgresSupportProductSignalStore,
} from "@lantern/db";
import type { JsonValue } from "@lantern/company-model";
import type { AuditRecorder } from "@lantern/observability";
import type { LanternLogger } from "@lantern/observability";
import { SupportProductSignalPolicyError } from "@lantern/core";
import { NonRetryableAgentError } from "./execution-error.js";
import type {
  AgentCapabilityHandler,
  AgentWorkerRuntime,
} from "./worker-runtime.js";

type Signal = Awaited<
  ReturnType<PostgresSupportProductSignalStore["extractLabel"]>
>;
type AuditActor = { kind: "human" | "service"; id: string };

export type SupportLabelExtractionPorts = {
  applications: Pick<ApplicationStore, "companyId">;
  signals: Pick<PostgresSupportProductSignalStore, "extractLabel">;
  audit: AuditRecorder;
};

export type SupportLabelAutomationContext = {
  runId: string;
  companyId: string;
};

export async function extractSupportProductLabel(
  ports: SupportLabelExtractionPorts,
  applicationId: string,
  rawInput: SupportProductSignalExtractLabelInput,
  actor: AuditActor,
  automation?: SupportLabelAutomationContext,
): Promise<Signal> {
  const input = SupportProductSignalExtractLabelInputSchema.parse(rawInput);
  const scopedApplicationId = ApplicationIdSchema.parse(applicationId);
  const companyId = await ports.applications.companyId(scopedApplicationId);
  if (!companyId)
    throw new ApplicationNotFoundError(
      `Application ${applicationId} not found`,
    );
  if (automation && automation.companyId !== companyId) {
    throw new ApplicationNotFoundError("Application run scope does not match");
  }
  const signal = await ports.signals.extractLabel(
    scopedApplicationId,
    input,
    actor.id,
    automation,
  );
  await ports.audit({
    eventType: "support_product_signal.label_extracted",
    message: "Support product signal mutation recorded",
    companyId,
    applicationId: scopedApplicationId,
    ...(automation ? { runId: automation.runId } : {}),
    actor,
    metadata: {
      signalId: signal.id,
      canonicalSha256: signal.canonicalSha256,
      evidenceCount: signal.sourceEvidenceIds.length,
      signalKind: signal.signalKind,
      extractorId: signal.extractor.id,
      extractorRevision: signal.extractor.revision,
    },
  });
  return signal;
}

export type SupportLabelExtractionHandlerDependencies = Omit<
  SupportLabelExtractionPorts,
  "signals"
> & {
  signals: Pick<
    PostgresSupportProductSignalStore,
    "extractLabel" | "listLabelCandidates"
  >;
  logger: LanternLogger;
};

export function createSupportLabelExtractionHandler(
  dependencies: SupportLabelExtractionHandlerDependencies,
): AgentCapabilityHandler {
  return async ({ run, progress, isCancellationRequested }) => {
    const parsed = SupportProductSignalExtractLabelsInputSchema.safeParse(
      run.input,
    );
    if (!parsed.success) {
      throw new NonRetryableAgentError(
        "Queued support label extraction input invalid",
        {
          cause: parsed.error,
        },
      );
    }
    const automation = { runId: run.id, companyId: run.companyId };
    const actualCompanyId = await dependencies.applications.companyId(
      ApplicationIdSchema.parse(run.applicationId),
    );
    if (actualCompanyId !== run.companyId) {
      throw new ApplicationNotFoundError(
        "Application run scope does not match",
      );
    }
    let candidates;
    try {
      candidates = await dependencies.signals.listLabelCandidates(
        run.applicationId,
        parsed.data.endpointId,
        parsed.data.limit,
        automation,
      );
    } catch (error) {
      if (!(error instanceof SupportProductSignalPolicyError)) throw error;
      if (error.code === "support_label_platform_stopped") {
        dependencies.logger.warn(
          {
            eventType: "support_product_signal.label_extraction_stopped",
            applicationId: run.applicationId,
            companyId: run.companyId,
            runId: run.id,
            reasonCode: error.code,
          },
          "Support label extraction stopped by platform policy",
        );
        return stoppedOutput("platform_stopped");
      }
      if (error.code === "support_label_capability_killed") {
        dependencies.logger.warn(
          {
            eventType: "support_product_signal.label_extraction_stopped",
            applicationId: run.applicationId,
            companyId: run.companyId,
            runId: run.id,
            reasonCode: error.code,
          },
          "Support label extraction stopped by capability kill switch",
        );
        return stoppedOutput("capability_killed");
      }
      throw error;
    }
    const signalIds: string[] = [];
    let processedCount = 0;
    let refusedCount = 0;
    let stoppedReason:
      "cancelled" | "platform_stopped" | "capability_killed" | null = null;
    for (const candidate of candidates) {
      if (await isCancellationRequested()) {
        stoppedReason = "cancelled";
        break;
      }
      try {
        const signal = await extractSupportProductLabel(
          dependencies,
          run.applicationId,
          candidate,
          { kind: "service", id: `support-label-extractor:${run.id}` },
          automation,
        );
        signalIds.push(signal.id);
        processedCount += 1;
        await progress({
          stage: "support_labels_extracted",
          signalId: signal.id,
          processedCount,
        });
      } catch (error) {
        if (error instanceof SupportProductSignalConflictError) {
          refusedCount += 1;
          dependencies.logger.warn(
            {
              eventType: "support_product_signal.label_extraction_refused",
              applicationId: run.applicationId,
              companyId: run.companyId,
              runId: run.id,
              reasonCode: "case_conflict",
            },
            "Support label candidate conflicted with an existing case",
          );
          continue;
        }
        if (!(error instanceof SupportProductSignalPolicyError)) throw error;
        if (error.code === "support_label_platform_stopped") {
          stoppedReason = "platform_stopped";
          dependencies.logger.warn(
            {
              eventType: "support_product_signal.label_extraction_stopped",
              applicationId: run.applicationId,
              companyId: run.companyId,
              runId: run.id,
              reasonCode: error.code,
            },
            "Support label extraction stopped by platform control",
          );
          break;
        }
        if (error.code === "support_label_capability_killed") {
          stoppedReason = "capability_killed";
          dependencies.logger.warn(
            {
              eventType: "support_product_signal.label_extraction_stopped",
              applicationId: run.applicationId,
              companyId: run.companyId,
              runId: run.id,
              reasonCode: error.code,
            },
            "Support label extraction stopped by capability control",
          );
          break;
        }
        if (error.code === "support_label_run_inactive") {
          if (await isCancellationRequested()) {
            stoppedReason = "cancelled";
            break;
          }
          throw error;
        }
        if (
          ![
            "support_label_source_ineligible",
            "support_label_source_stale",
            "support_label_missing",
            "invalidated_evidence",
          ].includes(error.code)
        )
          throw error;
        refusedCount += 1;
        dependencies.logger.warn(
          {
            eventType: "support_product_signal.label_extraction_refused",
            applicationId: run.applicationId,
            companyId: run.companyId,
            runId: run.id,
            reasonCode: error.code,
          },
          "Support label candidate was refused by current source policy",
        );
      }
    }
    return SupportProductSignalExtractLabelsOutputSchema.parse({
      signalIds,
      candidateCount: candidates.length,
      processedCount,
      refusedCount,
      stoppedReason,
    });
  };
}

export function registerSupportLabelExtractionCapability(
  runtime: AgentWorkerRuntime,
  dependencies: SupportLabelExtractionHandlerDependencies,
): void {
  runtime.register(
    supportProductSignalExtractLabelsCapability,
    createSupportLabelExtractionHandler(dependencies),
  );
}

function stoppedOutput(
  stoppedReason: "platform_stopped" | "capability_killed",
): JsonValue {
  return SupportProductSignalExtractLabelsOutputSchema.parse({
    signalIds: [],
    candidateCount: 0,
    processedCount: 0,
    refusedCount: 0,
    stoppedReason,
  });
}
