import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  AgentRunIdSchema,
  ApplicationIdSchema,
  MoneyMicrosSchema,
  IdempotencyKeySchema,
  CapabilityAutonomyPolicyBodySchema,
  BudgetReservationRequestSchema,
  type BudgetReservationRequest,
} from "@lantern/contracts";
import {
  IdempotencyConflictError,
  PostgresBudgetStore,
  PostgresBilledToolCallStore,
  PostgresIntegrationConnectionStore,
  PostgresCapabilityAutonomyStore,
  canonicalSha256,
  PostgresBilledToolEvidenceStore,
  PostgresBilledToolDiagnosticStore,
  PostgresEvidenceStore,
  PostgresLifecycleStore,
  PostgresRunStore,
  BilledToolEvidenceConflictError,
  BilledToolEvidenceInvariantError,
} from "@lantern/db";
import { createLogger } from "@lantern/observability";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { enableBilledToolPolicy } from "../../../test-support/billed-tool-policy.js";
import {
  BilledToolCallService,
  BilledToolPolicyError,
  BilledToolAmbiguousError,
  BilledToolCostOverrunError,
} from "../src/billed-tool-call-service.js";
import { CapabilityAutonomyService } from "../src/capability-autonomy-service.js";
import { createPostgresEveBudgetPort } from "../src/eve-host.js";
import { UnifapiSerpEvidenceProjector } from "../src/unifapi-serp-evidence.js";

