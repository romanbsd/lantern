import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";
import {
  AgentRunIdSchema,
  ApplicationIdSchema,
  IntegrationConnectionIdSchema,
} from "./identifiers.js";
import { MoneyMicrosSchema, BudgetReservationSchema } from "./budgets.js";
import {
  AutonomyEvaluationSchema,
  CapabilityActionProposalSchema,
} from "./capability-autonomy.js";
import { IntegrationSecretRefSchema } from "./integrations.js";

export const unifapiProvider = "unifapi";
export const unifapiPublicDataCapability = "market.research.public_data";
export const unifapiPublicDataScope = "unifapi.public_data.read";
export const unifapiPublicDataTool = "unifapi.public_data";
export const unifapiSerpEvidenceSource = "market_claim:unifapi:seo_serp";
const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

export const BilledToolAdmissionSchema = z
  .object({
    id: z.uuid(),
    applicationId: ApplicationIdSchema,
    billedToolCallId: z.uuid(),
    reservationId: z.uuid().nullable(),
    requestSha256: Sha256Schema,
    capability: z.literal(unifapiPublicDataCapability),
    proposal: CapabilityActionProposalSchema,
    evaluation: AutonomyEvaluationSchema,
    guards: z
      .object({
        supportedTool: z.boolean(),
        applicationActive: z.boolean(),
        runActive: z.boolean(),
        connectionAuthorized: z.boolean(),
        reservationHeld: z.boolean(),
        // Historical admissions predate workspace controls; new writes set it.
        workspaceSpendingAllowed: z.boolean().optional(),
      })
      .strict(),
    admitted: z.boolean(),
    evaluatedAt: IsoDateTimeSchema,
  })
  .strict()
  .refine(
    (value) =>
      value.proposal.capability === value.capability &&
      value.proposal.actionType === "billed_tool_call" &&
      value.proposal.requestedAt === value.evaluatedAt &&
      value.admitted ===
        (value.evaluation.disposition === "authorize_without_approval") &&
      (!value.admitted ||
        (value.reservationId !== null &&
          value.evaluation.policyRevisionId !== null &&
          Object.values(value.guards).every(Boolean))),
    "Admission does not match its evaluation and guards",
  );
export type BilledToolAdmission = z.infer<typeof BilledToolAdmissionSchema>;

const BoundedRequestSchema = z
  .json()
  .refine(
    (value) => new TextEncoder().encode(JSON.stringify(value)).length <= 32_768,
    "Billed tool requests cannot exceed 32 KiB",
  );
const BoundedResultSchema = z
  .json()
  .refine(
    (value) => new TextEncoder().encode(JSON.stringify(value)).length <= 65_536,
    "Billed tool results cannot exceed 64 KiB",
  );

export const BilledToolCallIdSchema = z.uuid().brand<"BilledToolCallId">();
export type BilledToolCallId = z.infer<typeof BilledToolCallIdSchema>;

export const EveToolCallIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);

export const BilledToolIdSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/);

export const BilledToolCallStateSchema = z.enum([
  "preparing",
  "authorized",
  "executing",
  "settling",
  "succeeded",
  "failed",
  "released",
  "ambiguous",
]);
export type BilledToolCallState = z.infer<typeof BilledToolCallStateSchema>;

export const BilledToolAuthorizeRequestSchema = z
  .object({
    callId: EveToolCallIdSchema,
    toolId: BilledToolIdSchema,
    connectionId: IntegrationConnectionIdSchema,
    request: BoundedRequestSchema,
    estimatedCostMicros: MoneyMicrosSchema.refine(
      (value) => BigInt(value) > 0n,
      "Billed tool estimates must be positive",
    ),
  })
  .strict();
export type BilledToolAuthorizeRequest = z.infer<
  typeof BilledToolAuthorizeRequestSchema
>;

export const BilledToolSuccessOutcomeSchema = z
  .object({
    kind: z.literal("success"),
    actualCostMicros: MoneyMicrosSchema,
    providerRequestId: z.string().trim().min(1).max(500).nullable(),
    result: BoundedResultSchema,
  })
  .strict();

