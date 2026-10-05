import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import type { ExternalAction } from "@lantern/company-model";
import { canonicalSha256 } from "@lantern/core";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import {
  PlatformEmergencyStopAuthorityError,
  PlatformEmergencyStopConflictError,
  PlatformEmergencyStopUnavailableError,
  PostgresExternalActionStore,
  PostgresPlatformEmergencyStopStore,
} from "../src/index.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("platform emergency stop PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_platform_stop_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = randomUUID();
  const applicationId = randomUUID();
  const otherApplicationId = randomUUID();
  const now = "2026-06-01T12:00:00.000Z";
  const human = { kind: "human", id: "operator-1" } as const;
  const service = { kind: "service", id: "safety-projector" } as const;
  let setup: ReturnType<typeof postgres>;
  let sql: ReturnType<typeof postgres>;
  let stop: PostgresPlatformEmergencyStopStore;
  let actions: PostgresExternalActionStore;

  beforeAll(async () => {
    setup = postgres(databaseUrl, { max: 1, prepare: false });
    await setup.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await setup.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await setup.unsafe("SELECT pg_advisory_lock(724651989)");
    try {
      const migrations = readdirSync(new URL("../migrations/", import.meta.url))
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) =>
          readFileSync(
            new URL(`../migrations/${name}`, import.meta.url),
            "utf8",
          ),
        )
        .join("\n");
      await setup.unsafe(migrations);
    } finally {
      await setup.unsafe("SELECT pg_advisory_unlock(724651989)");
    }
    await setup`
      INSERT INTO companies (id, slug, name, status)
      VALUES (${companyId}, 'platform-stop-company', 'Stop Company', 'active')
    `;
    await setup`
      INSERT INTO applications (
        id, company_id, slug, name, status, default_monthly_budget_micros
      ) VALUES
        (${applicationId}, ${companyId}, 'platform-stop-app', 'Stop App', 'active', 1000000),
        (${otherApplicationId}, ${companyId}, 'platform-stop-other', 'Other App', 'active', 1000000)
    `;
    await setup`
      INSERT INTO application_controls (application_id, external_actions_enabled)
      VALUES (${applicationId}, true), (${otherApplicationId}, true)
    `;
    sql = postgres(databaseUrl, {
      max: 6,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
    stop = new PostgresPlatformEmergencyStopStore(sql);
    actions = new PostgresExternalActionStore(sql);
  });

  afterAll(async () => {
    await sql.end();
    await setup.unsafe(`DROP SCHEMA IF EXISTS ${quote(schema)} CASCADE`);
    await setup.end();
  });

  const propose = (application: string, capability: string) => {
    const request = { operation: capability };
    const action: ExternalAction = {
      id: randomUUID(),
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId,
      applicationId: application,
      createdAt: now,
      createdBy: human,
      traceId: randomUUID(),
      causationId: null,
      correlationId: null,
      provenance: [],
      runId: null,
      capability,
      riskClass: 0,
      status: "approved",
      request,
      requestSha256: canonicalSha256(request),
      idempotencyKey: randomUUID(),
      approvalId: null,
      providerReference: null,
    };
    return actions.propose(action);
  };

  describe("platform emergency stop PostgreSQL integration", () => {
    it("holds new claims globally, preserves shutdown work, and requires a human release", async () => {
      expect(await stop.current()).toMatchObject({
        stopped: false,
        version: 0,
        actor: { kind: "service", id: "migration" },
      });
      const capability = "platform.stop_test";
      const pauseCapability = "platform.pause_test";
      const first = await propose(applicationId, capability);
      const second = await propose(otherApplicationId, capability);
      const pause = await propose(applicationId, pauseCapability);
      const stopInput = {
        requestId: randomUUID(),
        stopped: true,
        reason: "Provider incident requires a platform-wide stop",
      };
      const stopped = await stop.set(stopInput, service, new Date(now));
      expect(stopped).toMatchObject({
        replayed: false,
        state: { stopped: true, version: 1, actor: service },
      });
      expect(await stop.set(stopInput, service, new Date(now))).toEqual({
        ...stopped,
        replayed: true,
      });
      await expect(
        stop.set({ ...stopInput, reason: "Different intent" }, service),
      ).rejects.toBeInstanceOf(PlatformEmergencyStopConflictError);
      expect(await actions.claimNextApproved([capability])).toBeNull();
      expect(await actions.claimNextApproved([pauseCapability])).toBeNull();
      expect(
        (
          await actions.claimNextApproved([pauseCapability], 60_000, [
            pauseCapability,
          ])
        )?.action.id,
      ).toBe(pause.id);
      expect(
        (await actions.list(applicationId)).find(
          (item) => item.id === first.id,
        ),
      ).toMatchObject({ status: "approved" });
      expect(
        (await actions.list(otherApplicationId)).find(
          (item) => item.id === second.id,
        ),
      ).toMatchObject({ status: "approved" });

      await expect(
        stop.set(
          { requestId: randomUUID(), stopped: false, reason: "Resume" },
          service,
        ),
      ).rejects.toBeInstanceOf(PlatformEmergencyStopAuthorityError);
      await expect(sql`
        UPDATE platform_emergency_stop
           SET stopped = false, version = version + 1,
               actor_kind = 'service', actor_id = 'bypass'
         WHERE singleton
      `).rejects.toThrow(/only a human/);
      const resumed = await stop.set(
        {
          requestId: randomUUID(),
          stopped: false,
          reason: "Operator verified recovery",
        },
        human,
      );
      expect(resumed.state).toMatchObject({ stopped: false, version: 2 });
      const claimed = await actions.claimNextApproved([capability]);
      expect([first.id, second.id]).toContain(claimed?.action.id);
      expect(await stop.isStopped()).toBe(false);
      await expect(sql`
        DELETE FROM platform_emergency_stop_commands
         WHERE request_id = ${stopInput.requestId}
      `).rejects.toThrow(/append-only/);
      await expect(sql`TRUNCATE platform_emergency_stop`).rejects.toThrow(
        /cannot be deleted/,
      );
      await expect(
        sql`TRUNCATE platform_emergency_stop_commands CASCADE`,
      ).rejects.toThrow(/append-only/);
      expect((await stop.current()).version).toBe(2);
      const [ledger] = await sql<
        { count: string }[]
      >`SELECT count(*) FROM platform_emergency_stop_commands`;
      expect(Number(ledger?.count)).toBe(2);
    });

    it("serializes duplicate requests and does not undo newer intent on replay", async () => {
      const input = {
        requestId: randomUUID(),
        stopped: true,
        reason: "Concurrent stop",
      };
      const before = await stop.current();
      const results = await Promise.all([
        stop.set(input, human),
        stop.set(input, human),
      ]);
      expect(results.map((result) => result.replayed).sort()).toEqual([
        false,
        true,
      ]);
      expect(results[0].state).toEqual(results[1].state);
      expect((await stop.current()).version).toBe(before.version + 1);
      const resumed = await stop.set(
        { requestId: randomUUID(), stopped: false, reason: "Recovered" },
        human,
      );
      expect((await stop.set(input, human)).state.stopped).toBe(true);
      expect(await stop.current()).toEqual(resumed.state);
    });

    it("fails closed if the singleton is missing", async () => {
      // Deliberately simulate owner-level corruption: ordinary DELETE and
      // TRUNCATE are refused by the production guards.
      await sql.begin(async (transaction) => {
        await transaction`ALTER TABLE platform_emergency_stop DISABLE TRIGGER platform_emergency_stop_no_delete`;
        await transaction`DELETE FROM platform_emergency_stop`;
        await transaction`ALTER TABLE platform_emergency_stop ENABLE TRIGGER platform_emergency_stop_no_delete`;
      });
      await expect(stop.current()).rejects.toBeInstanceOf(
        PlatformEmergencyStopUnavailableError,
      );
      await expect(stop.isStopped()).rejects.toBeInstanceOf(
        PlatformEmergencyStopUnavailableError,
      );
      await expect(
        stop.set(
          { requestId: randomUUID(), stopped: true, reason: "Restore" },
          human,
        ),
      ).rejects.toBeInstanceOf(PlatformEmergencyStopUnavailableError);
      expect(
        await actions.claimNextApproved(["platform.stop_test"]),
      ).toBeNull();
    });
  });
}
