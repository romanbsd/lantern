import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BilledToolCallConflictError,
  BilledToolCallStateError,
  PostgresBilledToolCallStore,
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
  sql = postgres(databaseUrl!, { max: 1, prepare: false });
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
});

afterAll(async () => {
  await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
  await sql.end({ timeout: 5 });
});

describe.runIf(databaseUrl)("billed tool call PostgreSQL integration", () => {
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

    const authorized = await store.attachReservation(
      applicationId,
      first.id,
      reservationId,
    );
    expect(authorized).toMatchObject({
      state: "authorized",
      budgetReservationId: reservationId,
    });
    const executing = await store.dispatch(applicationId, first.id);
    expect(executing.state).toBe("executing");
    const outcome = {
      kind: "success" as const,
      actualCostMicros: "450",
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
    await store.attachReservation(applicationId, prepared.id, reservationId);
    await store.dispatch(applicationId, prepared.id);
    const ambiguous = await store.markAmbiguous(
      applicationId,
      prepared.id,
      "transport_timeout",
    );
    expect(ambiguous).toMatchObject({
      state: "ambiguous",
      budgetReservationId: reservationId,
      ambiguityReason: "transport_timeout",
      outcome: null,
    });
  });
});