const databaseUrl = databaseUrlForTests();
if (!databaseUrl) {
  describe.skip("billed-tool cost attribution PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_cost_link_${randomBytes(6).toString("hex")}`;
  const applicationId = ApplicationIdSchema.parse(randomUUID());
  const otherApplicationId = ApplicationIdSchema.parse(randomUUID());
  const companyId = randomUUID();
  const runId = AgentRunIdSchema.parse(randomUUID());
  const connectionId = randomUUID();
  const capability = "market.research.public_data";
  const toolId = "unifapi.public_data";
  const setup = postgres(databaseUrl, { max: 1, prepare: false });
  const sql = postgres(databaseUrl, {
    max: 4,
    prepare: false,
    connection: { search_path: `${schema},public` },
  });
  let budgets: PostgresBudgetStore;
  let calls: PostgresBilledToolCallStore;
  let service: BilledToolCallService;
  const session = {
    sessionId: "cost-link-session",
    binding: {
      applicationId,
      runId,
      agentId: "researcher",
      agentRevision: "v1",
      requestSha256: "a".repeat(64),
      sessionId: "eve-session-1",
      turnId: "turn-1",
      status: "active" as const,
      modelClass: "default" as const,
      toolGrants: [toolId],
      connectionGrants: [connectionId],
      pendingInputRequests: [],
      completedMessage: null,
      streamIndex: 1,
      usage: {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costMicros: 0,
      },
      output: null,
      error: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  };
  const request = (callId: string) => ({
    callId,
    toolId,
    connectionId,
    request: { query: "mushrooms" },
    estimatedCostMicros: "600",
  });

  beforeAll(async () => {
    await setup.unsafe(`CREATE SCHEMA "${schema}"`);
    await setup.unsafe(`SET search_path TO "${schema}", public`);
    await setup.unsafe("SELECT pg_advisory_lock(724651989)");
    try {
      const directory = new URL("../../db/migrations/", import.meta.url);
      const source = readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) => readFileSync(new URL(name, directory), "utf8"))
        .join("\n");
      await setup.unsafe(source);
    } finally {
      await setup.unsafe("SELECT pg_advisory_unlock(724651989)");
    }
    await setup`INSERT INTO companies (id, slug, name, status)
      VALUES (${companyId}, ${schema}, 'Cost Link', 'active')`;
    await setup`INSERT INTO applications
      (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES (${applicationId}, ${companyId}, 'cost-link', 'Cost Link', 'active', 1000000),
             (${otherApplicationId}, ${companyId}, 'other-cost-link', 'Other', 'active', 1000000)`;
    await setup`INSERT INTO agent_runs
      (id, company_id, application_id, role, capability, input,
       idempotency_key, trace_id, requested_by_kind, requested_by_id)
      VALUES (${runId}, ${companyId}, ${applicationId}, 'researcher', ${capability},
              '{}', 'cost-link-run', ${randomUUID()}, 'human', 'operator')`;
    await setup`INSERT INTO integration_connections
      (id, company_id, application_id, scope, provider, display_name,
       capabilities, secret_ref, granted_scopes, account_identity,
       manifest_revision, created_by)
      VALUES (${connectionId}, ${companyId}, ${applicationId}, 'application', 'unifapi',
              'Fixture', ${setup.json([capability])}, 'UNIFAPI_API_KEY',
              '["unifapi.public_data.read"]', 'fixture', 'v1', 'test')`;
    await setup`UPDATE agent_runs SET status = 'running' WHERE id = ${runId}`;
    await enableBilledToolPolicy(sql, applicationId);
    budgets = new PostgresBudgetStore(sql);
    calls = new PostgresBilledToolCallStore(sql);
    service = new BilledToolCallService(
      calls,
      budgets,
      new PostgresIntegrationConnectionStore(sql),
      [
        {
          toolId,
          provider: "unifapi",
          capability,
          grantedScope: "unifapi.public_data.read",
          maxEstimatedCostMicros: "1000",
        },
      ],
      createLogger({ service: "cost-link-test", level: "silent" }),
    );
  });
  afterAll(async () => {
    await sql.end({ timeout: 5 });
    await setup.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await setup.end({ timeout: 5 });
  });

  describe("billed-tool cost attribution PostgreSQL integration", () => {
    it("links one settled research cost to canonical evidence, rejects changed/foreign replay, and keeps rows immutable", async () => {
      const authorized = await service.authorize(
        session,
        request("evidence-receipt"),
      );
      await service.dispatch(session, "evidence-receipt");
      const result = {
        provider: "unifapi",
        operation: "seo.serp",
        providerRequestId: "receipt-provider-1",
        query: "mushrooms",
        location: "United States",
        language: "en",
        device: "mobile",
        observedAt: new Date().toISOString(),
        totalResults: 2,
        serpFeatures: [],
        questions: [],
        results: [
          {
            rank: 1,
            type: "organic",
            title: "Growing",
            url: "https://example.com/grow",
            domain: "example.com",
            snippet: "untrusted claim",
            paid: false,
          },
          {
            rank: 2,
            type: "organic",
            title: "Unsafe",
            url: "http://unsafe.example.com",
            domain: "unsafe.example.com",
            snippet: null,
            paid: false,
          },
        ],
        creditsCharged: 1,
        recordsCharged: 2,
        truncatedDueToBalance: false,
      };
      const settled = await service.complete(session, "evidence-receipt", {
        kind: "success",
        actualCostMicros: "450",
        providerRequestId: "receipt-provider-1",
        result,
      });
      const receipts = new PostgresBilledToolEvidenceStore(sql);
      const projector = new UnifapiSerpEvidenceProjector(
        service,
        new PostgresRunStore(sql),
        new PostgresEvidenceStore(sql),
        new PostgresLifecycleStore(sql),
        createLogger({ service: "receipt-test", level: "silent" }),
        receipts,
      );
      const [first, replay] = await Promise.all([
        projector.project(session, "evidence-receipt"),
        projector.project(session, "evidence-receipt"),
      ]);
      expect(replay).toEqual(first);
      const diagnostic = await new PostgresBilledToolDiagnosticStore(sql).get(
        applicationId,
        settled.id,
      );
      const receipt = diagnostic.evidenceReceipt;
      expect(receipt).toMatchObject({
        applicationId,
        billedToolCallId: settled.id,
        runId,
        reservationId: authorized.call.budgetReservationId,
        actualCostMicros: "450",
        skippedResultCount: 1,
        dispatchPermissionGranted: false,
        links: [
          {
            evidenceId: first.evidenceIds[0],
            observationId: first.observationIds[0],
          },
        ],
      });
      if (!receipt) throw new Error("Missing receipt");
      const input = {
        applicationId,
        billedToolCallId: settled.id,
        links: receipt.links,
        skippedResultCount: receipt.skippedResultCount,
      };
      expect(await receipts.record(input)).toEqual(receipt);
      await expect(
        receipts.record({ ...input, links: [], skippedResultCount: 2 }),
      ).rejects.toBeInstanceOf(BilledToolEvidenceConflictError);
      await expect(
        receipts.record({ ...input, applicationId: otherApplicationId }),
      ).rejects.toThrow("canonical successful settled call");
      for (const table of [
        "billed_tool_evidence_receipts",
        "billed_tool_evidence_links",
      ]) {
        await expect(
          sql.unsafe(`TRUNCATE ${table} CASCADE`),
        ).rejects.toMatchObject({ code: "23514" });
        await expect(
          sql.unsafe(`DELETE FROM ${table} WHERE application_id = $1`, [
            applicationId,
          ]),
        ).rejects.toMatchObject({ code: "23514" });
        await expect(
          sql.unsafe(
            `UPDATE ${table} SET billed_tool_call_id = billed_tool_call_id WHERE application_id = $1`,
            [applicationId],
          ),
        ).rejects.toMatchObject({ code: "23514" });
      }
      const [counts] = await sql<
        { receipts: number; links: number; cost: string }[]
      >`
        SELECT (SELECT count(*)::int FROM billed_tool_evidence_receipts WHERE application_id = ${applicationId}) AS receipts,
          (SELECT count(*)::int FROM billed_tool_evidence_links WHERE application_id = ${applicationId}) AS links,
          (SELECT actual_cost_micros::text FROM budget_reservations WHERE application_id = ${applicationId} AND id = ${receipt.reservationId}) AS cost`;
      expect(counts).toEqual({ receipts: 1, links: 1, cost: "450" });
      await expect(
        sql`DELETE FROM evidence_records WHERE application_id = ${applicationId} AND id = ${first.evidenceIds[0]!}`,
      ).rejects.toMatchObject({ code: "23503" });
      await expect(
        sql`DELETE FROM observations WHERE application_id = ${applicationId} AND id = ${first.observationIds[0]!}`,
      ).rejects.toMatchObject({ code: "23514" });
      const [event] = await sql<
        { run_id: string | null; payload: { causationId: string } }[]
      >`
        SELECT run_id::text, payload FROM company_events
        WHERE application_id = ${applicationId} AND aggregate_id = ${first.evidenceIds[0]!} AND event_type = 'evidence.recorded'`;
      expect(event).toMatchObject({
        run_id: null,
        payload: { causationId: settled.id },
      });
      const evidenceStore = new PostgresEvidenceStore(sql);
      const original = await evidenceStore.get(
        applicationId,
        first.evidenceIds[0]!,
      );
      if (!original) throw new Error("Missing projected evidence");
      const runEvidence = await evidenceStore.record({
        ...original,
        id: randomUUID(),
        causationId: runId,
      });
      const [runEvent] = await sql<
        { run_id: string; payload: { causationId: string } }[]
      >`
        SELECT run_id::text, payload FROM company_events WHERE application_id = ${applicationId} AND aggregate_id = ${runEvidence.id} AND event_type = 'evidence.recorded'`;
      expect(runEvent).toMatchObject({
        run_id: runId,
        payload: { causationId: runId },
      });
    });

    it("refuses nonexistent projection links and unsettled calls, while retaining zero-output settled cost", async () => {
      const authorized = await service.authorize(
        session,
        request("empty-evidence-receipt"),
      );
      const receipts = new PostgresBilledToolEvidenceStore(sql);
      const input = {
        applicationId,
        billedToolCallId: authorized.call.id,
        links: [],
        skippedResultCount: 0,
      };
      await expect(receipts.record(input)).rejects.toThrow(
        "canonical successful settled call",
      );
      await service.dispatch(session, "empty-evidence-receipt");
      await service.complete(session, "empty-evidence-receipt", {
        kind: "success",
        actualCostMicros: "300",
        providerRequestId: "empty-provider",
        result: {
          provider: "unifapi",
          operation: "seo.serp",
          providerRequestId: "empty-provider",
          query: "mushrooms",
          location: "US",
          language: "en",
          device: "mobile",
          observedAt: new Date().toISOString(),
          totalResults: 0,
          serpFeatures: [],
          questions: [],
          results: [],
          creditsCharged: 1,
          recordsCharged: 0,
          truncatedDueToBalance: false,
        },
      });
      await expect(
        receipts.record({
          ...input,
          links: [
            {
              evidenceId: randomUUID(),
              observationId: randomUUID(),
              evidenceSha256: "a".repeat(64),
              observationSha256: "b".repeat(64),
            },
          ],
        }),
      ).rejects.toThrow("result count mismatch");
      const projector = new UnifapiSerpEvidenceProjector(
        service,
        new PostgresRunStore(sql),
        new PostgresEvidenceStore(sql),
        new PostgresLifecycleStore(sql),
        createLogger({ service: "empty-receipt-test", level: "silent" }),
        receipts,
      );
      await expect(
        projector.project(session, "empty-evidence-receipt"),
      ).resolves.toEqual({
        evidenceIds: [],
        observationIds: [],
        skippedResultCount: 0,
      });
      const receipt = await receipts.record(input);
      expect(receipt.actualCostMicros).toBe("300");
      expect(receipt.links).toEqual([]);
      expect(
        (
          await new PostgresBilledToolDiagnosticStore(sql).get(
            applicationId,
            authorized.call.id,
          )
        ).evidenceReceipt,
      ).toEqual(receipt);
    });
    it("rejects missing or wrong-cause evidence and tampered canonical outcome digests before writing a receipt", async () => {
      const authorized = await service.authorize(
        session,
        request("invalid-evidence-receipt"),
      );
      await service.dispatch(session, "invalid-evidence-receipt");
      await service.complete(session, "invalid-evidence-receipt", {
        kind: "success",
        actualCostMicros: "100",
        providerRequestId: "invalid-fixture",
        result: { results: [{}] },
      });
      const receipts = new PostgresBilledToolEvidenceStore(sql);
      const input = {
        applicationId,
        billedToolCallId: authorized.call.id,
        links: [
          {
            evidenceId: randomUUID(),
            observationId: randomUUID(),
            evidenceSha256: "a".repeat(64),
            observationSha256: "b".repeat(64),
          },
        ],
        skippedResultCount: 0,
      };
      await expect(receipts.record(input)).rejects.toThrow(
        "canonical evidence link mismatch",
      );
      await expect(receipts.record(input)).rejects.toBeInstanceOf(
        BilledToolEvidenceInvariantError,
      );
      const [existing] = await sql<
        { receipt: { links: typeof input.links } }[]
      >`SELECT receipt FROM billed_tool_evidence_receipts WHERE application_id = ${applicationId} AND jsonb_array_length(receipt->'links') > 0 LIMIT 1`;
      if (!existing) throw new Error("Expected canonical receipt fixture");
      await expect(
        receipts.record({ ...input, links: existing.receipt.links }),
      ).rejects.toThrow("canonical evidence link mismatch");
      await sql`UPDATE billed_tool_calls SET outcome_sha256 = ${"f".repeat(64)} WHERE application_id = ${applicationId} AND id = ${authorized.call.id}`;
      await expect(receipts.record(input)).rejects.toThrow(
        "outcome or settlement mismatch",
      );
      expect(
        await sql`SELECT count(*)::int AS count FROM billed_tool_evidence_receipts WHERE application_id = ${applicationId} AND billed_tool_call_id = ${authorized.call.id}`,
      ).toEqual([{ count: 0 }]);
    });

    it("consumes authoritative rolling accounting in previews and draft simulations without dispatch", async () => {
      const rollingApplicationId = randomUUID();
      const rollingRunId = randomUUID();
      const rollingConnectionId = randomUUID();
      await sql`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros)
        VALUES (${rollingApplicationId}, ${companyId}, 'rolling', 'Rolling', 'active', 1000000)`;
      await sql`INSERT INTO agent_runs (id, company_id, application_id, role, capability, input,
        idempotency_key, trace_id, requested_by_kind, requested_by_id)
        VALUES (${rollingRunId}, ${companyId}, ${rollingApplicationId}, 'researcher', ${capability},
        '{}', 'rolling-run', ${randomUUID()}, 'human', 'operator')`;
      await sql`INSERT INTO integration_connections (id, company_id, application_id, scope, provider,
        display_name, capabilities, secret_ref, granted_scopes, account_identity, manifest_revision, created_by)
        VALUES (${rollingConnectionId}, ${companyId}, ${rollingApplicationId}, 'application', 'unifapi',
        'Rolling', ${sql.json([capability])}, 'UNIFAPI_API_KEY', '["unifapi.public_data.read"]', 'fixture', 'v1', 'test')`;
      await sql`UPDATE agent_runs SET status = 'running' WHERE id = ${rollingRunId}`;
      const rollingSession = {
        ...session,
        binding: {
          ...session.binding,
          applicationId: rollingApplicationId,
          runId: rollingRunId,
          connectionGrants: [rollingConnectionId],
        },
      };
      const rollingRequest = {
        ...request("rolling-held"),
        connectionId: rollingConnectionId,
      };
      await service.authorize(rollingSession, rollingRequest);
      let asOf = new Date(Date.now() + 1000).toISOString();
      const autonomyStore = new PostgresCapabilityAutonomyStore(sql);
      const actor = { kind: "human", id: "operator" } as const;
      const autonomy = new CapabilityAutonomyService(
        autonomyStore,
        async () => {},
        async () => false,
        () => new Date(asOf),
        createLogger({ service: "rolling-test", level: "silent" }),
      );
      await sql`INSERT INTO application_controls (application_id, external_actions_enabled)
        VALUES (${rollingApplicationId}, true)
        ON CONFLICT (application_id) DO UPDATE SET external_actions_enabled = true`;
      const policy = CapabilityAutonomyPolicyBodySchema.parse({
        capability,
        actionType: "billed_tool_call",
        autonomyLevel: "bounded_spend",
        maxRiskClass: 1,
        reversibleOnly: true,
        permittedAudienceClasses: ["internal", "existing_users"],
        maxAudienceSize: null,
        timeWindows: null,
        maxSpendPerActionMicros: "600",
        rollingSpendCeiling: { periodDays: 7, ceilingMicros: "650" },
        evidence: { minimumCount: 0, maxAgeSeconds: 3600 },
        effectiveFrom: "2026-01-01T00:00:00.000Z",
        expiresAt: "2100-01-01T00:00:00.000Z",
      });
      const active = await autonomy.createDraft(
        rollingApplicationId,
        { requestId: randomUUID(), policy, reason: "bounded accounting test" },
        actor,
      );
      await autonomy.activate(
        rollingApplicationId,
        active.revision.id,
        {
          requestId: randomUUID(),
          expectedActiveRevisionId: null,
          reason: "reviewed",
        },
        actor,
      );
      const proposal = {
        capability,
        actionType: "billed_tool_call",
        impactClass: "external_mutation" as const,
        riskClass: 1 as const,
        reversible: true,
        proposedSpendMicros: MoneyMicrosSchema.parse("50"),
        audienceClass: "existing_users" as const,
        // This accounting policy requires no evidence; references must now be canonical UUIDs.
        evidence: [],
      };
      const result = await autonomy.preview(rollingApplicationId, proposal);
      expect(result.disposition).toBe("authorize_without_approval");
      expect(result.constraints.spendMicros).toMatchObject({
        rollingSpend: {
          status: "checked",
          projectedMicros: "650",
          snapshot: {
            settledSpendMicros: "0",
            outstandingReservedMicros: "600",
            policyRevisionId: active.revision.id,
            asOf,
          },
        },
      });
      expect(
        (
          await autonomy.preview(rollingApplicationId, {
            ...proposal,
            proposedSpendMicros: MoneyMicrosSchema.parse("51"),
          })
        ).reasons,
      ).toContain("rolling_spend_ceiling_exceeded");
      const draft = await autonomy.createDraft(
        rollingApplicationId,
        {
          requestId: randomUUID(),
          policy: {
            ...policy,
            rollingSpendCeiling: {
              periodDays: 14,
              ceilingMicros: MoneyMicrosSchema.parse("649"),
            },
          },
          reason: "compare ceiling",
        },
        actor,
      );
      const simulation = await autonomy.simulateDraft(
        rollingApplicationId,
        draft.revision.id,
        {
          requestId: randomUUID(),
          expectedPolicySha256: draft.revision.policySha256,
          proposal,
        },
        actor,
      );
      expect(simulation.currentEvaluation.disposition).toBe(
        "authorize_without_approval",
      );
      expect(simulation.draftEvaluation.reasons).toContain(
        "rolling_spend_ceiling_exceeded",
      );
      expect(simulation.limitations).toMatchObject({
        rollingSpendChecked: true,
        dispatchPermissionGranted: false,
      });
      expect(simulation.draftEvaluation.constraints.spendMicros).toMatchObject({
        rollingSpend: {
          snapshot: { policyRevisionId: draft.revision.id, periodDays: 14 },
        },
      });
      expect(
        (
          await calls.getByInvocation(
            rollingApplicationId,
            rollingSession.sessionId,
            rollingRequest.callId,
          )
        )?.state,
      ).toBe("authorized");
      const later = await autonomyStore.evaluationContext(
        rollingApplicationId,
        capability,
        "billed_tool_call",
        {
          asOf: new Date(Date.parse(asOf) + 30 * 86_400_000).toISOString(),
        },
      );
      expect(later?.rollingSpendSnapshots?.[0]).toMatchObject({
        settledSpendMicros: "0",
        outstandingReservedMicros: "600",
      });
      const competing = {
        ...rollingRequest,
        callId: "rolling-competing",
        estimatedCostMicros: "51",
      };
      await service.authorize(rollingSession, competing);
      await expect(
        service.dispatch(rollingSession, rollingRequest.callId),
      ).rejects.toThrow(/rolling_spend_ceiling_exceeded/);
      await service.complete(rollingSession, competing.callId, {
        kind: "release",
        reasonCode: "fixture_cancelled",
      });
      await sql`UPDATE integration_connections SET enabled = false WHERE id = ${rollingConnectionId}`;
      await expect(
        service.dispatch(rollingSession, rollingRequest.callId),
      ).rejects.toBeInstanceOf(BilledToolPolicyError);
      await sql`UPDATE integration_connections SET enabled = true WHERE id = ${rollingConnectionId}`;
      const dispatched = await service.dispatch(
        rollingSession,
        rollingRequest.callId,
      );
      const [proof] = await sql<
        {
          evaluation: {
            constraints: {
              spendMicros: {
                rollingSpend: {
                  projectedMicros: string;
                  snapshot: {
                    outstandingReservedMicros: string;
                    excludedReservationId: string;
                  };
                };
              };
            };
          };
        }[]
      >`
        SELECT evaluation FROM billed_tool_admissions WHERE application_id = ${rollingApplicationId}
          AND billed_tool_call_id = ${dispatched.id} AND admitted`;
      expect(
        proof!.evaluation.constraints.spendMicros.rollingSpend,
      ).toMatchObject({
        projectedMicros: "600",
        snapshot: {
          outstandingReservedMicros: "0",
          excludedReservationId: dispatched.budgetReservationId,
        },
      });
      await service.complete(rollingSession, rollingRequest.callId, {
        kind: "success",
        actualCostMicros: "400",
        providerRequestId: "rolling-fixture",
        result: { ok: true },
      });
      // Advance the server clock after the completed settlement, independent
      // of slow CI transforms or database execution between earlier steps.
      asOf = new Date(Date.now() + 1000).toISOString();
      expect(
        (await autonomy.preview(rollingApplicationId, proposal)).constraints
          .spendMicros,
      ).toMatchObject({
        rollingSpend: {
          snapshot: {
            settledSpendMicros: "400",
            outstandingReservedMicros: "0",
          },
          projectedMicros: "450",
        },
      });
      const [ledger] = await sql<
        { settled_at: Date }[]
      >`SELECT settled_at FROM budget_reservations WHERE application_id = ${rollingApplicationId} AND id = ${dispatched.budgetReservationId}`;
      const otherCapability = "market.other";
      const otherDraft = await autonomy.createDraft(
        rollingApplicationId,
        {
          requestId: randomUUID(),
          policy: { ...policy, capability: otherCapability },
          reason: "scope test",
        },
        actor,
      );
      const otherContext = await autonomyStore.evaluationContext(
        rollingApplicationId,
        otherCapability,
        "billed_tool_call",
        {
          asOf,
          draftRevisionId: otherDraft.revision.id,
        },
      );
      expect(otherContext?.rollingSpendSnapshots?.[0]).toMatchObject({
        settledSpendMicros: "0",
        outstandingReservedMicros: "0",
      });
      const foreign = await autonomyStore.evaluationContext(
        otherApplicationId,
        capability,
        "billed_tool_call",
        {
          asOf,
          draftRevisionId: active.revision.id,
        },
      );
      expect(foreign?.rollingSpendSnapshots).toEqual([]);
      const settlement = new Date(ledger!.settled_at).getTime();
      for (const [delta, settled, outstanding] of [
        [0, "0", "600"],
        [7 * 86_400_000, "400", "0"],
        [7 * 86_400_000 + 1, "0", "0"],
      ] as const) {
        const boundary = await autonomyStore.evaluationContext(
          rollingApplicationId,
          capability,
          "billed_tool_call",
          {
            asOf: new Date(settlement + delta).toISOString(),
          },
        );
        expect(boundary?.rollingSpendSnapshots?.[0]).toMatchObject({
          settledSpendMicros: settled,
          outstandingReservedMicros: outstanding,
        });
      }
      const modelBudget = createPostgresEveBudgetPort(sql);
      const modelRequest = {
        applicationId: rollingApplicationId,
        agentRunId: rollingRunId,
        model: "gpt-5-mini",
        estimatedCostMicros: "100",
        idempotencyKey: "rolling-model-cost",
      };
      const [model, duplicate] = await Promise.all([
        modelBudget.reserve(modelRequest),
        modelBudget.reserve(modelRequest),
      ]);
      expect(duplicate.reservationId).toBe(model.reservationId);
      expect(
        await sql`SELECT executor, model FROM budget_model_attributions WHERE application_id = ${rollingApplicationId}`,
      ).toEqual([{ executor: "eve", model: "gpt-5-mini" }]);
      expect(
        (await autonomy.preview(rollingApplicationId, proposal)).constraints
          .spendMicros,
      ).toMatchObject({
        rollingSpend: {
          snapshot: {
            settledSpendMicros: "400",
            outstandingReservedMicros: "0",
          },
        },
      });
      await modelBudget.settle(rollingApplicationId, model.reservationId, "80");
      expect(
        (await autonomy.preview(rollingApplicationId, proposal)).constraints
          .spendMicros,
      ).toMatchObject({
        rollingSpend: {
          snapshot: {
            settledSpendMicros: "400",
            outstandingReservedMicros: "0",
          },
        },
      });
      expect(
        await sql`SELECT sum(actual_cost_micros)::text AS spent FROM budget_reservations WHERE application_id = ${rollingApplicationId}`,
      ).toEqual([{ spent: "480" }]);
      await expect(
        modelBudget.reserve({ ...modelRequest, model: "gpt-5.5" }),
      ).rejects.toBeInstanceOf(IdempotencyConflictError);
      const internalModelRequest = {
        applicationId: rollingApplicationId,
        agentRunId: rollingRunId,
        agentId: "eve-agent-host",
        toolId: "eve:gpt-5-mini",
        estimatedCostMicros: "100",
        occurredAt: asOf,
        modelAttribution: { executor: "eve", model: "gpt-5-mini" },
      };
      for (const [label, extra] of [
        ["foreign-run", { applicationId: otherApplicationId }],
        ["wrong-writer", { agentId: "researcher" }],
        ["wrong-model", { toolId: "eve:gpt-5.5" }],
      ] as const) {
        const refusal = budgets.reserve(
          BudgetReservationRequestSchema.parse({
            ...internalModelRequest,
            ...extra,
          }),
          IdempotencyKeySchema.parse(`model-refusal-${label}`),
        );
        if (label === "foreign-run")
          await expect(refusal).rejects.toThrow(
            "WorkspaceSpendingReservationScopeMismatch",
          );
        else await expect(refusal).rejects.toMatchObject({ code: "23514" });
      }
      expect(
        await sql`SELECT count(*)::int AS count FROM budget_reservations WHERE application_id = ${otherApplicationId}`,
      ).toEqual([{ count: 0 }]);
      expect(
        await sql`SELECT count(*)::int AS count FROM budget_reservations WHERE application_id = ${rollingApplicationId}`,
      ).toEqual([{ count: 3 }]);
      for (const mutation of [
        sql`UPDATE budget_model_attributions SET model = 'gpt-5.5' WHERE application_id = ${rollingApplicationId}`,
        sql`DELETE FROM budget_model_attributions WHERE application_id = ${rollingApplicationId}`,
        sql`UPDATE budget_reservations SET tool_id = 'changed' WHERE application_id = ${rollingApplicationId} AND id = ${model.reservationId}`,
        sql`TRUNCATE budget_model_attributions`,
      ])
        await expect(mutation).rejects.toMatchObject({ code: "23514" });
      const impostor = await calls.prepare({
        applicationId: rollingApplicationId,
        runId: rollingRunId,
        sessionId: rollingSession.sessionId,
        callId: "model-reuse",
        toolId,
        connectionId: rollingConnectionId,
        requestSha256: "e".repeat(64),
        estimatedCostMicros: "100",
      });
      await expect(
        calls.attachReservation(
          rollingApplicationId,
          impostor.id,
          model.reservationId,
        ),
      ).rejects.toMatchObject({ code: "23514" });
      const legacy = await budgets.reserve(
        BudgetReservationRequestSchema.parse({
          applicationId: rollingApplicationId,
          agentRunId: rollingRunId,
          agentId: "eve-agent-host",
          toolId: "eve:gpt-5-mini",
          estimatedCostMicros: "100",
          occurredAt: asOf,
        }),
        IdempotencyKeySchema.parse("rolling-legacy-unknown"),
      );
      await expect(sql`INSERT INTO budget_model_attributions (application_id, reservation_id, executor, model)
        VALUES (${rollingApplicationId}, ${legacy.reservationId}, 'eve', 'gpt-5-mini')`).rejects.toMatchObject(
        { code: "23514" },
      );
      const incomplete = await autonomy.preview(rollingApplicationId, proposal);
      expect(incomplete.reasons).toContain("rolling_spend_unavailable");
      expect(incomplete.constraints.ledgerCompleteness).toMatchObject({
        source: "budget_ledger",
        applicationId: rollingApplicationId,
        status: "blocked",
        blockerCount: 1,
        truncated: false,
        dispatchPermissionGranted: false,
        blockers: [
          {
            reservationId: legacy.reservationId,
            status: "reserved",
            reasons: ["unclassified_exposure"],
          },
        ],
      });
      const incompleteSimulation = await autonomy.simulateDraft(
        rollingApplicationId,
        draft.revision.id,
        {
          requestId: randomUUID(),
          expectedPolicySha256: draft.revision.policySha256,
          proposal,
        },
        actor,
      );
      expect(incompleteSimulation.limitations.rollingSpendChecked).toBe(false);
      expect(
        incompleteSimulation.currentEvaluation.constraints.ledgerCompleteness,
      ).toMatchObject({
        policyRevisionId: incomplete.policyRevisionId,
        status: "blocked",
        blockerCount: 1,
      });
      expect(
        incompleteSimulation.draftEvaluation.constraints.ledgerCompleteness,
      ).toMatchObject({
        policyRevisionId: draft.revision.id,
        status: "blocked",
        blockerCount: 1,
      });
      for (let index = 0; index < 26; index++)
        await budgets.reserve(
          BudgetReservationRequestSchema.parse({
            applicationId: rollingApplicationId,
            agentRunId: rollingRunId,
            agentId: "manual",
            toolId: "operator:unknown",
            estimatedCostMicros: "1",
            occurredAt: asOf,
          }),
          IdempotencyKeySchema.parse(`diagnostic-unknown-${String(index)}`),
        );
      const bounded = await autonomy.preview(rollingApplicationId, proposal);
      const diagnostics = bounded.constraints.ledgerCompleteness as {
        blockers: { reservationId: string }[];
        blockerCount: number;
        truncated: boolean;
      };
      const oracle = await sql<
        { id: string }[]
      >`SELECT r.id::text FROM budget_reservations r
        LEFT JOIN budget_call_attributions a ON a.application_id = r.application_id AND a.reservation_id = r.id
        LEFT JOIN budget_model_attributions m ON m.application_id = r.application_id AND m.reservation_id = r.id
        WHERE r.application_id = ${rollingApplicationId} AND r.status = 'reserved' AND a.reservation_id IS NULL AND m.reservation_id IS NULL
        ORDER BY r.id LIMIT 25`;
      expect(diagnostics.blockerCount).toBe(27);
      expect(diagnostics.truncated).toBe(true);
      expect(diagnostics.blockers.map((b) => b.reservationId)).toEqual(
        oracle.map((r) => r.id),
      );
      expect(bounded.reasons).toContain("rolling_spend_unavailable");
      const modelHistory =
        await sql`SELECT reservation_id, executor, model FROM budget_model_attributions
        WHERE application_id = ${rollingApplicationId} ORDER BY reservation_id`;
      expect(modelHistory).toHaveLength(1);
      await expect(
        sql`DELETE FROM applications WHERE id = ${rollingApplicationId}`,
      ).rejects.toMatchObject({
        code: "23001",
        constraint_name:
          "workspace_spending_attributions_company_application_fk",
      });
      expect(
        await sql`SELECT reservation_id, executor, model FROM budget_model_attributions
        WHERE application_id = ${rollingApplicationId} ORDER BY reservation_id`,
      ).toEqual(modelHistory);
    });
    it("atomically links one reservation under concurrent authorization and preserves actual settlement", async () => {
      const [first, retry] = await Promise.all([
        service.authorize(session, request("concurrent")),
        service.authorize(session, request("concurrent")),
      ]);
      expect(first.call.id).toBe(retry.call.id);
      expect(first.call.budgetReservationId).toBe(
        retry.call.budgetReservationId,
      );
      const reservationId = first.call.budgetReservationId!;
      expect(
        await budgets.getBilledToolAttribution(applicationId, reservationId),
      ).toEqual({
        billedToolCallId: first.call.id,
        capability,
        actionType: "billed_tool_call",
      });
      expect(
        await sql`SELECT count(*)::int AS count FROM budget_call_attributions
        WHERE application_id = ${applicationId} AND billed_tool_call_id = ${first.call.id}`,
      ).toEqual([{ count: 1 }]);
      expect(
        await budgets.getBilledToolAttribution(
          otherApplicationId,
          reservationId,
        ),
      ).toBeNull();
      await service.dispatch(session, "concurrent");
      await service.complete(session, "concurrent", {
        kind: "success",
        actualCostMicros: "0450",
        providerRequestId: "provider-1",
        result: {},
      });
      expect(
        await sql`SELECT status, actual_cost_micros::text FROM budget_reservations
        WHERE application_id = ${applicationId} AND id = ${reservationId}`,
      ).toEqual([{ status: "settled", actual_cost_micros: "450" }]);
      expect(
        await budgets.getBilledToolAttribution(applicationId, reservationId),
      ).toMatchObject({ billedToolCallId: first.call.id, capability });
    });

    it("protects accounting clocks from moving costs between windows", async () => {
      const authorized = await service.authorize(session, request("clocks"));
      const reservationId = authorized.call.budgetReservationId!;
      await expect(sql`UPDATE budget_reservations SET occurred_at = occurred_at + interval '1 day'
        WHERE application_id = ${applicationId} AND id = ${reservationId}`).rejects.toMatchObject(
        { code: "23514" },
      );
      await service.dispatch(session, "clocks");
      await service.complete(session, "clocks", {
        kind: "success",
        actualCostMicros: "450",
        providerRequestId: "clocks-provider",
        result: {},
      });
      await expect(sql`UPDATE budget_reservations SET settled_at = settled_at + interval '1 day'
        WHERE application_id = ${applicationId} AND id = ${reservationId}`).rejects.toMatchObject(
        { code: "23514" },
      );
    });

    it("recovers a crash between reservation and attachment without losing identity or reserving twice", async () => {
      const attach = vi
        .spyOn(calls, "attachReservation")
        .mockRejectedValueOnce(new Error("crash after reservation commit"));
      try {
        await expect(
          service.authorize(session, request("recover")),
        ).rejects.toThrow("crash after reservation commit");
        const preparing = await calls.getByInvocation(
          applicationId,
          session.sessionId,
          "recover",
        );
        expect(preparing).toMatchObject({
          state: "preparing",
          budgetReservationId: null,
        });
        const links =
          await sql`SELECT reservation_id::text FROM budget_call_attributions
          WHERE application_id = ${applicationId} AND billed_tool_call_id = ${preparing!.id}`;
        expect(links).toHaveLength(1);
        const recovered = await service.authorize(session, request("recover"));
        expect(recovered.call).toMatchObject({
          state: "authorized",
          budgetReservationId: links[0]!.reservation_id,
        });
        expect(
          await sql`SELECT reservation_id::text FROM budget_call_attributions
          WHERE application_id = ${applicationId} AND billed_tool_call_id = ${preparing!.id}`,
        ).toEqual(links);
      } finally {
        attach.mockRestore();
      }
    });

    it("retains overrun cost and its identity before reporting failure", async () => {
      const authorized = await service.authorize(session, request("overrun"));
      await service.dispatch(session, "overrun");
      await expect(
        service.complete(session, "overrun", {
          kind: "success",
          actualCostMicros: "700",
          providerRequestId: "overrun-provider",
          result: {},
        }),
      ).rejects.toBeInstanceOf(BilledToolCostOverrunError);
      expect(
        (
          await calls.getByInvocation(
            applicationId,
            session.sessionId,
            "overrun",
          )
        )?.state,
      ).toBe("failed");
      expect(
        await sql`SELECT r.status, r.actual_cost_micros::text, a.capability, a.billed_tool_call_id::text
        FROM budget_reservations r JOIN budget_call_attributions a
          ON a.application_id = r.application_id AND a.reservation_id = r.id
        WHERE r.application_id = ${applicationId} AND r.id = ${authorized.call.budgetReservationId!}`,
      ).toEqual([
        {
          status: "settled",
          actual_cost_micros: "700",
          capability,
          billed_tool_call_id: authorized.call.id,
        },
      ]);
    });

    it("retains ambiguous exposure and refuses automatic replay", async () => {
      const authorized = await service.authorize(session, request("ambiguous"));
      await service.dispatch(session, "ambiguous");
      await service.markAmbiguous(session, "ambiguous", "transport_timeout");
      await expect(
        service.authorize(session, request("ambiguous")),
      ).rejects.toBeInstanceOf(BilledToolAmbiguousError);
      expect(
        await sql`SELECT status, estimated_cost_micros::text, actual_cost_micros
        FROM budget_reservations WHERE application_id = ${applicationId}
        AND id = ${authorized.call.budgetReservationId!}`,
      ).toEqual([
        {
          status: "reserved",
          estimated_cost_micros: "600",
          actual_cost_micros: null,
        },
      ]);
      expect(
        await budgets.getBilledToolAttribution(
          applicationId,
          authorized.call.budgetReservationId!,
        ),
      ).toMatchObject({ billedToolCallId: authorized.call.id, capability });
    });

    it("rolls back reservations with foreign, missing or mismatched call identity", async () => {
      const call = await calls.prepare({
        applicationId,
        runId,
        sessionId: session.sessionId,
        callId: "validation",
        toolId,
        connectionId,
        requestSha256: "a".repeat(64),
        estimatedCostMicros: "600",
      });
      const base = {
        applicationId,
        agentRunId: runId,
        agentId: "researcher",
        toolId,
        estimatedCostMicros: MoneyMicrosSchema.parse("600"),
        occurredAt: new Date().toISOString(),
        billedToolAttribution: {
          billedToolCallId: call.id,
          capability,
          actionType: "billed_tool_call",
        },
      };
      const before =
        await sql`SELECT count(*)::int AS count FROM budget_reservations`;
      for (const change of [
        { applicationId: otherApplicationId },
        { agentRunId: randomUUID() },
        { toolId: "different.tool" },
        { estimatedCostMicros: "601" },
        {
          billedToolAttribution: {
            ...base.billedToolAttribution,
            billedToolCallId: randomUUID(),
          },
        },
      ]) {
        const refusal = budgets.reserve(
          { ...base, ...change } as BudgetReservationRequest,
          IdempotencyKeySchema.parse(`invalid:${randomUUID()}`),
        );
        if ("applicationId" in change || "agentRunId" in change)
          await expect(refusal).rejects.toThrow(
            "WorkspaceSpendingReservationScopeMismatch",
          );
        else await expect(refusal).rejects.toMatchObject({ code: "23514" });
      }
      expect(
        await sql`SELECT count(*)::int AS count FROM budget_reservations`,
      ).toEqual(before);
      const key = IdempotencyKeySchema.parse(`valid:${randomUUID()}`);
      const valid = await budgets.reserve(
        base as BudgetReservationRequest,
        key,
      );
      await expect(
        budgets.reserve(
          {
            ...base,
            billedToolAttribution: {
              ...base.billedToolAttribution,
              capability: "different.capability",
            },
          } as BudgetReservationRequest,
          key,
        ),
      ).rejects.toBeInstanceOf(IdempotencyConflictError);
      expect(
        await budgets.getBilledToolAttribution(
          applicationId,
          valid.reservationId,
        ),
      ).toMatchObject({ capability });
    });

    it("rejects SQL reassignment, identity drift and theft of attributed reservations", async () => {
      const first = await service.authorize(session, request("immutable"));
      const second = await service.authorize(session, request("thief"));
      await expect(sql`UPDATE budget_call_attributions SET capability = 'forged.scope'
        WHERE application_id = ${applicationId} AND billed_tool_call_id = ${first.call.id}`).rejects.toMatchObject(
        { code: "23514" },
      );
      await expect(sql`UPDATE budget_reservations SET estimated_cost_micros = 601
        WHERE application_id = ${applicationId} AND id = ${first.call.budgetReservationId!}`).rejects.toMatchObject(
        { code: "23514" },
      );
      await expect(sql`UPDATE billed_tool_calls SET tool_id = 'different.tool'
        WHERE application_id = ${applicationId} AND id = ${first.call.id}`).rejects.toMatchObject(
        { code: "23514" },
      );
      await expect(sql`UPDATE billed_tool_calls SET budget_reservation_id = ${first.call.budgetReservationId!}
        WHERE application_id = ${applicationId} AND id = ${second.call.id}`).rejects.toMatchObject(
        { code: "23514" },
      );
      await expect(sql`DELETE FROM budget_call_attributions
        WHERE application_id = ${applicationId} AND billed_tool_call_id = ${first.call.id}`).rejects.toMatchObject(
        { code: "23514" },
      );
    });

    it("requires a staged outcome for cost changes and preserves cancellation identity", async () => {
      const authorized = await service.authorize(session, request("cancelled"));
      const reservationId = authorized.call.budgetReservationId!;
      await expect(
        budgets.release(applicationId, reservationId),
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        budgets.settle(applicationId, reservationId, "1"),
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        sql`TRUNCATE budget_call_attributions`,
      ).rejects.toMatchObject({ code: "23514" });
      await service.complete(session, "cancelled", {
        kind: "release",
        reasonCode: "cancelled_before_dispatch",
      });
      expect(
        await sql`SELECT status FROM budget_reservations
        WHERE application_id = ${applicationId} AND id = ${reservationId}`,
      ).toEqual([{ status: "released" }]);
      expect(
        await budgets.getBilledToolAttribution(applicationId, reservationId),
      ).toMatchObject({ billedToolCallId: authorized.call.id, capability });
    });

    it("keeps historical unattributed costs unknown and refuses fresh dispatch authority", async () => {
      const call = await calls.prepare({
        applicationId,
        runId,
        sessionId: session.sessionId,
        callId: "legacy",
        toolId,
        connectionId,
        requestSha256: "b".repeat(64),
        estimatedCostMicros: "600",
      });
      const reservation = await budgets.reserve(
        {
          applicationId,
          agentRunId: runId,
          agentId: "researcher",
          toolId,
          estimatedCostMicros: "600",
          occurredAt: new Date().toISOString(),
        } as BudgetReservationRequest,
        IdempotencyKeySchema.parse(`legacy:${randomUUID()}`),
      );
      await calls.attachReservation(
        applicationId,
        call.id,
        reservation.reservationId,
      );
      expect(
        await budgets.getBilledToolAttribution(
          applicationId,
          reservation.reservationId,
        ),
      ).toBeNull();
      await expect(service.dispatch(session, "legacy")).rejects.toBeInstanceOf(
        BilledToolPolicyError,
      );
      expect(
        (
          await calls.getByInvocation(
            applicationId,
            session.sessionId,
            "legacy",
          )
        )?.state,
      ).toBe("authorized");
    });

    it("refuses a pre-migration preparing-call retry without inventing attribution", async () => {
      const oldRequest = request("legacy-preparing");
      const call = await calls.prepare({
        applicationId,
        runId,
        sessionId: session.sessionId,
        callId: oldRequest.callId,
        toolId,
        connectionId,
        estimatedCostMicros: oldRequest.estimatedCostMicros,
        requestSha256: canonicalSha256({
          applicationId,
          runId,
          sessionId: session.sessionId,
          callId: oldRequest.callId,
          toolId,
          connectionId,
          request: oldRequest.request,
          estimatedCostMicros: oldRequest.estimatedCostMicros,
        }),
      });
      const reservation = await budgets.reserve(
        {
          applicationId,
          agentRunId: runId,
          agentId: "researcher",
          toolId,
          estimatedCostMicros: "600",
          occurredAt: new Date().toISOString(),
        } as BudgetReservationRequest,
        IdempotencyKeySchema.parse(
          `billed-tool:${canonicalSha256({
            applicationId,
            sessionId: session.sessionId,
            callId: oldRequest.callId,
          })}`,
        ),
      );
      await expect(
        service.authorize(session, oldRequest),
      ).rejects.toBeInstanceOf(IdempotencyConflictError);
      expect(
        await calls.getByInvocation(
          applicationId,
          session.sessionId,
          oldRequest.callId,
        ),
      ).toMatchObject({
        id: call.id,
        state: "preparing",
        budgetReservationId: null,
      });
      expect(
        await budgets.getBilledToolAttribution(
          applicationId,
          reservation.reservationId,
        ),
      ).toBeNull();
      expect(
        await sql`SELECT status, estimated_cost_micros::text FROM budget_reservations
        WHERE application_id = ${applicationId} AND id = ${reservation.reservationId}`,
      ).toEqual([{ status: "reserved", estimated_cost_micros: "600" }]);
    });

    it("refuses application deletion that would erase immutable financial evidence", async () => {
      expect(
        await sql`SELECT count(*)::int AS count FROM budget_call_attributions
        WHERE application_id = ${applicationId}`,
      ).not.toEqual([{ count: 0 }]);
      const counts = () =>
        Promise.all(
          [
            "billed_tool_evidence_receipts",
            "billed_tool_evidence_links",
            "budget_call_attributions",
            "budget_reservations",
            "billed_tool_calls",
            "workspace_spending_attributions",
          ].map(
            (table) =>
              sql`SELECT count(*)::int AS count FROM ${sql(table)} WHERE application_id = ${applicationId}`,
          ),
        );
      const before = await counts();
      await expect(
        sql`DELETE FROM applications WHERE id = ${applicationId}`,
      ).rejects.toMatchObject({
        code: "23001",
        constraint_name:
          "workspace_spending_attributions_company_application_fk",
      });
      expect(await counts()).toEqual(before);
      expect(
        await sql`SELECT id::text FROM applications WHERE id = ${applicationId}`,
      ).toEqual([{ id: applicationId }]);
      expect(
        await sql`SELECT id::text FROM applications WHERE id = ${otherApplicationId}`,
      ).toEqual([{ id: otherApplicationId }]);
    });
  });
}
