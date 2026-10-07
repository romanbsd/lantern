import { z } from "zod";
import { MoneyMicrosSchema } from "./budgets.js";
import { CapabilityNameSchema, IsoDateTimeSchema } from "./common.js";
export { CapabilityNameSchema } from "./common.js";
import { ApplicationIdSchema } from "./identifiers.js";

/**
 * M13-S01a: versioned, application-scoped capability-autonomy policy.
 * Levels are ordered from least to most authority.
 */
export const AutonomyLevels = [
  "observe",
  "propose",
  "draft",
  "low_risk_execute",
  "bounded_spend",
] as const;
export const AutonomyLevelSchema = z.enum(AutonomyLevels);
export type AutonomyLevel = z.infer<typeof AutonomyLevelSchema>;

/** Levels that may act without a human: every level from low_risk_execute up. */
export const autonomyLevelExecutes = (level: AutonomyLevel) =>
  AutonomyLevels.indexOf(level) >= AutonomyLevels.indexOf("low_risk_execute");

export const CapabilityAutonomyImpactClassSchema = z.enum([
  "read_only",
  "draft",
  "external_mutation",
]);
export type CapabilityAutonomyImpactClass = z.infer<
  typeof CapabilityAutonomyImpactClassSchema
>;

/** Same integer scale as external_actions.risk_class (0 through 4). */
export const CapabilityAutonomyRiskClassSchema = z.number().int().min(0).max(4);

export const AudienceClassSchema = z.enum([
  "none",
  "internal",
  "testers",
  "existing_users",
  "public",
]);
export type AudienceClass = z.infer<typeof AudienceClassSchema>;

export const PolicyRevisionStatusSchema = z.enum([
  "draft",
  "active",
  "retired",
]);
export type PolicyRevisionStatus = z.infer<typeof PolicyRevisionStatusSchema>;

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

export const CapabilityActionTypeSchema = CapabilityNameSchema;

const LocalStartTimeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
// "24:00" closes a window at midnight; it can never start one.
const LocalEndTimeSchema = z.union([LocalStartTimeSchema, z.literal("24:00")]);

/** ISO weekdays (1 = Monday); start inclusive, end exclusive, no wrap. */
export const AutonomyTimeWindowSchema = z
  .object({
    daysOfWeek: z
      .array(z.number().int().min(1).max(7))
      .min(1)
      .max(7)
      .refine((days) => new Set(days).size === days.length, "Duplicate day"),
    start: LocalStartTimeSchema,
    end: LocalEndTimeSchema,
  })
  .strict()
  .refine((window) => window.start < window.end, {
    message: "Window end must follow start; split overnight windows in two",
  });
export type AutonomyTimeWindow = z.infer<typeof AutonomyTimeWindowSchema>;

export function isIanaTimeZone(value: string): boolean {
  try {
    // Canonical IANA names only (no aliases, no raw offsets), so one zone
    // has one spelling and one digest.
    return (
      !/^[+-]/.test(value) &&
      new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions()
        .timeZone === value
    );
  } catch {
    return false;
  }
}

export const AutonomyTimeWindowsSchema = z
  .object({
    timezone: z.string().min(1).max(64).refine(isIanaTimeZone, {
      message: "Unknown IANA timezone",
    }),
    windows: z.array(AutonomyTimeWindowSchema).min(1).max(28),
  })
  .strict();
export type AutonomyTimeWindows = z.infer<typeof AutonomyTimeWindowsSchema>;

export const AutonomyEvidenceRequirementSchema = z
  .object({
    minimumCount: z.number().int().min(0).max(100),
    maxAgeSeconds: z
      .number()
      .int()
      .min(1)
      .max(366 * 24 * 3600),
  })
  .strict();

export const RollingSpendCeilingSchema = z
  .object({
    ceilingMicros: MoneyMicrosSchema,
    periodDays: z.number().int().min(1).max(366),
  })
  .strict();