export const BilledToolFailureOutcomeSchema = z
  .object({
    kind: z.literal("failure"),
    actualCostMicros: MoneyMicrosSchema,
    providerRequestId: z.string().trim().min(1).max(500).nullable(),
    errorCode: z.string().trim().min(1).max(100),
    errorMessage: z.string().trim().min(1).max(1_000),
    retryable: z.boolean(),
  })
  .strict();

export const BilledToolReleaseOutcomeSchema = z
  .object({
    kind: z.literal("release"),
    reasonCode: z.string().trim().min(1).max(100),
  })
  .strict();

export const BilledToolOutcomeSchema = z.discriminatedUnion("kind", [
  BilledToolSuccessOutcomeSchema,
  BilledToolFailureOutcomeSchema,
  BilledToolReleaseOutcomeSchema,
]);
export type BilledToolOutcome = z.infer<typeof BilledToolOutcomeSchema>;

export const BilledToolCallSchema = z
  .object({
    id: BilledToolCallIdSchema,
    applicationId: ApplicationIdSchema,
    runId: AgentRunIdSchema,
    sessionId: z.string().min(1).max(500),
    callId: EveToolCallIdSchema,
    toolId: BilledToolIdSchema,
    connectionId: IntegrationConnectionIdSchema,
    requestSha256: Sha256Schema,
    estimatedCostMicros: MoneyMicrosSchema,
    budgetReservationId: z.uuid().nullable(),
    state: BilledToolCallStateSchema,
    outcomeSha256: Sha256Schema.nullable(),
    outcome: BilledToolOutcomeSchema.nullable(),
    ambiguityReason: z.string().min(1).max(100).nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type BilledToolCall = z.infer<typeof BilledToolCallSchema>;

export const BilledToolAdmissionHistoryQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.uuid().optional(),
    decision: z.enum(["allowed", "refused"]).optional(),
    billedToolCallId: BilledToolCallIdSchema.optional(),
  })
  .strict();
export type BilledToolAdmissionHistoryQuery = z.infer<
  typeof BilledToolAdmissionHistoryQuerySchema
>;

/** Safe operator projection: never include session IDs, provider bodies or credentials. */
export const BilledToolAdmissionDiagnosticSchema = z
  .object({
    admission: BilledToolAdmissionSchema,
    currentCall: BilledToolCallSchema.pick({
      id: true,
      applicationId: true,
      runId: true,
      toolId: true,
      connectionId: true,
      state: true,
      estimatedCostMicros: true,
      budgetReservationId: true,
      updatedAt: true,
    }),
    currentReservation: z
      .object({
        id: z.uuid(),
        status: BudgetReservationSchema.shape.status,
        estimatedCostMicros: MoneyMicrosSchema,
        actualCostMicros: MoneyMicrosSchema.nullable(),
        settledAt: IsoDateTimeSchema.nullable(),
      })
      .strict()
      .nullable(),
  })
  .strict()
  .refine(
    ({ admission, currentCall, currentReservation }) =>
      currentCall.id === admission.billedToolCallId &&
      currentCall.applicationId === admission.applicationId &&
      currentCall.budgetReservationId === admission.reservationId &&
      (admission.reservationId === null
        ? currentReservation === null
        : currentReservation?.id === admission.reservationId),
    "Diagnostic references must resolve within the admission's application and call",
  );
export type BilledToolAdmissionDiagnostic = z.infer<
  typeof BilledToolAdmissionDiagnosticSchema
>;

export const BilledToolAdmissionHistorySchema = z
  .object({
    applicationId: ApplicationIdSchema,
    readCompletedAt: IsoDateTimeSchema,
    items: z.array(BilledToolAdmissionDiagnosticSchema).max(100),
    nextCursor: z.uuid().nullable(),
    dispatchPermissionGranted: z.literal(false),
  })
  .strict()
  .refine(
    ({ applicationId, items, nextCursor }) =>
      items.every(
        ({ admission }) => admission.applicationId === applicationId,
      ) &&
      (nextCursor === null || items.at(-1)?.admission.id === nextCursor),
    "History must be scoped; a cursor must identify the last displayed admission",
  );
