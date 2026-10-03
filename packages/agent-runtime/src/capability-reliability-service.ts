import {
  CapabilityAutonomyActorSchema,
  CapabilityReliabilityAuthorityChange,
  CapabilityActionTypeSchema,
  CapabilityNameSchema,
  CreateReliabilityConfigInputSchema,
  RecomputeReliabilityInputSchema,
  RecordReliabilityDecisionInputSchema,
  type CapabilityAutonomyActor,
  type CreateReliabilityConfigInput,
  type RecomputeReliabilityInput,
  type RecordReliabilityDecisionInput,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
import {
  CapabilityReliabilityNotFoundError,
  CapabilityReliabilityRefusedError,
  type PostgresCapabilityReliabilityStore,
} from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import {
  HistoryLimitSchema,
  type CapabilityAutonomyService,
} from "./capability-autonomy-service.js";

export type CapabilityReliabilityStore = Pick<
  PostgresCapabilityReliabilityStore,
  | "createConfig"
  | "activeConfig"
  | "activeActionTypes"
  | "recompute"
  | "currentScorecard"
  | "history"
  | "recordDecision"
  | "safetyReceipts"
  | "applicationExists"
>;

type Autonomy = Pick<CapabilityAutonomyService, "setKill" | "current">;

/**
 * The single seam for reliability configs, scorecards, and decisions.
 * Scorecards recommend; nothing here raises authority. The only authority
 * change it can make is a kill through the capability-autonomy seam.
 */
export class CapabilityReliabilityService {
  constructor(
    private readonly store: CapabilityReliabilityStore,
    private readonly autonomy: Autonomy,
    private readonly audit: AuditRecorder,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async createConfig(
    applicationId: string,
    raw: CreateReliabilityConfigInput,
    rawActor: CapabilityAutonomyActor,
  ) {
    const input = CreateReliabilityConfigInputSchema.parse(raw);
    const actor = CapabilityAutonomyActorSchema.parse(rawActor);
    const stored = await this.store.createConfig({
      applicationId,
      requestId: input.requestId,
      requestSha256: canonicalSha256({
        command: "config.create",
        applicationId,
        actor,
        expectedActiveConfigId: input.expectedActiveConfigId,
        config: input.config,
        reason: input.reason,
      }),
      expectedActiveConfigId: input.expectedActiveConfigId,
      config: input.config,
      configSha256: canonicalSha256(input.config),
      actor,
      reason: input.reason,
      now: this.now().toISOString(),
    });
    await this.record(
      "capability_reliability.config_created",
      actor,
      applicationId,
      {
        configId: stored.config.id,
        version: stored.config.version,
        capability: input.config.capability,
        actionType: input.config.actionType,
        configSha256: stored.config.configSha256,
        supersedesConfigId: stored.config.supersedesConfigId,
        requestId: input.requestId,
        replayed: stored.replayed,
      },
    );
    return stored;
  }

  async recompute(
    applicationId: string,
    raw: RecomputeReliabilityInput,
    rawActor: CapabilityAutonomyActor,
    trigger: "operator" | "safety_receipt" = "operator",
  ) {
    const input = RecomputeReliabilityInputSchema.parse(raw);
    const actor = CapabilityAutonomyActorSchema.parse(rawActor);
    const now = this.now();
    // A future cutoff would score a window whose records are not yet final.
    if (Date.parse(input.cutoff) > now.getTime())
      throw new CapabilityReliabilityRefusedError("cutoff_in_future");
    const stored = await this.store.recompute({
      applicationId,
      ...input,
      trigger,
      actor,
      now: now.toISOString(),
    });
    const { scorecard } = stored;
    await this.record(
      "capability_reliability.scorecard_computed",
      actor,
      applicationId,
      {
        scorecardId: scorecard.id,
        version: scorecard.version,
        capability: scorecard.capability,
        actionType: scorecard.actionType,
        configRevisionId: scorecard.configRevisionId,
        windowEnd: scorecard.windowEnd,
        recommendation: scorecard.evaluation.recommendation,
        reasons: scorecard.evaluation.reasons,
        sourceRecordsSha256: scorecard.sourceRecordsSha256,
        trigger,
        created: stored.created,
      },
      scorecard.evaluation.recommendation === "downgrade" ? "warn" : "info",
    );
    return stored;
  }

  /**
   * Records an operator decision. Promote and hold never change authority;
   * raising autonomy stays a separate human action on the autonomy service.
   * An accepted downgrade with applyKill kills the capability.
   */
  async recordDecision(
    applicationId: string,
    raw: RecordReliabilityDecisionInput,
    rawActor: CapabilityAutonomyActor,
  ) {
    const input = RecordReliabilityDecisionInputSchema.parse(raw);
    const actor = CapabilityAutonomyActorSchema.parse(rawActor);
    const stored = await this.store.recordDecision({
      applicationId,
      requestId: input.requestId,
      requestSha256: canonicalSha256({
        command: "decision.record",
        applicationId,
        actor,
        scorecardId: input.scorecardId,
        decision: input.decision,
        applyKill: input.applyKill,
        reason: input.reason,
      }),
      scorecardId: input.scorecardId,
      decision: input.decision,
      applyKill: input.applyKill,
      reason: input.reason,
      actor,
      now: this.now().toISOString(),
    });
    const { decision, scorecard } = stored;
    // Replays retry the same stored kill request, so a crash between the
    // decision and the kill converges without a second kill identity.
    const kill = decision.killRequestId
      ? await this.autonomy.setKill(
          applicationId,
          scorecard.capability,
          {
            requestId: decision.killRequestId,
            killed: true,
            reason:
              `Accepted reliability downgrade (scorecard ${scorecard.id}): ${decision.reason}`.slice(
                0,
                1000,
              ),
          },
          decision.decidedBy,
        )
      : null;
    await this.record(
      "capability_reliability.decision_recorded",
      actor,
      applicationId,
      {
        decisionId: decision.id,
        scorecardId: scorecard.id,
        capability: scorecard.capability,
        actionType: scorecard.actionType,
        recommendation: decision.recommendation,
        decision: decision.decision,
        capabilityKilled: kill !== null,
        requestId: input.requestId,
        replayed: stored.replayed,
      },
      kill ? "warn" : "info",
    );
    return {
      decision,
      scorecard,
      authorityChange: kill
        ? CapabilityReliabilityAuthorityChange.capabilityKilled
        : CapabilityReliabilityAuthorityChange.none,
      killControl: kill?.control ?? null,
      replayed: stored.replayed,
    };
  }

  /** Regenerates every active tuple of a capability after a safety kill. */
  async recomputeCapability(
    applicationId: string,
    capability: string,
    cutoff: string,
    actor: CapabilityAutonomyActor,
  ) {
    const actionTypes = await this.store.activeActionTypes(
      applicationId,
      capability,
    );
    const scorecards = [];
    for (const actionType of actionTypes)
      scorecards.push(
        (
          await this.recompute(
            applicationId,
            { capability, actionType, cutoff },
            actor,
            "safety_receipt",
          )
        ).scorecard,
      );
    return scorecards;
  }

  async current(applicationId: string, capability: string, actionType: string) {
    const tuple = await this.tuple(applicationId, capability, actionType);
    return this.store.currentScorecard(
      applicationId,
      tuple.capability,
      tuple.actionType,
    );
  }

  async history(
    applicationId: string,
    capability: string,
    actionType: string,
    limit: number,
  ) {
    const tuple = await this.tuple(applicationId, capability, actionType);
    return this.store.history(
      applicationId,
      tuple.capability,
      tuple.actionType,
      HistoryLimitSchema.parse(limit),
    );
  }

  async config(applicationId: string, capability: string, actionType: string) {
    const tuple = await this.tuple(applicationId, capability, actionType);
    return this.store.activeConfig(
      applicationId,
      tuple.capability,
      tuple.actionType,
    );
  }

  async safety(applicationId: string, capability: string, actionType: string) {
    const tuple = await this.tuple(applicationId, capability, actionType);
    const [{ killControl }, receipts] = await Promise.all([
      this.autonomy.current(applicationId, tuple.capability, tuple.actionType),
      this.store.safetyReceipts(applicationId, tuple.capability, 50),
    ]);
    return { killControl, receipts };
  }

  private async tuple(
    applicationId: string,
    capability: string,
    actionType: string,
  ) {
    if (!(await this.store.applicationExists(applicationId)))
      throw new CapabilityReliabilityNotFoundError("Application was not found");
    return {
      capability: CapabilityNameSchema.parse(capability),
      actionType: CapabilityActionTypeSchema.parse(actionType),
    };
  }

  private record(
    eventType: string,
    actor: CapabilityAutonomyActor,
    applicationId: string,
    metadata: Record<string, unknown>,
    level: "info" | "warn" = "info",
  ) {
    return this.audit({
      eventType,
      level,
      message: "Capability reliability command applied",
      applicationId,
      actor,
      metadata,
    });
  }
}