/** Internal accounting input, never accepted from an operator/model proposal. */
export const AutonomyRollingSpendSnapshotSchema = z
  .object({
    snapshotId: z.uuid(),
    source: z.literal("budget_ledger"),
    applicationId: ApplicationIdSchema,
    capability: CapabilityNameSchema,
    actionType: CapabilityActionTypeSchema,
    policyRevisionId: z.uuid(),
    policySha256: Sha256Schema,
    periodDays: RollingSpendCeilingSchema.shape.periodDays,
    windowStart: IsoDateTimeSchema,
    asOf: IsoDateTimeSchema,
    settledSpendMicros: MoneyMicrosSchema,
    outstandingReservedMicros: MoneyMicrosSchema,
    excludedReservationId: z.uuid().optional(),
  })
  .strict()
  .refine(
    (snapshot) =>
      Date.parse(snapshot.asOf) - Date.parse(snapshot.windowStart) ===
      snapshot.periodDays * 86_400_000,
    { message: "Rolling spend snapshot must cover the exact UTC period" },
  );
export type AutonomyRollingSpendSnapshot = z.infer<
  typeof AutonomyRollingSpendSnapshotSchema
>;

export const AUTONOMY_LEDGER_BLOCKER_LIMIT = 25;
export const AutonomyLedgerDiagnosticSchema = z
  .object({
    source: z.literal("budget_ledger"),
    applicationId: ApplicationIdSchema,
    capability: CapabilityNameSchema,
    actionType: z.literal("billed_tool_call"),
    policyRevisionId: z.uuid(),
    policySha256: Sha256Schema,
    periodDays: RollingSpendCeilingSchema.shape.periodDays,
    windowStart: IsoDateTimeSchema,
    asOf: IsoDateTimeSchema,
    excludedReservationId: z.uuid().optional(),
    status: z.enum(["complete", "blocked", "out_of_range"]),
    blockerCount: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    blockers: z
      .array(
        z
          .object({
            reservationId: z.uuid(),
            status: z.enum(["reserved", "settled", "released"]),
            reasons: z
              .array(z.enum(["unclassified_exposure", "invalid_settlement"]))
              .min(1)
              .max(2),
          })
          .strict(),
      )
      .max(AUTONOMY_LEDGER_BLOCKER_LIMIT),
    truncated: z.boolean(),
    dispatchPermissionGranted: z.literal(false),
  })
  .strict()
  .refine((value) => {
    const truncated = value.blockerCount > value.blockers.length;
    const blocked = value.blockerCount > 0;
    return (
      Date.parse(value.asOf) - Date.parse(value.windowStart) ===
        value.periodDays * 86_400_000 &&
      value.blockers.every(
        (b) => new Set(b.reasons).size === b.reasons.length,
      ) &&
      value.blockers.length ===
        Math.min(value.blockerCount, AUTONOMY_LEDGER_BLOCKER_LIMIT) &&
      new Set(value.blockers.map((b) => b.reservationId)).size ===
        value.blockers.length &&
      value.truncated === truncated &&
      (value.status === "blocked") === blocked
    );
  }, "Ledger diagnostic status must match bounded blocker evidence");
export type AutonomyLedgerDiagnostic = z.infer<
  typeof AutonomyLedgerDiagnosticSchema
>;

/** The authority-bearing policy body; its canonical digest is policySha256. */
export const CapabilityAutonomyPolicyBodySchema = z
  .object({
    capability: CapabilityNameSchema,
    actionType: CapabilityActionTypeSchema,
    autonomyLevel: AutonomyLevelSchema,
    maxRiskClass: CapabilityAutonomyRiskClassSchema,
    reversibleOnly: z.boolean(),
    permittedAudienceClasses: z
      .array(AudienceClassSchema)
      .min(1)
      .max(AudienceClassSchema.options.length)
      .refine((classes) => new Set(classes).size === classes.length, {
        message: "permittedAudienceClasses must be unique",
      }),
    maxAudienceSize: z.number().int().min(0).nullable(),
    timeWindows: AutonomyTimeWindowsSchema.nullable(),
    maxSpendPerActionMicros: MoneyMicrosSchema,
    rollingSpendCeiling: RollingSpendCeilingSchema.nullable(),
    evidence: AutonomyEvidenceRequirementSchema,
    effectiveFrom: IsoDateTimeSchema,
    expiresAt: IsoDateTimeSchema,
  })
  .strict()
  .superRefine((body, context) => {
    if (Date.parse(body.expiresAt) <= Date.parse(body.effectiveFrom))
      context.addIssue({
        code: "custom",
        path: ["expiresAt"],
        message: "expiresAt must follow effectiveFrom",
      });
    // Execution levels never authorize irreversible effects; make the policy
    // say so rather than rely on a hidden evaluator default.
    if (autonomyLevelExecutes(body.autonomyLevel) && !body.reversibleOnly)
      context.addIssue({
        code: "custom",
        path: ["reversibleOnly"],
        message: "Execution levels must be reversible-only",
      });
    const spends = BigInt(body.maxSpendPerActionMicros) > 0n;
    if (body.autonomyLevel === "bounded_spend" && !spends)
      context.addIssue({
        code: "custom",
        path: ["maxSpendPerActionMicros"],
        message: "bounded_spend requires a positive per-action spend",
      });
    else if (body.autonomyLevel !== "bounded_spend" && spends)
      context.addIssue({
        code: "custom",
        path: ["maxSpendPerActionMicros"],
        message: "Only bounded_spend may set a positive per-action spend",
      });
    if (body.autonomyLevel !== "bounded_spend" && body.rollingSpendCeiling)
      context.addIssue({
        code: "custom",
        path: ["rollingSpendCeiling"],
        message: "Only bounded_spend may declare a rolling spend ceiling",
      });
    // A ceiling below one permitted action could never be satisfied.
    if (
      body.rollingSpendCeiling &&
      BigInt(body.rollingSpendCeiling.ceilingMicros) <
        BigInt(body.maxSpendPerActionMicros)
    )
      context.addIssue({
        code: "custom",
        path: ["rollingSpendCeiling"],
        message: "Rolling ceiling must cover the per-action spend limit",
      });
  });