export type BilledToolAdmissionHistory = z.infer<
  typeof BilledToolAdmissionHistorySchema
>;

const RecoveryUuidSchema = z.uuid().transform((id) => id.toLowerCase());
export const BilledToolRecoveryApplicationIdSchema =
  RecoveryUuidSchema.pipe(ApplicationIdSchema);
const RecoveryCallIdSchema = RecoveryUuidSchema.pipe(BilledToolCallIdSchema);

export const BilledToolRecoveryPreviewInputSchema = z
  .object({
    billedToolCallId: RecoveryCallIdSchema,
  })
  .strict();

export const BilledToolRecoveryReleaseInputSchema =
  BilledToolRecoveryPreviewInputSchema.extend({
    requestId: RecoveryUuidSchema,
    expectedSnapshotSha256: Sha256Schema,
    reason: z.string().trim().min(1).max(1000),
    confirmed: z.literal(true),
  }).strict();

export const BilledToolRecoveryPreviewSchema = z
  .object({
    applicationId: BilledToolRecoveryApplicationIdSchema,
    billedToolCallId: RecoveryCallIdSchema,
    reservationId: RecoveryUuidSchema.nullable(),
    callState: BilledToolCallSchema.shape.state,
    estimatedCostMicros: MoneyMicrosSchema,
    eligible: z.boolean(),
    reasons: z.array(
      z.enum([
        "call_not_authorized",
        "outcome_already_recorded",
        "unsupported_tool",
        "canonical_attribution_missing",
        "reservation_not_held",
      ]),
    ),
    snapshotSha256: Sha256Schema.nullable(),
    dispatchPermissionGranted: z.literal(false),
  })
  .strict()
  .refine(
    (value) =>
      value.eligible
        ? value.callState === "authorized" &&
          value.reservationId !== null &&
          value.snapshotSha256 !== null &&
          value.reasons.length === 0
        : value.snapshotSha256 === null && value.reasons.length > 0,
    "Recovery eligibility must match the canonical snapshot",
  );
export type BilledToolRecoveryPreview = z.infer<
  typeof BilledToolRecoveryPreviewSchema
>;

export const BilledToolRecoveryReceiptSchema = z
  .object({
    applicationId: BilledToolRecoveryApplicationIdSchema,
    billedToolCallId: RecoveryCallIdSchema,
    reservationId: RecoveryUuidSchema,
    requestId: RecoveryUuidSchema,
    actorId: z.string().min(1).max(200),
    reason: z.string().trim().min(1).max(1000),
    releasedEstimateMicros: MoneyMicrosSchema,
    snapshotSha256: Sha256Schema,
    releasedAt: IsoDateTimeSchema,
    callState: z.literal("released"),
    reservationStatus: z.literal("released"),
    dispatchPermissionGranted: z.literal(false),
  })
  .strict();
export type BilledToolRecoveryReceipt = z.infer<
  typeof BilledToolRecoveryReceiptSchema
>;

export const BilledToolRecoveryHistoryQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(25),
    cursor: RecoveryUuidSchema.optional(),
    requestId: RecoveryUuidSchema.optional(),
    billedToolCallId: RecoveryCallIdSchema.optional(),
  })
  .strict();
export type BilledToolRecoveryHistoryQuery = z.infer<
  typeof BilledToolRecoveryHistoryQuerySchema
>;
export const BilledToolRecoveryHistorySchema = z
  .object({
    applicationId: BilledToolRecoveryApplicationIdSchema,
    readCompletedAt: IsoDateTimeSchema,
    items: z.array(BilledToolRecoveryReceiptSchema).max(100),
    nextCursor: RecoveryUuidSchema.nullable(),
    dispatchPermissionGranted: z.literal(false),
  })
  .strict()
  .refine(
    (value) =>
      value.items.every((item) => item.applicationId === value.applicationId) &&
      (value.nextCursor === null ||
        value.nextCursor === value.items.at(-1)?.requestId),
    "Receipt history must preserve application scope and cursor identity",
  );
