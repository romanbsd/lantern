import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { growthStageFixture } from "../../../test-support/growth-stage-fixture.js";
import {
  canonicalSha256,
  PostgresExternalActionStore,
  PostgresCapabilityAutonomyStore,
  PostgresPlatformEmergencyStopStore,
} from "../src/index.js";
import type { ExternalAction } from "@lantern/company-model";
import { googlePlayListingPublicationCapability as capability } from "@lantern/contracts";

const url = databaseUrlForTests();
if (!url)
  describe.skip("Google Play recovery PostgreSQL", () => {
    it("requires explicit test database", () => expect(url).toBeUndefined());
  });
else
  describe("Google Play recovery PostgreSQL", () => {
    const schema = `lantern_play_recovery_${randomBytes(6).toString("hex")}`;
    const sql = postgres(url, { max: 1, prepare: false }),
      other = postgres(url, { max: 1, prepare: false });
    const store = new PostgresExternalActionStore(sql),
      second = new PostgresExternalActionStore(other);
    beforeAll(async () => {
      await sql.unsafe(`CREATE SCHEMA "${schema}"`);
      for (const connection of [sql, other])
        await connection.unsafe(`SET search_path TO "${schema}", public`);
      await sql`SELECT pg_advisory_lock(724651987)`;
      try {
        const dir = new URL("../migrations/", import.meta.url);
        await sql.unsafe(
          readdirSync(dir)
            .filter((n) => /^\d+.*\.sql$/.test(n))
            .sort()
            .map((n) => readFileSync(new URL(n, dir), "utf8"))
            .join("\n"),
        );
      } finally {
        await sql`SELECT pg_advisory_unlock(724651987)`;
      }
    });
    afterAll(async () => {
      await sql.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
      await Promise.all([sql.end({ timeout: 5 }), other.end({ timeout: 5 })]);
    });
    async function fixture() {
      const { review } = growthStageFixture(),
        app = review.applicationId,
        company = review.companyId;
      if (!review.proposal) throw new Error("Missing valid proposal fixture");
      await sql`INSERT INTO companies(id,slug,name,status) VALUES(${company},${company},'Recovery','active')`;
      await sql`INSERT INTO applications(id,company_id,slug,name,status,default_monthly_budget_micros) VALUES(${app},${company},${app},'Recovery','active',0)`;
      await sql`INSERT INTO application_controls(application_id,external_actions_enabled,publishing_enabled) VALUES(${app},true,true)`;
      const request = {
        connectionId: review.connectionId!,
        packageName: review.proposal.externalAppId,
        proposal: review.proposal,
        previewDiff: JSON.parse(
          JSON.stringify(review.proposal.diff),
        ) as ExternalAction["request"],
      };
      // Claims use PostgreSQL now(), not the host clock. Make setup work due
      // in that clock domain instead of racing a newly generated JS timestamp.
      const [clock] = await sql<{ created_at: Date }[]>`
        SELECT date_trunc('milliseconds', now() - interval '1 second') AS created_at`;
      if (!clock) throw new Error("Missing fixture database clock");
      const action: ExternalAction = {
        id: randomUUID(),
        type: "external_action",
        schemaVersion: "1.0.0",
        companyId: company,
        applicationId: app,
        createdAt: clock.created_at.toISOString(),
        createdBy: { kind: "human", id: "operator" },
        traceId: randomUUID(),
        causationId: review.proposal.id,
        correlationId: review.proposal.id,
        provenance: [],
        runId: null,
        capability,
        riskClass: 2,
        status: "pending_approval",
        request: JSON.parse(
          JSON.stringify(request),
        ) as ExternalAction["request"],
        requestSha256: canonicalSha256(request),
        idempotencyKey: randomUUID(),
        approvalId: randomUUID(),
        providerReference: null,
      };
      await store.propose(action, null);
      await store.resolve(app, action.id, "approved", "operator", null);
      const claim = await store.claimNextApproved([capability]);
      expect(claim?.action.id).toBe(action.id);
      if (!claim) throw new Error("Missing fixture claim");
      await store.reconcile(claim, "fixture_unknown_outcome");
      await new PostgresCapabilityAutonomyStore(sql).setKill({
        applicationId: app,
        capability,
        killed: true,
        reason: "Fixture safety hold",
        actor: { kind: "human", id: "operator" },
        requestId: randomUUID(),
        requestSha256: canonicalSha256({ app, capability }),
        now: new Date().toISOString(),
      });
      const input = {
        applicationId: app,
        actionId: action.id,
        expectedRequestSha256: action.requestSha256,
        expectedAttempt: 1,
        requestId: randomUUID(),
        actor: { kind: "human" as const, id: "operator" },
      };
      return { app, action, input };
    }
    async function state(app: string, id: string) {
      const [row] =
        await sql`SELECT status,execution_attempt_count,last_error_code FROM external_actions WHERE application_id=${app} AND id=${id}`;
      const receipts =
        await sql`SELECT payload FROM company_events WHERE application_id=${app} AND aggregate_id=${id} AND event_type='external_action.recovery_authorized'`;
      return { row, receipts };
    }
    it("authorizes the same approved intent once, preserves uncertainty and does not release the kill", async () => {
      const { app, action, input } = await fixture();
      const result = await store.authorizeGooglePlayRecovery(input);
      expect(result).toMatchObject({
        id: action.id,
        status: "approved",
        requestSha256: action.requestSha256,
      });
      expect(result.request).toEqual(action.request);
      const observed = await state(app, action.id);
      expect(observed.row).toMatchObject({
        status: "approved",
        execution_attempt_count: 1,
        last_error_code: "fixture_unknown_outcome",
      });
      expect(observed.receipts).toHaveLength(1);
      expect(observed.receipts[0]?.payload).toMatchObject({
        previousOutcome: "unknown",
        previousAttempt: 1,
        authorizedAdditionalCommitAttempts: 1,
      });
      expect(await store.claimNextApproved([capability])).toBeNull();
      expect(await store.authorizeGooglePlayRecovery(input)).toMatchObject({
        id: action.id,
        status: "approved",
      });
      await expect(
        store.authorizeGooglePlayRecovery({
          ...input,
          requestId: randomUUID(),
        }),
      ).rejects.toThrow("different recovery");
      expect((await state(app, action.id)).receipts).toHaveLength(1);
      const [count] =
        await sql`SELECT count(*)::int AS n FROM external_actions WHERE application_id=${app}`;
      expect(count?.n).toBe(1);
    });
    it.each([
      "service",
      "digest",
      "capability",
      "target",
      "approval",
      "controls",
      "attempt",
      "executing",
      "hold",
      "stop",
    ])("refuses %s without requeue or a recovery receipt", async (mode) => {
      const { app, action, input } = await fixture();
      if (mode === "capability")
        await sql`UPDATE external_actions SET action_type='social.publish' WHERE id=${action.id}`;
      if (mode === "target")
        await sql`UPDATE external_actions SET request=jsonb_set(request,'{proposal,targetContent,localizations,0,shortDescription}','"Unapproved copy"'::jsonb) WHERE id=${action.id}`;
      if (mode === "approval")
        await sql`UPDATE external_action_approvals SET status='rejected' WHERE application_id=${app}`;
      if (mode === "controls")
        await sql`UPDATE application_controls SET publishing_enabled=false WHERE application_id=${app}`;
      if (mode === "executing")
        await sql`UPDATE external_actions SET status='executing', execution_lease_id=${randomUUID()},execution_lease_expires_at=now()+interval '1 minute' WHERE id=${action.id}`;
      if (mode === "hold")
        await sql`UPDATE capability_autonomy_kill_controls SET killed=false WHERE application_id=${app}`;
      if (mode === "stop")
        await new PostgresPlatformEmergencyStopStore(sql).set(
          {
            stopped: true,
            reason: "Recovery refusal fixture",
            requestId: randomUUID(),
          },
          { kind: "human", id: "operator" },
        );
      try {
        await expect(
          store.authorizeGooglePlayRecovery({
            ...input,
            ...(mode === "service"
              ? { actor: { kind: "service" as const, id: "operator" } }
              : {}),
            ...(mode === "digest"
              ? { expectedRequestSha256: "0".repeat(64) }
              : {}),
            ...(mode === "attempt" ? { expectedAttempt: 2 } : {}),
          }),
        ).rejects.toThrow();
      } finally {
        if (mode === "stop")
          await new PostgresPlatformEmergencyStopStore(sql).set(
            {
              stopped: false,
              reason: "Recovery fixture cleanup",
              requestId: randomUUID(),
            },
            { kind: "human", id: "operator" },
          );
      }
      const observed = await state(app, action.id);
      expect(observed.row?.status).toBe(
        mode === "executing" ? "executing" : "reconciling",
      );
      expect(observed.receipts).toHaveLength(0);
    });
    it("serializes competing human recovery requests and cannot repeat a completed authorization", async () => {
      const { app, action, input } = await fixture();
      const results = await Promise.allSettled([
        store.authorizeGooglePlayRecovery(input),
        second.authorizeGooglePlayRecovery({
          ...input,
          requestId: randomUUID(),
        }),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const observed = await state(app, action.id);
      expect(observed.receipts).toHaveLength(1);
      const winningRequest = (
        observed.receipts[0]?.payload as { requestId: string }
      ).requestId;
      await sql`UPDATE capability_autonomy_kill_controls SET killed=false WHERE application_id=${app}`;
      const claim = await store.claimNextApproved([capability]);
      expect(claim?.action.id).toBe(action.id);
      expect(claim?.attempt).toBe(2);
      if (!claim) throw new Error("Missing recovered dispatch");
      await store.reconcile(claim, "second_unknown_outcome");
      expect(
        await store.authorizeGooglePlayRecovery({
          ...input,
          requestId: winningRequest,
        }),
      ).toMatchObject({ status: "reconciling" });
      expect(await store.claimNextApproved([capability])).toBeNull();
    });
    it("refuses a valid different application's action", async () => {
      const a = await fixture(),
        b = await fixture();
      await expect(
        store.authorizeGooglePlayRecovery({ ...a.input, applicationId: b.app }),
      ).rejects.toThrow("not found");
      expect((await state(a.app, a.action.id)).row?.status).toBe("reconciling");
      expect((await state(b.app, b.action.id)).row?.status).toBe("reconciling");
    });

    it("requires a fresh human authorization for each later observed attempt and preserves all receipts", async () => {
      const { app, action, input } = await fixture();
      await store.authorizeGooglePlayRecovery(input);
      await sql`UPDATE capability_autonomy_kill_controls SET killed=false WHERE application_id=${app}`;
      const claim = await store.claimNextApproved([capability]);
      expect(claim?.attempt).toBe(2);
      if (!claim) throw new Error("Missing first recovery claim");
      await store.reconcile(claim, "provider_review_flag_rejected");
      await new PostgresCapabilityAutonomyStore(sql).setKill({
        applicationId: app,
        capability,
        killed: true,
        reason: "New safety hold after rejected recovery",
        actor: { kind: "human", id: "operator" },
        requestId: randomUUID(),
        requestSha256: canonicalSha256({ app, capability, attempt: 2 }),
        now: new Date().toISOString(),
      });
      await expect(
        store.authorizeGooglePlayRecovery({ ...input, expectedAttempt: 2 }),
      ).rejects.toThrow("different recovery");
      expect((await state(app, action.id)).row?.status).toBe("reconciling");
      const next = { ...input, expectedAttempt: 2, requestId: randomUUID() };
      expect(await store.authorizeGooglePlayRecovery(next)).toMatchObject({
        id: action.id,
        status: "approved",
        requestSha256: action.requestSha256,
      });
      const observed = await state(app, action.id);
      expect(observed.row).toMatchObject({
        execution_attempt_count: 2,
        last_error_code: "provider_review_flag_rejected",
      });
      expect(
        observed.receipts
          .map(
            (r) => (r.payload as { previousAttempt: number }).previousAttempt,
          )
          .sort(),
      ).toEqual([1, 2]);
      expect(await store.claimNextApproved([capability])).toBeNull();
      await expect(
        second.authorizeGooglePlayRecovery({
          ...next,
          requestId: randomUUID(),
        }),
      ).rejects.toThrow("different recovery");
      expect(await store.authorizeGooglePlayRecovery(input)).toMatchObject({
        status: "approved",
      });
      expect(await store.authorizeGooglePlayRecovery(next)).toMatchObject({
        status: "approved",
      });
      expect((await state(app, action.id)).receipts).toHaveLength(2);
      await sql`UPDATE capability_autonomy_kill_controls SET killed=false WHERE application_id=${app}`;
      const nextClaim = await store.claimNextApproved([capability]);
      expect(nextClaim?.attempt).toBe(3);
      if (!nextClaim) throw new Error("Missing second recovery claim");
      await store.reconcile(nextClaim, "third_unknown_outcome");
      expect(await store.authorizeGooglePlayRecovery(next)).toMatchObject({
        status: "reconciling",
      });
      expect(await store.claimNextApproved([capability])).toBeNull();
    });
    it("serializes recovery against a concurrent approval of another publication", async () => {
      const { app, action, input } = await fixture();
      const competing = {
        ...action,
        id: randomUUID(),
        approvalId: randomUUID(),
        idempotencyKey: randomUUID(),
      };
      await store.propose(competing, null);
      const [recovered, approved] = await Promise.allSettled([
        store.authorizeGooglePlayRecovery(input),
        second.resolve(app, competing.id, "approved", "operator", null),
      ]);
      expect(recovered.status).toBe("fulfilled");
      expect(approved.status).toBe("rejected");
      if (approved.status === "rejected")
        expect(approved.reason).toMatchObject({
          name: "ExternalActionConflictError",
        });
      expect((await state(app, action.id)).row?.status).toBe("approved");
      expect((await state(app, competing.id)).row?.status).toBe(
        "pending_approval",
      );
      expect((await state(app, action.id)).receipts).toHaveLength(1);
    });
  });
