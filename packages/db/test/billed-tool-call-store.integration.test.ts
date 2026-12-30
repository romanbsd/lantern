import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { enableBilledToolPolicy } from "../../../test-support/billed-tool-policy.js";
import {
  MoneyMicrosSchema,
  BudgetReservationRequestSchema,
  IdempotencyKeySchema,
} from "@lantern/contracts";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BilledToolCallConflictError,
  BilledToolCallNotFoundError,
  BilledToolCallStateError,
  PostgresBilledToolCallStore,
  PostgresBudgetStore,
  PostgresWorkspaceSpendingStore,
  BilledToolAdmissionDeniedError,
  PostgresCapabilityAutonomyStore,
  PostgresPlatformEmergencyStopStore,
  PostgresBilledToolAdmissionReadStore,
  BilledToolAdmissionNotFoundError,
  PostgresBilledToolRecoveryStore,
  PostgresBilledToolRecoveryQueueStore,
  BilledToolRecoveryQueueNotFoundError,
  PostgresBilledToolRecoveryHistoryStore,
  BilledToolRecoveryHistoryNotFoundError,
  PostgresBilledToolDiagnosticStore,
  BilledToolDiagnosticNotFoundError,
} from "../src/index.js";

const databaseUrl = databaseUrlForTests();
if (!databaseUrl) {
  describe.skip("billed tool call PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () => {
      expect(databaseUrl).toBeUndefined();
    });
  });
}

const schema = `lantern_billed_tool_${randomBytes(6).toString("hex")}`;
const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const applicationId = "51515151-5151-4151-8151-515151515151";
const otherApplicationId = "52525252-5252-4252-8252-525252525252";
const runId = "53535353-5353-4353-8353-535353535353";
const connectionId = "54545454-5454-4454-8454-545454545454";
const reservationId = "55555555-5555-4555-8555-555555555555";

let sql: ReturnType<typeof postgres>;
let store: PostgresBilledToolCallStore;

beforeAll(async () => {
  sql = postgres(databaseUrl!, {
    max: 4,
    prepare: false,
    connection: { search_path: `${schema},public` },
  });
  await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
  await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
  await sql.unsafe("SELECT pg_advisory_lock(724651987)");
  try {
    const directory = new URL("../migrations/", import.meta.url);
    const source = readdirSync(directory)
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort()
      .map((name) => readFileSync(new URL(name, directory), "utf8"))
      .join("\n");
    await sql.unsafe(source);
  } finally {
    await sql.unsafe("SELECT pg_advisory_unlock(724651987)");
  }
  await sql`INSERT INTO applications
    (id, company_id, slug, name, status, default_monthly_budget_micros)
    VALUES
    (${applicationId}, ${companyId}, 'billed-tool-app', 'Billed Tool App', 'active', 1000000),
    (${otherApplicationId}, ${companyId}, 'other-billed-tool-app', 'Other App', 'active', 1000000)`;
  await sql`INSERT INTO agent_runs
    (id, company_id, application_id, role, capability, input,
     idempotency_key, trace_id, requested_by_kind, requested_by_id)
    VALUES
    (${runId}, ${companyId}, ${applicationId}, 'researcher',
     'market.research.public_data', '{}', 'billed-tool-run',
     '56565656-5656-4656-8656-565656565656', 'human', 'operator-1')`;
  await sql`INSERT INTO integration_connections
    (id, company_id, application_id, scope, provider, display_name,
     capabilities, secret_ref, granted_scopes, account_identity,
     manifest_revision, created_by)
    VALUES
    (${connectionId}, ${companyId}, ${applicationId}, 'application', 'unifapi',
     'UnifAPI fixture', '["market.research.public_data"]', 'UNIFAPI_API_KEY',
     '["unifapi.public_data.read"]', 'fixture', 'v1', 'test')`;
  await sql`INSERT INTO budget_reservations
    (application_id, id, idempotency_key, request_sha256, agent_run_id,
     agent_id, tool_id, billing_month, estimated_cost_micros, occurred_at)
    VALUES
    (${applicationId}, ${reservationId}, 'billed-tool:fixture', ${"a".repeat(64)},
     ${runId}, 'researcher', 'unifapi.public_data', '2026-09', 600,
     '2026-09-08T10:00:00.000Z')`;
  store = new PostgresBilledToolCallStore(sql);
  await sql`UPDATE agent_runs SET status = 'running' WHERE id = ${runId}`;
  expect(await enableBilledToolPolicy(sql, applicationId)).toMatchObject({
    status: "active",
    activatedBy: { kind: "human", id: "fixture-operator" },
  });
});

async function reserve(
  call: {
    id: string;
    estimatedCostMicros: string;
    toolId: string;
  },
  attach = true,
) {
  const reservation = await new PostgresBudgetStore(sql).reserve(
    BudgetReservationRequestSchema.parse({
      applicationId,
      agentRunId: runId,
      agentId: "researcher",
      toolId: call.toolId,
      estimatedCostMicros: call.estimatedCostMicros,
      occurredAt: new Date().toISOString(),
      billedToolAttribution: {
        billedToolCallId: call.id,
        capability: "market.research.public_data",
        actionType: "billed_tool_call",
      },
    }),
    IdempotencyKeySchema.parse(`fixture:${call.id}`),
  );
  if (attach)
    await store.attachReservation(
      applicationId,
      call.id,
      reservation.reservationId,
    );
  return reservation.reservationId;
}

afterAll(async () => {
  await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
  await sql.end({ timeout: 5 });
});

