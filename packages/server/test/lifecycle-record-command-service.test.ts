import { describe, expect, it, vi } from "vitest";
import {
  PayloadOperatorCommandSchema,
  type Hypothesis,
  type Opportunity,
} from "@lantern/contracts";
import {
  LifecycleReferenceError,
  StoreConversionPlanError,
  ListingIntentStoreError,
  type LifecycleStore,
} from "@lantern/db";
import { classifyHttpError } from "../src/http-errors.js";
import type { AuditRecorder } from "@lantern/observability";
import { LifecycleRecordCommandService } from "../src/lifecycle-record-command-service.js";
import {
  OperatorCommandService,
  type OperatorCommandServices,
} from "../src/operator-command-service.js";

const mycologist = "22222222-2222-4222-8222-222222222222";
const spore = "11111111-1111-4111-8111-111111111111";
const observationId = "3e764a1b-2ebc-4284-9003-5fc8f88afa1e";
const actorId = "payload-user:1";

const opportunityInput = {
  observationIds: [observationId],
  audience: "US searchers for mushroom growing",
  topic: "Listing visibility",
  whyNow: "A bounded public US market map exists for the keyword.",
  productConnection: "Mycologist is a legal culinary cultivation journal.",
  suggestedHypothesis: "Lead the listing with the cultivation journal.",
  estimatedHalfLifeDays: 28,
  confidence: 0.35,
  risk: "low" as const,
};

function harness(
  plans?: ConstructorParameters<typeof LifecycleRecordCommandService>[2],
  intentPlans?: ConstructorParameters<typeof LifecycleRecordCommandService>[3],
) {
  const audits: Array<{ eventType: string; applicationId?: string }> = [];
  const owned = new Map<string, Set<string>>([
    [mycologist, new Set([observationId])],
  ]);
  const opportunities = new Map<string, Opportunity>();
  const store = {
    async createOpportunity(value: Opportunity) {
      const known = owned.get(value.applicationId) ?? new Set<string>();
      const missing = value.observationIds.filter((id) => !known.has(id));
      if (missing.length > 0) {
        throw new LifecycleReferenceError(
          `Missing observations in application ${value.applicationId}: ${missing.join(", ")}`,
        );
      }
      opportunities.set(value.id, value);
      return value;
    },
    async createHypothesis(value: Hypothesis) {
      const missing = value.opportunityIds.filter(
        (id) => !opportunities.has(id),
      );
      if (missing.length > 0) {
        throw new LifecycleReferenceError(
          `Missing opportunities in application ${value.applicationId}: ${missing.join(", ")}`,
        );
      }
      return value;
    },
  } as unknown as Pick<
    LifecycleStore,
    "createOpportunity" | "createHypothesis"
  >;
  const audit: AuditRecorder = async (event) => {
    audits.push({
      eventType: event.eventType,
      ...(event.applicationId ? { applicationId: event.applicationId } : {}),
    });
  };
  const service = new LifecycleRecordCommandService(
    store,
    audit,
    plans,
    intentPlans,
  );
  const commands = new OperatorCommandService({
    lifecycleRecords: service,
    audit,
  } as OperatorCommandServices);
  return { audits, commands, opportunities };
}