export type CapabilityAutonomyPolicyBody = z.infer<
  typeof CapabilityAutonomyPolicyBodySchema
>;

export const CapabilityAutonomyActorSchema = z
  .object({
    kind: z.enum(["human", "agent", "service"]),
    id: z.string().min(1).max(200),
  })
  .strict();
export type CapabilityAutonomyActor = z.infer<
  typeof CapabilityAutonomyActorSchema
>;

const ReasonSchema = z.string().trim().min(1).max(1000);

export const CapabilityAutonomyPolicyRevisionSchema = z
  .object({
    id: z.uuid(),
    applicationId: ApplicationIdSchema,
    version: z.number().int().min(1),
    status: PolicyRevisionStatusSchema,
    policy: CapabilityAutonomyPolicyBodySchema,
    policySha256: Sha256Schema,
    requestId: z.uuid(),
    requestSha256: Sha256Schema,
    supersedesRevisionId: z.uuid().nullable(),
    createdBy: CapabilityAutonomyActorSchema,
    creationReason: ReasonSchema,
    createdAt: IsoDateTimeSchema,
    activatedBy: CapabilityAutonomyActorSchema.nullable(),
    activationReason: ReasonSchema.nullable(),
    activatedAt: IsoDateTimeSchema.nullable(),
    retiredBy: CapabilityAutonomyActorSchema.nullable(),
    retirementReason: ReasonSchema.nullable(),
    retiredAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type CapabilityAutonomyPolicyRevision = z.infer<
  typeof CapabilityAutonomyPolicyRevisionSchema
>;

export const CapabilityKillControlSchema = z
  .object({
    applicationId: ApplicationIdSchema,
    capability: CapabilityNameSchema,
    killed: z.boolean(),
    reason: ReasonSchema,
    actor: CapabilityAutonomyActorSchema,
    requestId: z.uuid(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type CapabilityKillControl = z.infer<typeof CapabilityKillControlSchema>;

// Command results, stored for idempotent replay and re-validated on read.
export const PolicyDraftResultSchema = z
  .object({ revision: CapabilityAutonomyPolicyRevisionSchema })
  .strict();
export const PolicyActivationResultSchema = z
  .object({
    revision: CapabilityAutonomyPolicyRevisionSchema,
    supersededRevisionId: z.uuid().nullable(),
    authorityIncreases: z.array(z.string()),
  })
  .strict();
export const PolicyRetirementResultSchema = z
  .object({
    revision: CapabilityAutonomyPolicyRevisionSchema,
    previousStatus: PolicyRevisionStatusSchema,
  })
  .strict();

// Transport correlation is separate from immutable, historically stored receipts.
export const PolicyActivationReceiptSchema =
  PolicyActivationResultSchema.extend({
    requestId: z.uuid(),
    replayed: z.boolean(),
  });
export const PolicyRetirementReceiptSchema =
  PolicyRetirementResultSchema.extend({
    requestId: z.uuid(),
    replayed: z.boolean(),
  });
export const CapabilityKillResultSchema = z
  .object({ control: CapabilityKillControlSchema })
  .strict();

export const CreatePolicyDraftInputSchema = z
  .object({
    requestId: z.uuid(),
    policy: CapabilityAutonomyPolicyBodySchema,
    reason: ReasonSchema,
  })
  .strict();
export type CreatePolicyDraftInput = z.infer<
  typeof CreatePolicyDraftInputSchema
>;

export const ActivatePolicyRevisionInputSchema = z
  .object({
    requestId: z.uuid(),
    // Optimistic concurrency: the caller's view of the currently active
    // revision for the same capability/action type (null when none).
    expectedActiveRevisionId: z.uuid().nullable(),
    reason: ReasonSchema,
  })
  .strict();
export type ActivatePolicyRevisionInput = z.infer<
  typeof ActivatePolicyRevisionInputSchema
>;

export const RetirePolicyRevisionInputSchema = z
  .object({ requestId: z.uuid(), reason: ReasonSchema })
  .strict();
export type RetirePolicyRevisionInput = z.infer<
  typeof RetirePolicyRevisionInputSchema
>;

export const SetCapabilityKillInputSchema = z
  .object({
    requestId: z.uuid(),
    killed: z.boolean(),
    reason: ReasonSchema,
    expectedKillRequestId: z.uuid().nullable().optional(),
  })
  .strict()
  .superRefine((input, context) => {
    if (!input.killed && input.expectedKillRequestId === undefined)
      context.addIssue({
        code: "custom",
        path: ["expectedKillRequestId"],
        message:
          "Resuming requires the reviewed kill-control request ID (null if none)",
      });
  });
export type SetCapabilityKillInput = z.infer<
  typeof SetCapabilityKillInputSchema
>;

export const AutonomyEvidenceReferenceSchema = z
  .object({ id: z.string().min(1).max(200), observedAt: IsoDateTimeSchema })
  .strict();

export const CapabilityActionProposalSchema = z
  .object({
    capability: CapabilityNameSchema,
    actionType: CapabilityActionTypeSchema,
    impactClass: CapabilityAutonomyImpactClassSchema,
    riskClass: CapabilityAutonomyRiskClassSchema,
    reversible: z.boolean(),
    // Absent means undeclared, which execution levels treat as unbounded.
    proposedSpendMicros: MoneyMicrosSchema.optional(),
    audienceClass: AudienceClassSchema,
    audienceSize: z.number().int().min(0).optional(),
    requestedAt: IsoDateTimeSchema,
    evidence: z.array(AutonomyEvidenceReferenceSchema).max(200),
  })
  .strict();
export type CapabilityActionProposal = z.infer<
  typeof CapabilityActionProposalSchema
>;

const AutonomyEvidenceIdSchema = z.uuid().transform((id) => id.toLowerCase());
/** Preview input: the server clock, not the caller, supplies requestedAt. */
export const CapabilityActionPreviewSchema =
  CapabilityActionProposalSchema.omit({ requestedAt: true }).extend({
    evidence: z
      .array(z.object({ id: AutonomyEvidenceIdSchema }).strict())
      .max(200)
      .refine(
        (references) =>
          new Set(references.map((reference) => reference.id)).size ===
          references.length,
        "Evidence reference IDs must be unique",
      )
      .transform((references) =>
        references.toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
      ),
  });
export type CapabilityActionPreview = z.infer<
  typeof CapabilityActionPreviewSchema
>;

export const AutonomyEvidenceSnapshotSchema = z
  .object({
    source: z.literal("canonical_public_evidence"),
    applicationId: ApplicationIdSchema,
    capability: CapabilityNameSchema,
    actionType: CapabilityActionTypeSchema,
    asOf: IsoDateTimeSchema,
    available: z.boolean(),
    references: z
      .array(
        z
          .object({
            id: AutonomyEvidenceIdSchema,
            observedAt: IsoDateTimeSchema,
            expiresAt: IsoDateTimeSchema.nullable(),
            contentSha256: z.string().regex(/^[a-f0-9]{64}$/),
          })
          .strict(),
      )
      .max(200),
    unavailableIds: z.array(AutonomyEvidenceIdSchema).max(200),
    dispatchPermissionGranted: z.literal(false),
  })
  .strict()
  .refine((value) => {
    const ids = [
      ...value.references.map((reference) => reference.id),
      ...value.unavailableIds,
    ];
    return (
      ids.length <= 200 &&
      new Set(ids).size === ids.length &&
      (value.available || value.references.length === 0) &&
      value.references.every(
        (reference) =>
          Date.parse(reference.observedAt) <= Date.parse(value.asOf) &&
          (reference.expiresAt === null ||
            Date.parse(reference.expiresAt) > Date.parse(value.asOf)),
      )
    );
  }, "Evidence snapshot must contain unique eligible references within its server clock");
export type AutonomyEvidenceSnapshot = z.infer<
  typeof AutonomyEvidenceSnapshotSchema
>;

/** Restore the input-only shape using the complete requested ID set, including refusals. */
export function autonomyPreviewFromSimulation(
  result: DraftPolicySimulationResult,
): CapabilityActionPreview {
  const proposal: Record<string, unknown> = { ...result.proposal };
  delete proposal.requestedAt;
  delete proposal.evidence;
  return CapabilityActionPreviewSchema.parse({
    ...proposal,
    evidence: [
      ...result.evidenceSnapshot.references.map((reference) => ({
        id: reference.id,
      })),
      ...result.evidenceSnapshot.unavailableIds.map((id) => ({ id })),
    ],
  });
}

export const AutonomyDispositionSchema = z.enum([
  "authorize_without_approval",
  "require_approval",
  "deny",
]);
export type AutonomyDisposition = z.infer<typeof AutonomyDispositionSchema>;

/** Accounting failures that must remain hard denials. */
export const AutonomyRollingSpendReasonCodes = [
  "rolling_spend_unavailable",
  "rolling_spend_snapshot_invalid",
  "rolling_spend_ceiling_exceeded",
] as const;

/**
 * Stable machine-readable strings in the evaluator's reporting order.
 * Callers persist strings, never array positions. Do not rename existing codes.
 */
export const AutonomyReasonCodes = [
  "platform_emergency_stop",
  "application_external_actions_disabled",
  "capability_killed",
  "policy_missing",
  "policy_ambiguous",
  "policy_scope_mismatch",
  "policy_not_active",
  "policy_not_yet_effective",
  "policy_expired",
  "level_observe_only",
  "level_disallows_draft",
  "level_disallows_external_mutation",
  "risk_class_exceeds_policy",
  "irreversible_action",
  "spend_undeclared",
  "spend_not_permitted",
  "spend_exceeds_per_action_limit",
  ...AutonomyRollingSpendReasonCodes,
  "audience_class_not_permitted",
  "audience_size_undeclared",
  "audience_size_exceeds_limit",
  "outside_time_window",
  "evidence_insufficient",
  "evidence_stale",
  "evidence_snapshot_unavailable",
  "evidence_reference_unavailable",
  "within_policy",
  "billed_tool_guard_failed",
  "external_action_guard_failed",
] as const;
export type AutonomyReasonCode = (typeof AutonomyReasonCodes)[number];

export const AutonomyEvaluationSchema = z
  .object({
    disposition: AutonomyDispositionSchema,
    reasons: z.array(z.enum(AutonomyReasonCodes)).min(1),
    policyRevisionId: z.uuid().nullable(),
    policySha256: Sha256Schema.nullable(),
    constraints: z.record(z.string(), z.json()),
  })
  .strict()
  // Authorization is exactly within_policy alone, so a stored evaluation
  // cannot claim authorization next to a failing reason.
  .refine(
    ({ disposition, reasons }) =>
      (disposition === "authorize_without_approval") ===
        (reasons.length === 1 && reasons[0] === "within_policy") &&
      (reasons.length === 1 || !reasons.includes("within_policy")) &&
      (disposition === "deny" ||
        !reasons.some(
          (reason) =>
            reason === "billed_tool_guard_failed" ||
            reason === "external_action_guard_failed" ||
            AutonomyRollingSpendReasonCodes.some(
              (blocked) => blocked === reason,
            ),
        )),
    { message: "disposition does not match reasons" },
  );
export type AutonomyEvaluation = z.infer<typeof AutonomyEvaluationSchema>;

/** Counterfactual input only; never an activation or dispatch command. */
export const DraftPolicySimulationInputSchema = z
  .object({
    requestId: z.uuid(),
    expectedPolicySha256: Sha256Schema,
    proposal: CapabilityActionPreviewSchema,
  })
  .strict();
export type DraftPolicySimulationInput = z.infer<
  typeof DraftPolicySimulationInputSchema
>;

const SimulationClockSchema = z.looseObject({ requestedAt: IsoDateTimeSchema });

export const DraftPolicySimulationResultSchema = z
  .object({
    mode: z.literal("draft_policy_simulation"),
    advisoryOnly: z.literal(true),
    requestId: z.uuid(),
    applicationId: ApplicationIdSchema,
    proposal: CapabilityActionProposalSchema,
    evidenceSnapshot: AutonomyEvidenceSnapshotSchema,
    draftRevision: CapabilityAutonomyPolicyRevisionSchema,
    currentEvaluation: AutonomyEvaluationSchema,
    draftEvaluation: AutonomyEvaluationSchema,
    authorityIncreases: z.array(z.string()),
    controls: z
      .object({
        externalActionsEnabled: z.boolean(),
        capabilityKilled: z.boolean(),
        capabilityKillRequestId: z.uuid().nullable(),
        platformEmergencyStop: z.boolean(),
      })
      .strict(),
    limitations: z
      .object({
        evidenceSource: z.literal("canonical_public_evidence"),
        rollingSpendChecked: z.boolean(),
        dispatchPermissionGranted: z.literal(false),
      })
      .strict(),
  })
  .strict()
  .superRefine((result, context) => {
    const snapshot = result.evidenceSnapshot;
    const proposedReferences = new Map(
      result.proposal.evidence.map((reference) => [
        reference.id.toLowerCase(),
        Date.parse(reference.observedAt),
      ]),
    );
    if (
      snapshot.applicationId !== result.applicationId ||
      snapshot.capability !== result.proposal.capability ||
      snapshot.actionType !== result.proposal.actionType ||
      Date.parse(snapshot.asOf) !== Date.parse(result.proposal.requestedAt) ||
      proposedReferences.size !== result.proposal.evidence.length ||
      proposedReferences.size !== snapshot.references.length ||
      snapshot.references.some(
        (reference) =>
          proposedReferences.get(reference.id) !==
          Date.parse(reference.observedAt),
      )
    )
      context.addIssue({
        code: "custom",
        message:
          "Simulation canonical evidence scope, clock or proposal mismatch",
      });
    if (
      result.controls.capabilityKilled &&
      result.controls.capabilityKillRequestId === null
    )
      context.addIssue({
        code: "custom",
        message: "A killed capability must identify its kill-control request",
      });
    const draft = result.draftRevision;
    if (
      draft.status !== "draft" ||
      draft.applicationId !== result.applicationId ||
      draft.policy.capability !== result.proposal.capability ||
      draft.policy.actionType !== result.proposal.actionType ||
      result.draftEvaluation.policyRevisionId !== draft.id ||
      result.draftEvaluation.policySha256 !== draft.policySha256
    ) {
      context.addIssue({
        code: "custom",
        message: "Simulation draft identity or scope does not match",
      });
    }
    for (const evaluation of [
      result.currentEvaluation,
      result.draftEvaluation,
    ]) {
      const hydrationReason = !snapshot.available
        ? "evidence_snapshot_unavailable"
        : snapshot.unavailableIds.length
          ? "evidence_reference_unavailable"
          : null;
      if (
        hydrationReason &&
        (evaluation.disposition !== "deny" ||
          !evaluation.reasons.includes(hydrationReason))
      )
        context.addIssue({
          code: "custom",
          message: "Unavailable evidence must refuse the simulation",
        });
      const clock = SimulationClockSchema.safeParse(
        evaluation.constraints.effective ?? evaluation.constraints,
      );
      if (
        !clock.success ||
        clock.data.requestedAt !== result.proposal.requestedAt
      )
        context.addIssue({
          code: "custom",
          message: "Simulation evaluations must share the server clock",
        });
      for (const [enabled, reason] of [
        [result.controls.platformEmergencyStop, "platform_emergency_stop"],
        [
          !result.controls.externalActionsEnabled,
          "application_external_actions_disabled",
        ],
        [result.controls.capabilityKilled, "capability_killed"],
      ] as const) {
        if (evaluation.reasons.includes(reason) !== enabled)
          context.addIssue({
            code: "custom",
            message: "Simulation control snapshot does not match evaluation",
          });
      }
    }
  });
export type DraftPolicySimulationResult = z.infer<
  typeof DraftPolicySimulationResultSchema
>;