export type BilledToolRecoveryHistory = z.infer<
  typeof BilledToolRecoveryHistorySchema
>;

/** Read boundaries fail as internal errors on corrupt, foreign or overbroad output. */
export function validateBilledToolRecoveryHistory(
  raw: unknown,
  applicationId: string,
  query: BilledToolRecoveryHistoryQuery,
): BilledToolRecoveryHistory {
  const result = BilledToolRecoveryHistorySchema.safeParse(raw);
  if (!result.success)
    throw new Error("Invalid recovery history response", {
      cause: result.error,
    });
  if (
    result.data.applicationId !== applicationId ||
    result.data.items.length > query.limit ||
    result.data.items.some(
      (item) =>
        (query.requestId !== undefined && item.requestId !== query.requestId) ||
        (query.billedToolCallId !== undefined &&
          item.billedToolCallId !== query.billedToolCallId),
    )
  )
    throw new Error("Recovery history scope or filter mismatch");
  return result.data;
}

export const BilledToolRecoveryQueueStateSchema = z.enum([
  "preparing",
  "authorized",
  "executing",
  "settling",
  "ambiguous",
]);
export const BilledToolRecoveryQueueQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(25),
    cursor: RecoveryUuidSchema.optional(),
    state: BilledToolRecoveryQueueStateSchema.optional(),
  })
  .strict();
export type BilledToolRecoveryQueueQuery = z.infer<
  typeof BilledToolRecoveryQueueQuerySchema
>;

export const BilledToolRecoveryQueueItemSchema = z
  .object({
    call: BilledToolCallSchema.pick({
      id: true,
      applicationId: true,
      runId: true,
      toolId: true,
      connectionId: true,
      state: true,
      estimatedCostMicros: true,
      budgetReservationId: true,
      createdAt: true,
      updatedAt: true,
    }),
    heldReservation: z
      .object({
        id: RecoveryUuidSchema,
        status: z.literal("reserved"),
        estimatedCostMicros: MoneyMicrosSchema,
        actualCostMicros: MoneyMicrosSchema.nullable(),
      })
      .strict(),
    recovery: BilledToolRecoveryPreviewSchema,
    latestAdmission: z
      .object({
        id: RecoveryUuidSchema,
        admitted: z.boolean(),
        evaluatedAt: IsoDateTimeSchema,
      })
      .strict()
      .nullable(),
  })
  .strict()
  .refine(
    ({ call, heldReservation, recovery }) =>
      call.id === recovery.billedToolCallId &&
      call.applicationId === recovery.applicationId &&
      call.state === recovery.callState &&
      call.estimatedCostMicros === recovery.estimatedCostMicros &&
      call.budgetReservationId === recovery.reservationId &&
      (!recovery.eligible ||
        (heldReservation.estimatedCostMicros === call.estimatedCostMicros &&
          heldReservation.actualCostMicros === null)) &&
      BilledToolRecoveryQueueStateSchema.safeParse(call.state).success &&
      (call.budgetReservationId === null ||
        call.budgetReservationId === heldReservation.id),
    "Queue call, accounting and recovery scope must agree",
  );
export type BilledToolRecoveryQueueItem = z.infer<
  typeof BilledToolRecoveryQueueItemSchema
>;
export const BilledToolRecoveryQueueSchema = z
  .object({
    applicationId: BilledToolRecoveryApplicationIdSchema,
    readCompletedAt: IsoDateTimeSchema,
    items: z.array(BilledToolRecoveryQueueItemSchema).max(100),
    nextCursor: RecoveryUuidSchema.nullable(),
    dispatchPermissionGranted: z.literal(false),
  })
  .strict()
  .refine(
    ({ applicationId, items, nextCursor }) =>
      items.every(({ call }) => call.applicationId === applicationId) &&
      (nextCursor === null || items.at(-1)?.call.id === nextCursor),
    "Queue must be scoped; cursor must identify the last displayed call",
  );
export type BilledToolRecoveryQueue = z.infer<
  typeof BilledToolRecoveryQueueSchema
>;