describe.runIf(databaseUrl)("billed tool call PostgreSQL integration", () => {
  it("refuses dispatch after workspace pause and after lowering its ceiling, retaining the hold", async () => {
    const spending = new PostgresWorkspaceSpendingStore(sql);
    const { call, reservation } = await recoverableCall();
    try {
      await spending.setControl({
        companyId,
        monthlyLimitMicros: "1000000000",
        active: false,
        reason: "operator_pause",
        actor: { kind: "service", id: "test" },
      });
      await expect(
        store.dispatch(applicationId, call.id),
      ).rejects.toBeInstanceOf(BilledToolAdmissionDeniedError);
      await spending.setControl({
        companyId,
        monthlyLimitMicros: "0",
        active: true,
        reason: "operator_reduced_limit",
        actor: { kind: "service", id: "test" },
      });
      await expect(
        store.dispatch(applicationId, call.id),
      ).rejects.toBeInstanceOf(BilledToolAdmissionDeniedError);
      const decisions =
        await sql`SELECT admitted, guards FROM billed_tool_admissions WHERE billed_tool_call_id = ${call.id}`;
      expect(decisions).toHaveLength(2);
      for (const item of decisions)
        expect(item).toMatchObject({
          admitted: false,
          guards: {
            workspaceSpendingAllowed: false,
            supportedTool: true,
            applicationActive: true,
            runActive: true,
            connectionAuthorized: true,
            reservationHeld: true,
          },
        });
      expect(
        await sql`SELECT state FROM billed_tool_calls WHERE id = ${call.id}`,
      ).toMatchObject([{ state: "authorized" }]);
      expect(
        await sql`SELECT status FROM budget_reservations WHERE id = ${reservation}`,
      ).toMatchObject([{ status: "reserved" }]);
    } finally {
      // Restore the legacy fixture's initial uncapped company, not production policy.
      await sql`DELETE FROM workspace_spending_controls WHERE company_id = ${companyId}`;
      await sql`UPDATE companies SET status = 'active' WHERE id = ${companyId}`;
    }
  });
  async function recoverableCall(createdAt?: string, attach = true) {
    const call = await store.prepare({
      applicationId,
      runId,
      sessionId: randomUUID(),
      callId: randomUUID(),
      toolId: "unifapi.public_data",
      connectionId,
      requestSha256: "e".repeat(64),
      estimatedCostMicros: "600",
    });
    if (createdAt)
      await sql`UPDATE billed_tool_calls SET created_at = ${createdAt}::text::timestamptz WHERE application_id = ${applicationId} AND id = ${call.id}`;
    const reservation = await reserve(call, attach);
    return { call, reservation };
  }

  it("discovers held calls without admission history, including unattached preparing holds, without mutating state", async () => {
    const queue = new PostgresBilledToolRecoveryQueueStore(sql);
    const recovery = new PostgresBilledToolRecoveryStore(sql);
    const authorized = await recoverableCall("2025-01-01T00:00:00.000100Z");
    const preparing = await recoverableCall(
      "2025-01-01T00:00:00.000200Z",
      false,
    );
    const executing = await recoverableCall("2025-01-01T00:00:00.000300Z");
    await store.dispatch(applicationId, executing.call.id);
    const ambiguous = await recoverableCall("2025-01-01T00:00:00.000400Z");
    await store.dispatch(applicationId, ambiguous.call.id);
    await store.markAmbiguous(
      applicationId,
      ambiguous.call.id,
      "unknown_transport",
    );
    const settling = await recoverableCall("2025-01-01T00:00:00.000500Z");
    await store.dispatch(applicationId, settling.call.id);
    await store.stageOutcome(applicationId, settling.call.id, "c".repeat(64), {
      kind: "failure",
      actualCostMicros: MoneyMicrosSchema.parse("0"),
      providerRequestId: null,
      errorCode: "fixture_failure",
      errorMessage: "private_provider_body",
      retryable: false,
    });
    const anotherAuthorized = await recoverableCall(
      "2025-01-01T00:00:00.000600Z",
    );
    const legacy = await store.prepare({
      applicationId,
      runId,
      sessionId: randomUUID(),
      callId: randomUUID(),
      toolId: "unifapi.unreviewed",
      connectionId,
      requestSha256: "f".repeat(64),
      estimatedCostMicros: "600",
    });
    await store.attachReservation(applicationId, legacy.id, reservationId);
    const ids = [
      authorized.call.id,
      preparing.call.id,
      executing.call.id,
      ambiguous.call.id,
      settling.call.id,
      anotherAuthorized.call.id,
    ];
    const before =
      await sql`SELECT id, state, outcome_sha256, budget_reservation_id FROM billed_tool_calls WHERE application_id = ${applicationId} AND id = ANY(${ids}::uuid[]) ORDER BY id`;
    const result = await queue.list(applicationId, { limit: 100 });
    const items = result.items.filter((item) => ids.includes(item.call.id));
    expect(items.map((item) => item.call.id)).toEqual(ids);
    expect(items[0]?.latestAdmission).toBeNull();
    expect(items[0]?.recovery).toEqual(
      await recovery.preview(applicationId, {
        billedToolCallId: authorized.call.id,
      }),
    );
    expect(items[1]).toMatchObject({
      call: { state: "preparing", budgetReservationId: null },
      heldReservation: { id: preparing.reservation, status: "reserved" },
      recovery: { eligible: false, snapshotSha256: null },
    });
    for (const item of items.slice(2, 5))
      expect(item.recovery).toMatchObject({
        eligible: false,
        snapshotSha256: null,
      });
    expect(items[5]?.recovery.eligible).toBe(true);
    expect(
      result.items.find((item) => item.call.id === legacy.id)?.recovery,
    ).toMatchObject({
      eligible: false,
      reasons: expect.arrayContaining([
        "unsupported_tool",
        "canonical_attribution_missing",
      ]),
    });
    expect(items[2]?.latestAdmission).toMatchObject({ admitted: true });
    expect(result.dispatchPermissionGranted).toBe(false);
    expect(JSON.stringify(result)).not.toMatch(
      /session_id|sessionId|secretRef|private_provider_body|fixture_failure|unknown_transport|outcomeSha256/,
    );
    expect(
      await sql`SELECT id, state, outcome_sha256, budget_reservation_id FROM billed_tool_calls WHERE application_id = ${applicationId} AND id = ANY(${ids}::uuid[]) ORDER BY id`,
    ).toEqual(before);
    expect(
      await sql`SELECT id FROM budget_reservations WHERE application_id = ${applicationId} AND id = ANY(${[authorized.reservation, preparing.reservation, executing.reservation, ambiguous.reservation, settling.reservation, anotherAuthorized.reservation]}::uuid[]) AND status = 'reserved'`,
    ).toHaveLength(6);
    const [index] =
      await sql`SELECT indexdef FROM pg_indexes WHERE schemaname = ${schema} AND indexname = 'billed_tool_calls_recovery_queue_idx'`;
    expect(index?.indexdef).toContain("application_id, created_at, id");
  });

  it("paginates exact creation order independently of mutable membership and refuses foreign cursors", async () => {
    const queue = new PostgresBilledToolRecoveryQueueStore(sql);
    const oracle = await sql<
      { id: string }[]
    >`SELECT c.id::text FROM billed_tool_calls c
      LEFT JOIN budget_call_attributions a ON a.application_id = c.application_id AND a.billed_tool_call_id = c.id
      JOIN budget_reservations r ON r.application_id = c.application_id AND r.id = COALESCE(c.budget_reservation_id, a.reservation_id)
      WHERE c.application_id = ${applicationId} AND r.status = 'reserved' AND c.state = 'authorized'
      ORDER BY c.created_at, c.id`;
    const first = await queue.list(applicationId, {
      state: "authorized",
      limit: 1,
    });
    const anchor = first.items[0]!;
    expect(first.nextCursor).toBe(anchor.call.id);
    expect(anchor.call.id).toBe(oracle[0]?.id);
    const current = await new PostgresBilledToolRecoveryStore(sql).preview(
      applicationId,
      { billedToolCallId: anchor.call.id },
    );
    await new PostgresBilledToolRecoveryStore(sql).release(
      applicationId,
      {
        billedToolCallId: anchor.call.id,
        requestId: randomUUID(),
        expectedSnapshotSha256: current.snapshotSha256,
        reason: "Queue recovery drill",
        confirmed: true,
      },
      "operator-1",
    );
    const next = await queue.list(applicationId, {
      state: "authorized",
      limit: 100,
      cursor: anchor.call.id,
    });
    expect(next.items.map((item) => item.call.id)).toEqual(
      oracle.slice(1).map((row) => row.id),
    );
    expect(
      (
        await queue.list(applicationId, { state: "authorized", limit: 100 })
      ).items.map((item) => item.call.id),
    ).not.toContain(anchor.call.id);
    await expect(
      queue.list(otherApplicationId, { cursor: anchor.call.id }),
    ).rejects.toBeInstanceOf(BilledToolRecoveryQueueNotFoundError);
    await expect(
      queue.list(applicationId, { cursor: randomUUID() }),
    ).rejects.toBeInstanceOf(BilledToolRecoveryQueueNotFoundError);
    await expect(queue.list(randomUUID())).rejects.toBeInstanceOf(
      BilledToolRecoveryQueueNotFoundError,
    );
    expect((await queue.list(otherApplicationId)).items).toEqual([]);
  });

  it("reads immutable scoped receipts with exact filters and independent pagination without ledger changes", async () => {
    const history = new PostgresBilledToolRecoveryHistoryStore(sql);
    const recovery = new PostgresBilledToolRecoveryStore(sql);
    const receipts = [];
    for (let index = 0; index < 2; index++) {
      const { call } = await recoverableCall();
      const preview = await recovery.preview(applicationId, {
        billedToolCallId: call.id,
      });
      receipts.push(
        await recovery.release(
          applicationId,
          {
            billedToolCallId: call.id,
            requestId: randomUUID(),
            expectedSnapshotSha256: preview.snapshotSha256,
            reason: `Receipt readback ${String(index)}`,
            confirmed: true,
          },
          "operator-readback",
        ),
      );
    }
    const before =
      await sql`SELECT id, state, outcome_sha256, budget_reservation_id FROM billed_tool_calls WHERE application_id = ${applicationId} ORDER BY id`;
    const budgetBefore =
      await sql`SELECT id, status, actual_cost_micros FROM budget_reservations WHERE application_id = ${applicationId} ORDER BY id`;
    const expected = await sql<
      { request_id: string }[]
    >`SELECT request_id::text FROM billed_tool_recoveries WHERE application_id = ${applicationId} ORDER BY created_at DESC, request_id DESC`;
    const full = await history.list(applicationId, { limit: 100 });
    expect(full.items.map((item) => item.requestId)).toEqual(
      expected.map((row) => row.request_id),
    );
    expect(full.dispatchPermissionGranted).toBe(false);
    expect(full.nextCursor).toBeNull();
    const first = await history.list(applicationId, { limit: 1 });
    expect(first.items[0]!.requestId).toBe(expected[0]!.request_id);
    expect(first.nextCursor).toBe(expected[0]!.request_id);
    const rest = await history.list(applicationId, {
      limit: 100,
      cursor: first.nextCursor,
    });
    expect(rest.items.map((item) => item.requestId)).toEqual(
      expected.slice(1).map((row) => row.request_id),
    );
    const receipt = receipts[0]!;
    expect(
      (await history.list(applicationId, { requestId: receipt.requestId }))
        .items,
    ).toEqual([receipt]);
    expect(
      (
        await history.list(applicationId, {
          billedToolCallId: receipt.billedToolCallId,
        })
      ).items,
    ).toEqual([receipt]);
    expect(
      (
        await history.list(applicationId, {
          requestId: receipt.requestId,
          billedToolCallId: receipts[1]!.billedToolCallId,
        })
      ).items,
    ).toEqual([]);
    expect(
      (await history.list(applicationId, { requestId: randomUUID() })).items,
    ).toEqual([]);
    expect(
      (await history.list(otherApplicationId, { requestId: receipt.requestId }))
        .items,
    ).toEqual([]);
    await expect(
      history.list(otherApplicationId, { cursor: receipt.requestId }),
    ).rejects.toBeInstanceOf(BilledToolRecoveryHistoryNotFoundError);
    await expect(
      history.list(applicationId, { cursor: randomUUID() }),
    ).rejects.toBeInstanceOf(BilledToolRecoveryHistoryNotFoundError);
    await expect(history.list(randomUUID())).rejects.toBeInstanceOf(
      BilledToolRecoveryHistoryNotFoundError,
    );
    expect(
      await sql`SELECT id, state, outcome_sha256, budget_reservation_id FROM billed_tool_calls WHERE application_id = ${applicationId} ORDER BY id`,
    ).toEqual(before);
    expect(
      await sql`SELECT id, status, actual_cost_micros FROM budget_reservations WHERE application_id = ${applicationId} ORDER BY id`,
    ).toEqual(budgetBefore);
    const [index] =
      await sql`SELECT indexdef FROM pg_indexes WHERE schemaname = ${schema} AND indexname = 'billed_tool_recoveries_history_idx'`;
    expect(index?.indexdef).toContain(
      "(application_id, created_at DESC, request_id DESC)",
    );
  });

  it("hydrates safe diagnostic checkpoints for unattached, ambiguous and recovered calls without changing state", async () => {
    const diagnostics = new PostgresBilledToolDiagnosticStore(sql);
    const preparing = await recoverableCall(undefined, false);
    const prepared = await diagnostics.get(applicationId, preparing.call.id);
    expect(prepared.call).toMatchObject({
      state: "preparing",
      budgetReservationId: null,
    });
    expect(prepared.attribution?.reservationId).toBe(preparing.reservation);
    expect(prepared.reservations).toMatchObject([
      {
        reservationId: preparing.reservation,
        status: "reserved",
        actualCostMicros: null,
      },
    ]);
    expect(prepared.admissions).toEqual([]);
    expect(prepared.recoveryReceipt).toBeNull();
    const { call } = await recoverableCall();
    await store.dispatch(applicationId, call.id);
    await store.markAmbiguous(
      applicationId,
      call.id,
      "private_ambiguity_reason",
    );
    const before =
      await sql`SELECT state, outcome_sha256, updated_at FROM billed_tool_calls WHERE application_id = ${applicationId} AND id = ${call.id}`;
    const ambiguous = await diagnostics.get(applicationId, call.id);
    expect(ambiguous.call.state).toBe("ambiguous");
    expect(ambiguous.outcome).toEqual({
      recorded: false,
      sha256: null,
      kind: null,
    });
    expect(ambiguous.admissions).toHaveLength(1);
    expect(ambiguous.admissions[0]!.admitted).toBe(true);
    expect(ambiguous.dispatchPermissionGranted).toBe(false);
    expect(JSON.stringify(ambiguous)).not.toContain("private_ambiguity_reason");
    expect(JSON.stringify(ambiguous)).not.toContain("sessionId");
    expect(
      await sql`SELECT state, outcome_sha256, updated_at FROM billed_tool_calls WHERE application_id = ${applicationId} AND id = ${call.id}`,
    ).toEqual(before);
    const recovered = await recoverableCall();
    const recovery = new PostgresBilledToolRecoveryStore(sql);
    const preview = await recovery.preview(applicationId, {
      billedToolCallId: recovered.call.id,
    });
    const receipt = await recovery.release(
      applicationId,
      {
        billedToolCallId: recovered.call.id,
        requestId: randomUUID(),
        expectedSnapshotSha256: preview.snapshotSha256,
        reason: "Diagnostic receipt",
        confirmed: true,
      },
      "operator-diagnostic",
    );
    const readback = await diagnostics.get(applicationId, recovered.call.id);
    expect(readback.recoveryReceipt).toEqual(receipt);
    expect(readback.outcome).toEqual({
      recorded: true,
      sha256: readback.outcome.sha256,
      kind: "release",
    });
    expect(readback.reservations).toMatchObject([
      { status: "released", actualCostMicros: null },
    ]);
    await expect(
      diagnostics.get(otherApplicationId, call.id),
    ).rejects.toBeInstanceOf(BilledToolDiagnosticNotFoundError);
    await expect(diagnostics.get(randomUUID(), call.id)).rejects.toBeInstanceOf(
      BilledToolDiagnosticNotFoundError,
    );
    await expect(
      diagnostics.get(applicationId, randomUUID()),
    ).rejects.toBeInstanceOf(BilledToolDiagnosticNotFoundError);
  });
  it("reports settled provider outcome summaries without bodies and bounds historical admissions", async () => {
    const diagnostics = new PostgresBilledToolDiagnosticStore(sql);
    const { call, reservation } = await recoverableCall();
    await store.dispatch(applicationId, call.id);
    await store.stageOutcome(applicationId, call.id, "a".repeat(64), {
      kind: "success",
      actualCostMicros: MoneyMicrosSchema.parse("0"),
      providerRequestId: "private_request_identifier",
      result: { private: "private_provider_body" },
    });
    await new PostgresBudgetStore(sql).settle(applicationId, reservation, "0");
    await store.finish(applicationId, call.id);
    const settled = await diagnostics.get(applicationId, call.id);
    expect(settled.call.state).toBe("succeeded");
    expect(settled.outcome).toEqual({
      recorded: true,
      sha256: "a".repeat(64),
      kind: "success",
    });
    expect(settled.reservations[0]!.actualCostMicros).toBe("0");
    expect(JSON.stringify(settled)).not.toMatch(
      /private_request_identifier|private_provider_body|sessionId|errorMessage/,
    );
    const refused = await recoverableCall();
    await sql`UPDATE applications SET status = 'paused' WHERE id = ${applicationId}`;
    try {
      for (let index = 0; index < 26; index++)
        await expect(
          store.dispatch(applicationId, refused.call.id),
        ).rejects.toBeInstanceOf(BilledToolAdmissionDeniedError);
      const result = await diagnostics.get(applicationId, refused.call.id);
      const expected = await sql<
        { id: string }[]
      >`SELECT id::text FROM billed_tool_admissions WHERE application_id = ${applicationId} AND billed_tool_call_id = ${refused.call.id} ORDER BY evaluated_at DESC, id DESC LIMIT 25`;
      expect(result.admissions.map((a) => a.id)).toEqual(
        expected.map((a) => a.id),
      );
      expect(result.hasOlderAdmissions).toBe(true);
      expect(result.admissions.every((a) => !a.admitted)).toBe(true);
    } finally {
      await sql`UPDATE applications SET status = 'active' WHERE id = ${applicationId}`;
    }
  });

  it("atomically releases unused funds with immutable scoped human receipts and exact replay", async () => {
    const { call, reservation } = await recoverableCall();
    const recovery = new PostgresBilledToolRecoveryStore(sql);
    const input = { billedToolCallId: call.id };
    const preview = await recovery.preview(applicationId, input);
    expect(preview).toMatchObject({
      eligible: true,
      reservationId: reservation,
      callState: "authorized",
      dispatchPermissionGranted: false,
    });
    const [[before]] = await Promise.all([
      sql`SELECT state, outcome FROM billed_tool_calls WHERE application_id = ${applicationId} AND id = ${call.id}`,
    ]);
    expect(before).toMatchObject({ state: "authorized", outcome: null });
    const request = {
      ...input,
      requestId: randomUUID(),
      expectedSnapshotSha256: preview.snapshotSha256,
      reason: "Parent session ended before dispatch",
      confirmed: true,
    };
    const [first, replay] = await Promise.all([
      recovery.release(
        applicationId.toUpperCase(),
        {
          ...request,
          billedToolCallId: call.id.toUpperCase(),
          requestId: request.requestId.toUpperCase(),
        },
        "operator-1",
      ),
      recovery.release(applicationId, request, "operator-1"),
    ]);
    expect(replay).toEqual(first);
    expect(first).toMatchObject({
      applicationId,
      billedToolCallId: call.id,
      reservationId: reservation,
      requestId: request.requestId,
      actorId: "operator-1",
      reason: request.reason,
      releasedEstimateMicros: "600",
      callState: "released",
      reservationStatus: "released",
      dispatchPermissionGranted: false,
    });
    const [ledger] =
      await sql`SELECT c.state, c.outcome, r.status, r.actual_cost_micros,
      r.settled_at, (SELECT count(*)::int FROM billed_tool_recoveries x WHERE x.application_id = c.application_id AND x.billed_tool_call_id = c.id) AS receipts
      FROM billed_tool_calls c JOIN budget_reservations r ON r.application_id = c.application_id AND r.id = c.budget_reservation_id
      WHERE c.application_id = ${applicationId} AND c.id = ${call.id}`;
    expect(ledger).toMatchObject({
      state: "released",
      outcome: { kind: "release", reasonCode: "operator_unexecuted_recovery" },
      status: "released",
      actual_cost_micros: null,
      receipts: 1,
    });
    expect(ledger?.settled_at).toBeInstanceOf(Date);
    await expect(
      recovery.release(
        applicationId,
        { ...request, reason: "Different" },
        "operator-1",
      ),
    ).rejects.toBeInstanceOf(BilledToolCallConflictError);
    await expect(
      recovery.release(applicationId, request, "operator-2"),
    ).rejects.toBeInstanceOf(BilledToolCallConflictError);
    await expect(
      recovery.release(otherApplicationId, request, "operator-1"),
    ).rejects.toBeInstanceOf(BilledToolCallNotFoundError);
    await expect(
      sql`UPDATE billed_tool_recoveries SET receipt = '{}' WHERE application_id = ${applicationId} AND request_id = ${request.requestId}`,
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      sql`DELETE FROM billed_tool_recoveries WHERE application_id = ${applicationId} AND request_id = ${request.requestId}`,
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("rejects stale snapshots, executing and ambiguous calls without releasing money", async () => {
    const recovery = new PostgresBilledToolRecoveryStore(sql);
    for (const state of ["authorized", "executing", "ambiguous"] as const) {
      const { call, reservation } = await recoverableCall();
      const preview = await recovery.preview(applicationId, {
        billedToolCallId: call.id,
      });
      const request = {
        billedToolCallId: call.id,
        requestId: randomUUID(),
        expectedSnapshotSha256: preview.snapshotSha256,
        reason: "Stopped",
        confirmed: true,
      };
      if (state === "authorized") {
        await sql`UPDATE billed_tool_calls SET updated_at = updated_at + interval '1 microsecond' WHERE application_id = ${applicationId} AND id = ${call.id}`;
      } else {
        await store.dispatch(applicationId, call.id);
        if (state === "ambiguous")
          await store.markAmbiguous(
            applicationId,
            call.id,
            "transport_unknown",
          );
      }
      await expect(
        recovery.release(applicationId, request, "operator-1"),
      ).rejects.toBeInstanceOf(
        state === "authorized"
          ? BilledToolCallConflictError
          : BilledToolCallStateError,
      );
      const [row] =
        await sql`SELECT status, actual_cost_micros, settled_at FROM budget_reservations WHERE application_id = ${applicationId} AND id = ${reservation}`;
      expect(row).toEqual({
        status: "reserved",
        actual_cost_micros: null,
        settled_at: null,
      });
      if (state !== "authorized")
        expect(
          await recovery.preview(applicationId, { billedToolCallId: call.id }),
        ).toMatchObject({
          eligible: false,
          snapshotSha256: null,
          reasons: expect.arrayContaining(["call_not_authorized"]),
        });
      expect(
        await sql`SELECT request_id FROM billed_tool_recoveries WHERE application_id = ${applicationId} AND billed_tool_call_id = ${call.id}`,
      ).toHaveLength(0);
    }
  });

  it("serializes recovery against dispatch and rolls back outcome/accounting if receipt persistence fails", async () => {
    const recovery = new PostgresBilledToolRecoveryStore(sql);
    const { call, reservation } = await recoverableCall();
    const preview = await recovery.preview(applicationId, {
      billedToolCallId: call.id,
    });
    const request = {
      billedToolCallId: call.id,
      requestId: randomUUID(),
      expectedSnapshotSha256: preview.snapshotSha256,
      reason: "Race drill",
      confirmed: true,
    };
    await Promise.allSettled([
      store.dispatch(applicationId, call.id),
      recovery.release(applicationId, request, "operator-1"),
    ]);
    const [row] =
      await sql`SELECT c.state, r.status FROM billed_tool_calls c JOIN budget_reservations r ON r.application_id = c.application_id AND r.id = c.budget_reservation_id WHERE c.application_id = ${applicationId} AND c.id = ${call.id}`;
    expect([
      { state: "executing", status: "reserved" },
      { state: "released", status: "released" },
    ]).toContainEqual(row);
    expect(
      await sql`SELECT id FROM budget_reservations WHERE application_id = ${applicationId} AND id = ${reservation}`,
    ).toHaveLength(1);

    const next = await recoverableCall();
    const nextPreview = await recovery.preview(applicationId, {
      billedToolCallId: next.call.id,
    });
    await sql.unsafe(`CREATE FUNCTION fail_recovery_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'receipt unavailable'; END $$;
      CREATE TRIGGER zz_fail_recovery_fixture BEFORE INSERT ON billed_tool_recoveries FOR EACH ROW EXECUTE FUNCTION fail_recovery_fixture();`);
    try {
      await expect(
        recovery.release(
          applicationId,
          {
            ...request,
            requestId: randomUUID(),
            billedToolCallId: next.call.id,
            expectedSnapshotSha256: nextPreview.snapshotSha256,
          },
          "operator-1",
        ),
      ).rejects.toThrow("receipt unavailable");
      const [unchanged] =
        await sql`SELECT c.state, c.outcome, r.status, r.settled_at FROM billed_tool_calls c JOIN budget_reservations r ON r.application_id = c.application_id AND r.id = c.budget_reservation_id WHERE c.application_id = ${applicationId} AND c.id = ${next.call.id}`;
      expect(unchanged).toEqual({
        state: "authorized",
        outcome: null,
        status: "reserved",
        settled_at: null,
      });
    } finally {
      await sql.unsafe(
        "DROP TRIGGER zz_fail_recovery_fixture ON billed_tool_recoveries; DROP FUNCTION fail_recovery_fixture()",
      );
    }
  });

  it("refuses legacy/unreserved calls but can recover verified unused funds after the application and run stop", async () => {
    const recovery = new PostgresBilledToolRecoveryStore(sql);
    const legacy = await store.prepare({
      applicationId,
      runId,
      sessionId: randomUUID(),
      callId: randomUUID(),
      toolId: "unifapi.public_data",
      connectionId,
      requestSha256: "f".repeat(64),
      estimatedCostMicros: "600",
    });
    expect(
      await recovery.preview(applicationId, { billedToolCallId: legacy.id }),
    ).toMatchObject({
      eligible: false,
      reasons: expect.arrayContaining([
        "reservation_not_held",
        "canonical_attribution_missing",
      ]),
    });
    await store.attachReservation(applicationId, legacy.id, reservationId);
    expect(
      await recovery.preview(applicationId, { billedToolCallId: legacy.id }),
    ).toMatchObject({
      eligible: false,
      reasons: ["canonical_attribution_missing"],
    });
    const { call } = await recoverableCall();
    const preview = await recovery.preview(applicationId, {
      billedToolCallId: call.id,
    });
    try {
      await sql`UPDATE applications SET status = 'paused' WHERE id = ${applicationId}`;
      await sql`UPDATE agent_runs SET status = 'cancelled', completed_at = clock_timestamp() WHERE application_id = ${applicationId} AND id = ${runId}`;
      expect(
        await recovery.release(
          applicationId,
          {
            billedToolCallId: call.id,
            requestId: randomUUID(),
            expectedSnapshotSha256: preview.snapshotSha256,
            reason: "Stopped parent",
            confirmed: true,
          },
          "operator-1",
        ),
      ).toMatchObject({ callState: "released", reservationStatus: "released" });
      const [stopped] =
        await sql`SELECT a.status AS application, r.status AS run FROM applications a JOIN agent_runs r ON r.application_id = a.id WHERE a.id = ${applicationId} AND r.id = ${runId}`;
      expect(stopped).toEqual({ application: "paused", run: "cancelled" });
    } finally {
      await sql`UPDATE applications SET status = 'active' WHERE id = ${applicationId}`;
      await sql`UPDATE agent_runs SET status = 'running', completed_at = NULL WHERE application_id = ${applicationId} AND id = ${runId}`;
    }
  });

  it("persists the authorization and outcome state machine", async () => {
    const input = {
      applicationId,
      runId,
      sessionId: "eve-session-1",
      callId: "call-1",
      toolId: "unifapi.public_data",
      connectionId,
      requestSha256: "b".repeat(64),
      estimatedCostMicros: "600",
    };

    const [first, replay] = await Promise.all([
      store.prepare(input),
      store.prepare(input),
    ]);
    expect(first.id).toBe(replay.id);
    expect(first.state).toBe("preparing");

    await expect(
      store.prepare({ ...input, requestSha256: "c".repeat(64) }),
    ).rejects.toBeInstanceOf(BilledToolCallConflictError);

    const heldId = await reserve(first);
    const authorized = await store.getByInvocation(
      applicationId,
      input.sessionId,
      input.callId,
    );
    expect(authorized).toMatchObject({
      state: "authorized",
      budgetReservationId: heldId,
    });
    const executing = await store.dispatch(applicationId, first.id);
    expect(executing.state).toBe("executing");
    const outcome = {
      kind: "success" as const,
      actualCostMicros: MoneyMicrosSchema.parse("450"),
      providerRequestId: "provider-request-1",
      result: { items: [{ title: "public review" }] },
    };
    const settling = await store.stageOutcome(
      applicationId,
      first.id,
      "d".repeat(64),
      outcome,
    );
    expect(settling).toMatchObject({ state: "settling", outcome });
    await new PostgresBudgetStore(sql).settle(applicationId, heldId, "450");
    expect(await store.finish(applicationId, first.id)).toMatchObject({
      state: "succeeded",
      outcome,
    });
  });

  it("keeps application scope and rejects invalid transitions", async () => {
    const prepared = await store.prepare({
      applicationId,
      runId,
      sessionId: "eve-session-2",
      callId: "call-2",
      toolId: "unifapi.public_data",
      connectionId,
      requestSha256: "e".repeat(64),
      estimatedCostMicros: "600",
    });
    await expect(
      store.dispatch(applicationId, prepared.id),
    ).rejects.toBeInstanceOf(BilledToolCallStateError);
    await expect(
      store.attachReservation(otherApplicationId, prepared.id, reservationId),
    ).rejects.toMatchObject({ name: "BilledToolCallNotFoundError" });
    await expect(
      store.getByInvocation(otherApplicationId, "eve-session-2", "call-2"),
    ).resolves.toBeNull();
  });

  it("stores ambiguity while retaining the reservation", async () => {
    const prepared = await store.prepare({
      applicationId,
      runId,
      sessionId: "eve-session-3",
      callId: "call-3",
      toolId: "unifapi.public_data",
      connectionId,
      requestSha256: "f".repeat(64),
      estimatedCostMicros: "600",
    });
    const heldId = await reserve(prepared);
    await store.dispatch(applicationId, prepared.id);
    const ambiguous = await store.markAmbiguous(
      applicationId,
      prepared.id,
      "transport_timeout",
    );
    expect(ambiguous).toMatchObject({
      state: "ambiguous",
      budgetReservationId: heldId,
      ambiguityReason: "transport_timeout",
      outcome: null,
    });
  });

  it("persists refusals, retries only after fresh checks, and forbids bypass or replay", async () => {
    const call = await store.prepare({
      applicationId,
      runId,
      sessionId: "admission",
      callId: "refused",
      toolId: "unifapi.public_data",
      connectionId,
      requestSha256: "a".repeat(64),
      estimatedCostMicros: "600",
    });
    const heldId = await reserve(call);
    await expect(
      sql`UPDATE billed_tool_calls SET state = 'executing' WHERE id = ${call.id}`,
    ).rejects.toMatchObject({ code: "23514" });
    await sql`UPDATE integration_connections SET enabled = false WHERE id = ${connectionId}`;
    await expect(store.dispatch(applicationId, call.id)).rejects.toBeInstanceOf(
      BilledToolAdmissionDeniedError,
    );
    expect(
      await store.getByInvocation(applicationId, "admission", "refused"),
    ).toMatchObject({ state: "authorized" });
    const [held] =
      await sql`SELECT status FROM budget_reservations WHERE id = ${heldId}`;
    expect(held!.status).toBe("reserved");
    const [denied] = await sql<
      {
        id: string;
        admitted: boolean;
        guards: { connectionAuthorized: boolean };
      }[]
    >`SELECT * FROM billed_tool_admissions WHERE billed_tool_call_id = ${call.id}`;
    expect(denied!.admitted).toBe(false);
    expect(denied!.guards.connectionAuthorized).toBe(false);
    await expect(
      sql`DELETE FROM billed_tool_admissions WHERE id = ${denied!.id}`,
    ).rejects.toMatchObject({ code: "23514" });
    await sql`UPDATE integration_connections SET enabled = true WHERE id = ${connectionId}`;
    await sql`UPDATE agent_runs SET status = 'cancelled', completed_at = now() WHERE id = ${runId}`;
    await expect(store.dispatch(applicationId, call.id)).rejects.toBeInstanceOf(
      BilledToolAdmissionDeniedError,
    );
    await sql`UPDATE agent_runs SET status = 'running', completed_at = null WHERE id = ${runId}`;
    await sql`UPDATE application_controls SET external_actions_enabled = false WHERE application_id = ${applicationId}`;
    await expect(store.dispatch(applicationId, call.id)).rejects.toBeInstanceOf(
      BilledToolAdmissionDeniedError,
    );
    await sql`UPDATE application_controls SET external_actions_enabled = true WHERE application_id = ${applicationId}`;
    const results = await Promise.allSettled([
      store.dispatch(applicationId, call.id),
      store.dispatch(applicationId, call.id),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    const admissions =
      await sql`SELECT admitted FROM billed_tool_admissions WHERE billed_tool_call_id = ${call.id}`;
    expect(admissions.filter((a) => a.admitted)).toHaveLength(1);
    expect(admissions.filter((a) => !a.admitted)).toHaveLength(3);
    await expect(store.dispatch(applicationId, call.id)).rejects.toBeInstanceOf(
      BilledToolCallStateError,
    );
    await store.markAmbiguous(applicationId, call.id, "fixture_timeout");
    await expect(store.dispatch(applicationId, call.id)).rejects.toBeInstanceOf(
      BilledToolCallStateError,
    );
    await expect(
      sql`UPDATE billed_tool_calls SET state = 'executing' WHERE id = ${call.id}`,
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("refuses missing policy, capability pause and platform stop with durable reasons", async () => {
    const call = await store.prepare({
      applicationId,
      runId,
      sessionId: "admission",
      callId: "stops",
      toolId: "unifapi.public_data",
      connectionId,
      requestSha256: "b".repeat(64),
      estimatedCostMicros: "600",
    });
    const heldId = await reserve(call);
    const autonomy = new PostgresCapabilityAutonomyStore(sql);
    const actor = { kind: "human" as const, id: "operator-test" };
    const [policy] = await sql<
      { id: string }[]
    >`SELECT id FROM capability_autonomy_policy_revisions
      WHERE application_id = ${applicationId} AND status = 'active'`;
    await autonomy.retire({
      applicationId,
      revisionId: policy!.id,
      actor,
      reason: "test retirement",
      requestId: randomUUID(),
      requestSha256: "a".repeat(64),
      now: new Date().toISOString(),
    });
    await expect(store.dispatch(applicationId, call.id)).rejects.toMatchObject({
      admission: { evaluation: { reasons: ["policy_missing"] } },
    });
    await enableBilledToolPolicy(sql, applicationId);
    const paused = await autonomy.setKill({
      applicationId,
      capability: "market.research.public_data",
      killed: true,
      actor,
      reason: "test pause",
      requestId: randomUUID(),
      requestSha256: "b".repeat(64),
      now: new Date().toISOString(),
    });
    await expect(store.dispatch(applicationId, call.id)).rejects.toMatchObject({
      admission: { evaluation: { reasons: ["capability_killed"] } },
    });
    await autonomy.setKill({
      applicationId,
      capability: "market.research.public_data",
      killed: false,
      expectedKillRequestId: paused.result.control.requestId,
      actor,
      reason: "test resume",
      requestId: randomUUID(),
      requestSha256: "c".repeat(64),
      now: new Date().toISOString(),
    });
    const stop = new PostgresPlatformEmergencyStopStore(sql);
    await stop.set(
      { stopped: true, requestId: randomUUID(), reason: "test stop" },
      actor,
    );
    await expect(store.dispatch(applicationId, call.id)).rejects.toMatchObject({
      admission: { evaluation: { reasons: ["platform_emergency_stop"] } },
    });
    await stop.set(
      { stopped: false, requestId: randomUUID(), reason: "test resume" },
      actor,
    );
    expect(
      await sql`SELECT id FROM billed_tool_admissions WHERE billed_tool_call_id = ${call.id} AND NOT admitted`,
    ).toHaveLength(3);
    await store.stageOutcome(applicationId, call.id, "c".repeat(64), {
      kind: "release",
      reasonCode: "operator_cancelled",
    });
    await new PostgresBudgetStore(sql).release(applicationId, heldId);
    expect(await store.finish(applicationId, call.id)).toMatchObject({
      state: "released",
    });
  });

  it("does not grant an unknown tool the reviewed public-read profile", async () => {
    const call = await store.prepare({
      applicationId,
      runId,
      sessionId: "admission",
      callId: "unknown",
      toolId: "unreviewed.tool",
      connectionId,
      requestSha256: "c".repeat(64),
      estimatedCostMicros: "600",
    });
    const heldId = await reserve(call);
    await expect(store.dispatch(applicationId, call.id)).rejects.toMatchObject({
      admission: {
        admitted: false,
        guards: { supportedTool: false },
        evaluation: {
          disposition: "deny",
          reasons: ["billed_tool_guard_failed"],
        },
      },
    });
    await store.stageOutcome(applicationId, call.id, "d".repeat(64), {
      kind: "release",
      reasonCode: "fixture_cancelled",
    });
    await new PostgresBudgetStore(sql).release(applicationId, heldId);
    await store.finish(applicationId, call.id);
  });

  it("does not deadlock a policy-command FK check while dispatch waits for the tuple", async () => {
    const call = await store.prepare({
      applicationId,
      runId,
      sessionId: "admission",
      callId: "policy-race",
      toolId: "unifapi.public_data",
      connectionId,
      requestSha256: "e".repeat(64),
      estimatedCostMicros: "600",
    });
    await reserve(call);
    let signalLocked!: (pid: number) => void;
    let allowCommand!: () => void;
    const locked = new Promise<number>((resolve) => {
      signalLocked = resolve;
    });
    const writeCommand = new Promise<void>((resolve) => {
      allowCommand = resolve;
    });
    // Hold the actual policy tuple, then finish its application FK write only
    // after the production dispatcher has locked the application and is waiting.
    const policyCommand = sql.begin(async (tx) => {
      const [backend] = await tx<
        { pid: number }[]
      >`SELECT pg_backend_pid() AS pid`;
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`${applicationId}:capability-autonomy:market.research.public_data:billed_tool_call`}, 0))`;
      signalLocked(backend!.pid);
      await writeCommand;
      await tx`INSERT INTO capability_autonomy_commands
        (application_id, request_id, request_sha256, command, actor_kind, actor_id, result, created_at)
        VALUES (${applicationId}, ${randomUUID()}, ${"e".repeat(64)}, 'create_draft', 'human', 'lock-fixture', '{}', now())`;
    });
    const policyPid = await locked;
    const dispatch = store.dispatch(applicationId, call.id);
    const finished = Promise.allSettled([dispatch, policyCommand]);
    try {
      let waiting = false;
      const deadline = Date.now() + 3000;
      while (!waiting && Date.now() < deadline) {
        const blocked = await sql`SELECT 1 FROM pg_stat_activity
          WHERE wait_event = 'advisory' AND ${policyPid} = ANY(pg_blocking_pids(pid))`;
        waiting = blocked.length > 0;
        if (!waiting) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(waiting).toBe(true);
    } finally {
      allowCommand();
    }
    const results = await finished;
    expect(results.map((result) => result.status)).toEqual([
      "fulfilled",
      "fulfilled",
    ]);
    expect(
      await store.getByInvocation(applicationId, "admission", "policy-race"),
    ).toMatchObject({ state: "executing" });
    await store.markAmbiguous(
      applicationId,
      call.id,
      "fixture_transport_uncertain",
    );
  }, 15000);

  it("reads a scoped immutable history with exact cursor boundaries and separate live accounting", async () => {
    const reader = new PostgresBilledToolAdmissionReadStore(sql);
    const oracle = await sql<
      { id: string; admitted: boolean; billed_tool_call_id: string }[]
    >`
      SELECT id, admitted, billed_tool_call_id FROM billed_tool_admissions
      WHERE application_id = ${applicationId} ORDER BY evaluated_at DESC, id DESC`;
    expect(oracle.length).toBeGreaterThan(5);
    const before =
      await sql`SELECT state, count(*)::int FROM billed_tool_calls WHERE application_id = ${applicationId} GROUP BY state ORDER BY state`;
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await reader.list(applicationId, {
        limit: 2,
        ...(cursor ? { cursor } : {}),
      });
      expect(page.items.length).toBeLessThanOrEqual(2);
      expect(page.dispatchPermissionGranted).toBe(false);
      expect(page.applicationId).toBe(applicationId);
      const payload = JSON.stringify(page);
      for (const excluded of [
        "provider-request-1",
        "public review",
        "eve-session-1",
        '"outcome"',
        '"secretRef"',
        '"sessionId"',
      ])
        expect(payload).not.toContain(excluded);
      ids.push(...page.items.map(({ admission }) => admission.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(ids).toEqual(oracle.map(({ id }) => id));
    expect(new Set(ids).size).toBe(ids.length);
    const refused = await reader.list(applicationId, {
      decision: "refused",
      limit: 100,
    });
    expect(refused.items.map(({ admission }) => admission.id)).toEqual(
      oracle.filter((r) => !r.admitted).map(({ id }) => id),
    );
    const succeeded = (
      await reader.list(applicationId, { limit: 100 })
    ).items.find(({ currentCall }) => currentCall.state === "succeeded");
    expect(succeeded?.currentReservation).toMatchObject({
      status: "settled",
      actualCostMicros: "450",
    });
    expect(succeeded?.currentCall).toMatchObject({
      runId,
      connectionId,
      toolId: "unifapi.public_data",
    });
    const callId = oracle[0]!.billed_tool_call_id;
    const byCall = await reader.list(applicationId, {
      billedToolCallId: callId,
    });
    expect(
      byCall.items.every(
        ({ admission }) => admission.billedToolCallId === callId,
      ),
    ).toBe(true);
    expect((await reader.list(otherApplicationId)).items).toEqual([]);
    await expect(
      reader.list(otherApplicationId, { cursor: oracle[0]!.id }),
    ).rejects.toBeInstanceOf(BilledToolAdmissionNotFoundError);
    await expect(
      reader.list(applicationId, {
        decision: "allowed",
        cursor: refused.items[0]!.admission.id,
      }),
    ).rejects.toBeInstanceOf(BilledToolAdmissionNotFoundError);
    await expect(reader.list(randomUUID())).rejects.toBeInstanceOf(
      BilledToolAdmissionNotFoundError,
    );
    await expect(reader.list(applicationId, { limit: 101 })).rejects.toThrow();
    expect(
      await sql`SELECT state, count(*)::int FROM billed_tool_calls WHERE application_id = ${applicationId} GROUP BY state ORDER BY state`,
    ).toEqual(before);
    expect(
      await sql`SELECT count(*)::int AS count FROM billed_tool_admissions WHERE application_id = ${applicationId}`,
    ).toEqual([{ count: oracle.length }]);
  });

  it("paginates sub-millisecond database timestamps without dropping decisions", async () => {
    const call = await store.prepare({
      applicationId,
      runId,
      sessionId: "history-precision",
      callId: "precision",
      toolId: "unifapi.public_data",
      connectionId,
      requestSha256: "f".repeat(64),
      estimatedCostMicros: "600",
    });
    const heldId = await reserve(call);
    await sql`UPDATE integration_connections SET enabled = false WHERE id = ${connectionId}`;
    await expect(store.dispatch(applicationId, call.id)).rejects.toBeInstanceOf(
      BilledToolAdmissionDeniedError,
    );
    const [seed] = await sql<
      { id: string; proposal: Record<string, unknown> }[]
    >`
      SELECT id, proposal FROM billed_tool_admissions WHERE billed_tool_call_id = ${call.id}`;
    const base = new Date().toISOString().replace(/\.\d{3}Z$/, ".000Z");
    const later = randomUUID();
    const earlier = randomUUID();
    // Future imported timestamps can retain PostgreSQL microseconds even though
    // the public Date/ISO projection is millisecond precision. All are refusals.
    for (const [id, suffix] of [
      [later, ".000900Z"],
      [earlier, ".000100Z"],
    ]) {
      await sql`INSERT INTO billed_tool_admissions
        (application_id, id, billed_tool_call_id, reservation_id, request_sha256, capability,
         policy_revision_id, proposal, evaluation, guards, admitted, evaluated_at)
        SELECT application_id, ${id!}, billed_tool_call_id, reservation_id, request_sha256, capability,
          policy_revision_id, ${sql.json({ ...seed!.proposal, requestedAt: base })}, evaluation, guards, false,
          ${base.replace(".000Z", suffix!)}::text::timestamptz FROM billed_tool_admissions WHERE id = ${seed!.id}`;
    }
    expect(
      await sql`SELECT to_char(evaluated_at, 'US') AS micros FROM billed_tool_admissions
      WHERE id IN (${later}, ${earlier}) ORDER BY evaluated_at DESC`,
    ).toEqual([{ micros: "000900" }, { micros: "000100" }]);
    const reader = new PostgresBilledToolAdmissionReadStore(sql);
    const actual: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await reader.list(applicationId, {
        limit: 1,
        billedToolCallId: call.id,
        ...(cursor ? { cursor } : {}),
      });
      actual.push(...page.items.map(({ admission }) => admission.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(actual.filter((id) => id !== seed!.id)).toEqual([later, earlier]);
    expect(actual).toHaveLength(3);
    await sql`UPDATE integration_connections SET enabled = true WHERE id = ${connectionId}`;
    await store.stageOutcome(applicationId, call.id, "f".repeat(64), {
      kind: "release",
      reasonCode: "fixture_cancelled",
    });
    await new PostgresBudgetStore(sql).release(applicationId, heldId);
    await store.finish(applicationId, call.id);
  });
});