describe("lifecycle record commands", () => {
  it("relays scoped intent preparation and exact binding, and audits refusal as a conflict", async () => {
    const experimentId = "33333333-3333-4333-8333-333333333333",
      requestId = "44444444-4444-4444-8444-444444444444";
    const prepare = vi.fn().mockResolvedValue({
      id: experimentId,
      status: "draft",
      listingIntentPlan: { planSha256: "a".repeat(64) },
    });
    const bind = vi.fn().mockResolvedValue({
      id: experimentId,
      status: "draft",
      listingIntentPlan: { planSha256: "a".repeat(64) },
    });
    const h = harness(undefined, { prepare, bind });
    await h.commands.execute(
      PayloadOperatorCommandSchema.parse({
        type: "experiment.listing_intent_plan.prepare",
        applicationId: mycologist,
        experimentId,
        input: { requestId },
      }),
      actorId,
    );
    expect(prepare).toHaveBeenCalledWith(mycologist, experimentId, {
      type: "operator",
      id: actorId,
      requestId,
    });
    const input = {
      requestId,
      planSha256: "a".repeat(64),
      listingProposalId: "55555555-5555-4555-8555-555555555555",
      targetContentSha256: "b".repeat(64),
    };
    const command = PayloadOperatorCommandSchema.parse({
      type: "experiment.listing_intent_plan.bind",
      applicationId: mycologist,
      experimentId,
      input,
    });
    await h.commands.execute(command, actorId);
    expect(bind).toHaveBeenCalledWith(
      mycologist,
      experimentId,
      input.planSha256,
      { type: "operator", id: actorId, requestId },
      {
        listingProposalId: input.listingProposalId,
        targetContentSha256: input.targetContentSha256,
      },
    );
    const refusal = new ListingIntentStoreError(
      "Acquisition observation window is still active",
    );
    bind.mockRejectedValueOnce(refusal);
    await expect(h.commands.execute(command, actorId)).rejects.toBe(refusal);
    expect(classifyHttpError(refusal)?.status).toBe(409);
    expect(h.audits.map((event) => event.eventType)).toEqual([
      "experiment.listing_intent_plan_prepared",
      "experiment.listing_intent_plan_bound",
      "experiment.listing_intent_plan_refused",
    ]);
  });
  it("relays the exact reviewed-plan binding and audits a domain refusal as 409", async () => {
    const experimentId = "33333333-3333-4333-8333-333333333333",
      requestId = "44444444-4444-4444-8444-444444444444";
    const bind = vi
      .fn()
      .mockResolvedValue({ id: experimentId, status: "draft" });
    const h = harness({ bind });
    const command = PayloadOperatorCommandSchema.parse({
      type: "experiment.store_conversion_plan.bind",
      applicationId: mycologist,
      experimentId,
      input: {
        requestId,
        planSha256: "a".repeat(64),
        listingProposalId: "55555555-5555-4555-8555-555555555555",
        targetContentSha256: "b".repeat(64),
      },
    });
    await expect(h.commands.execute(command, actorId)).resolves.toMatchObject({
      status: "draft",
    });
    expect(bind).toHaveBeenCalledWith(
      mycologist,
      experimentId,
      "a".repeat(64),
      { type: "operator", id: actorId, requestId },
      {
        listingProposalId: "55555555-5555-4555-8555-555555555555",
        targetContentSha256: "b".repeat(64),
      },
    );
    expect(h.audits.map((e) => e.eventType)).toContain(
      "experiment.observed_measurement_plan_bound",
    );
    const refusal = new StoreConversionPlanError(
      "Baseline source observations are stale",
    );
    bind.mockRejectedValueOnce(refusal);
    await expect(h.commands.execute(command, actorId)).rejects.toBe(refusal);
    expect(h.audits.map((e) => e.eventType)).toContain(
      "experiment.observed_measurement_plan_refused",
    );
    expect(classifyHttpError(refusal)?.status).toBe(409);
  });
  it("records an opportunity for the scoped application and audits it", async () => {
    const { audits, commands, opportunities } = harness();
    const command = PayloadOperatorCommandSchema.parse({
      type: "lifecycle.opportunity.record",
      applicationId: mycologist,
      input: opportunityInput,
    });
    const stored = (await commands.execute(command, actorId)) as Opportunity;
    expect(stored.applicationId).toBe(mycologist);
    expect(stored.observationIds).toEqual([observationId]);
    expect(opportunities.get(stored.id)?.applicationId).toBe(mycologist);
    expect(audits).toEqual([
      { eventType: "opportunity.recorded", applicationId: mycologist },
    ]);
  });

  it("refuses another application's observation and writes no audit", async () => {
    const { audits, commands } = harness();
    const command = PayloadOperatorCommandSchema.parse({
      type: "lifecycle.opportunity.record",
      applicationId: spore,
      input: opportunityInput,
    });
    await expect(commands.execute(command, actorId)).rejects.toBeInstanceOf(
      LifecycleReferenceError,
    );
    expect(audits).toEqual([]);
  });

  it("records a hypothesis only for an opportunity in the same application", async () => {
    const { audits, commands } = harness();
    const opportunity = (await commands.execute(
      PayloadOperatorCommandSchema.parse({
        type: "lifecycle.opportunity.record",
        applicationId: mycologist,
        input: opportunityInput,
      }),
      actorId,
    )) as Opportunity;
    const hypothesis = (await commands.execute(
      PayloadOperatorCommandSchema.parse({
        type: "lifecycle.hypothesis.record",
        applicationId: mycologist,
        input: {
          opportunityIds: [opportunity.id],
          statement:
            "Leading with the cultivation journal raises visibility within 28 days.",
          falsificationCondition:
            "Fails if a later US map still omits Mycologist 28 days after the listing change.",
          audience: "US searchers for mushroom growing",
          confidence: 0.35,
        },
      }),
      actorId,
    )) as Hypothesis;
    expect(hypothesis.applicationId).toBe(mycologist);
    expect(hypothesis.opportunityIds).toEqual([opportunity.id]);
    expect(audits.map((event) => event.eventType)).toEqual([
      "opportunity.recorded",
      "hypothesis.recorded",
    ]);
  });
});