export const BilledToolEvidenceProjectionInputSchema = z
  .object({
    applicationId: ApplicationIdSchema,
    billedToolCallId: BilledToolCallIdSchema,
    links: z
      .array(
        z
          .object({
            evidenceId: z.uuid(),
            observationId: z.uuid(),
            evidenceSha256: Sha256Schema,
            observationSha256: Sha256Schema,
          })
          .strict(),
      )
      .max(20),
    skippedResultCount: z.int().min(0).max(20),
  })
  .strict()
  .refine(
    (value) =>
      value.links.length + value.skippedResultCount <= 20 &&
      new Set(value.links.map((link) => link.evidenceId)).size ===
        value.links.length &&
      new Set(value.links.map((link) => link.observationId)).size ===
        value.links.length,
    "Projection links must be unique and bounded by the producer result limit",
  );
export type BilledToolEvidenceProjectionInput = z.infer<
  typeof BilledToolEvidenceProjectionInputSchema
>;
export const BilledToolEvidenceReceiptSchema =
  BilledToolEvidenceProjectionInputSchema.safeExtend({
    schemaVersion: z.literal("1.0.0"),
    runId: AgentRunIdSchema,
    reservationId: z.uuid(),
    toolId: z.literal(unifapiPublicDataTool),
    capability: z.literal(unifapiPublicDataCapability),
    outcomeSha256: Sha256Schema,
    actualCostMicros: MoneyMicrosSchema,
    settledAt: IsoDateTimeSchema,
    projectedAt: IsoDateTimeSchema,
    dispatchPermissionGranted: z.literal(false),
  }).refine(
    (value) => Date.parse(value.projectedAt) >= Date.parse(value.settledAt),
    "Projection cannot precede settlement",
  );
export type BilledToolEvidenceReceipt = z.infer<
  typeof BilledToolEvidenceReceiptSchema
>;

export const BilledToolDiagnosticQuerySchema = z.object({}).strict();
export const BilledToolDiagnosticSchema = z
  .object({
    applicationId: BilledToolRecoveryApplicationIdSchema,
    readCompletedAt: IsoDateTimeSchema,
    call: BilledToolCallSchema.pick({
      id: true,
      applicationId: true,
      runId: true,
      toolId: true,
      connectionId: true,
      state: true,
      estimatedCostMicros: true,
      budgetReservationId: true,
      createdAt: true,
      updatedAt: true,
    }),
    attribution: z
      .object({
        reservationId: z.uuid(),
        capability: z.string().min(1).max(200),
        actionType: z.string().min(1).max(200),
        createdAt: IsoDateTimeSchema,
      })
      .strict()
      .nullable(),
    reservations: z
      .array(
        z
          .object({
            applicationId: BudgetReservationSchema.shape.applicationId,
            reservationId: BudgetReservationSchema.shape.reservationId,
            agentRunId: BudgetReservationSchema.shape.agentRunId.nullable(),
            toolId: BudgetReservationSchema.shape.toolId,
            estimatedCostMicros:
              BudgetReservationSchema.shape.estimatedCostMicros,
            actualCostMicros: BudgetReservationSchema.shape.actualCostMicros,
            status: BudgetReservationSchema.shape.status,
            settledAt: IsoDateTimeSchema.nullable(),
          })
          .strict(),
      )
      .max(2),
    outcome: z
      .object({
        recorded: z.boolean(),
        sha256: Sha256Schema.nullable(),
        kind: z
          .enum(["success", "failure", "release", "unrecognized"])
          .nullable(),
      })
      .strict(),
    admissions: z
      .array(
        z
          .object({
            id: BilledToolAdmissionSchema.shape.id,
            applicationId: BilledToolAdmissionSchema.shape.applicationId,
            billedToolCallId: BilledToolAdmissionSchema.shape.billedToolCallId,
            admitted: BilledToolAdmissionSchema.shape.admitted,
            evaluatedAt: BilledToolAdmissionSchema.shape.evaluatedAt,
          })
          .strict(),
      )
      .max(25),
    hasOlderAdmissions: z.boolean(),
    recoveryReceipt: BilledToolRecoveryReceiptSchema.nullable(),
    evidenceReceipt: BilledToolEvidenceReceiptSchema.nullable(),
    dispatchPermissionGranted: z.literal(false),
  })
  .strict()
  .refine((value) => {
    const references = [
      value.call.budgetReservationId,
      value.attribution?.reservationId,
    ];
    return (
      value.call.applicationId === value.applicationId &&
      (value.evidenceReceipt === null ||
        (value.evidenceReceipt.applicationId === value.applicationId &&
          value.evidenceReceipt.billedToolCallId === value.call.id &&
          value.evidenceReceipt.runId === value.call.runId &&
          value.evidenceReceipt.toolId === value.call.toolId &&
          value.evidenceReceipt.reservationId ===
            value.call.budgetReservationId &&
          value.evidenceReceipt.reservationId ===
            value.attribution?.reservationId &&
          value.evidenceReceipt.capability === value.attribution.capability &&
          value.attribution.actionType === "billed_tool_call" &&
          value.call.state === "succeeded" &&
          value.outcome.kind === "success" &&
          value.evidenceReceipt.outcomeSha256 === value.outcome.sha256 &&
          value.reservations.some(
            (item) =>
              item.reservationId === value.evidenceReceipt?.reservationId &&
              item.status === "settled" &&
              item.agentRunId === value.evidenceReceipt.runId &&
              item.toolId === value.evidenceReceipt.toolId &&
              item.actualCostMicros ===
                value.evidenceReceipt.actualCostMicros &&
              item.settledAt === value.evidenceReceipt.settledAt,
          ))) &&
      value.reservations.every(
        (item) =>
          item.applicationId === value.applicationId &&
          references.includes(item.reservationId),
      ) &&
      new Set(value.reservations.map((item) => item.reservationId)).size ===
        value.reservations.length &&
      value.admissions.every(
        (item) =>
          item.applicationId === value.applicationId &&
          item.billedToolCallId === value.call.id,
      ) &&
      new Set(value.admissions.map((item) => item.id)).size ===
        value.admissions.length &&
      (!value.hasOlderAdmissions || value.admissions.length === 25) &&
      (value.recoveryReceipt === null ||
        (value.recoveryReceipt.applicationId === value.applicationId &&
          value.recoveryReceipt.billedToolCallId === value.call.id)) &&
      (value.outcome.recorded
        ? value.outcome.sha256 !== null && value.outcome.kind !== null
        : value.outcome.sha256 === null && value.outcome.kind === null)
    );
  }, "Diagnostic records must preserve scope, call identity and outcome presence");
export type BilledToolDiagnostic = z.infer<typeof BilledToolDiagnosticSchema>;

export function validateBilledToolDiagnostic(
  raw: unknown,
  applicationId: string,
  billedToolCallId: string,
): BilledToolDiagnostic {
  const parsed = BilledToolDiagnosticSchema.safeParse(raw);
  if (!parsed.success)
    throw new Error("Invalid billed-tool diagnostic response", {
      cause: parsed.error,
    });
  if (
    parsed.data.applicationId !== applicationId ||
    parsed.data.call.id !== billedToolCallId
  )
    throw new Error("Billed-tool diagnostic scope or call mismatch");
  return parsed.data;
}

export const BilledToolAuthorizationSchema = z
  .object({
    call: BilledToolCallSchema,
    disposition: z.enum(["execute", "replay"]),
    secretRef: IntegrationSecretRefSchema.unwrap(),
  })
  .strict();
export type BilledToolAuthorization = z.infer<
  typeof BilledToolAuthorizationSchema
>;

export const BilledToolCallReferenceSchema = z
  .object({
    callId: EveToolCallIdSchema,
    toolId: BilledToolIdSchema,
  })
  .strict();

export const BilledToolCompletionRequestSchema =
  BilledToolCallReferenceSchema.extend({
    outcome: BilledToolOutcomeSchema,
  }).strict();

export const BilledToolAmbiguousRequestSchema =
  BilledToolCallReferenceSchema.extend({
    reasonCode: z.string().trim().min(1).max(100),
  }).strict();
