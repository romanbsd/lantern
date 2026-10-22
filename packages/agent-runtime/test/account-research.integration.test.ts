import { randomBytes, randomUUID, createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import type { Server } from "node:http";
import postgres from "postgres";
import { PgBoss } from "pg-boss";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AccountUsageResponseSchema } from "@lantern/contracts";
import {
  AgentRunCoordinator,
  AgentWorkerRuntime,
  EveAgentRegistry,
  EveHost,
  PgBossAgentTransport,
  createMarketingEveRegistrations,
  createPostgresEveBudgetPort,
  registerMarketingCapabilities,
  type EveClientPort,
  type EveStreamEvent,
} from "@lantern/agent-runtime";
import {
  createDatabaseClient,
  PostgresAuditStore,
  PostgresEveRunBindingStore,
  PostgresRunStore,
  PostgresWorkspaceSpendingStore,
} from "@lantern/db";
import { createAuditRecorder, createLogger } from "@lantern/observability";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { createAuth } from "../../server/src/auth.js";
import { captureAuthEmail } from "../../../test-support/auth-email.js";
import { createApp } from "../../server/src/app.js";

const databaseUrl = databaseUrlForTests();
const describePostgres = databaseUrl ? describe : describe.skip;

describePostgres(
  "account research Better Auth to Eve PostgreSQL boundary",
  () => {
    const suffix = randomBytes(5).toString("hex");
    const schema = `lantern_account_research_${suffix}`;
    const queueSchema = `lantern_research_boss_${suffix}`;
    const origin = "https://research.test";
    const emails = captureAuthEmail();
    const logger = createLogger({
      service: "account-research-test",
      level: "silent",
    });
    let setup: ReturnType<typeof postgres>;
    let database: ReturnType<typeof createDatabaseClient>;
    let app: ReturnType<typeof createApp>;
    let server: Server;
    let baseUrl: string;
    let transport: PgBossAgentTransport;
    let runtime: AgentWorkerRuntime;
    const cleanup: {
      setup?: ReturnType<typeof postgres>;
      database?: ReturnType<typeof createDatabaseClient>;
      server?: Server;
      runtime?: AgentWorkerRuntime;
    } = {};
    let authCount = 0;

    class ScriptedEveClient implements EveClientPort {
      starts = 0;
      readonly prompts: string[] = [];
      readonly events: EveStreamEvent[] = [
        { type: "turn.started", data: { turnId: "research-turn-1" } },
        {
          type: "step.started",
          data: { stepIndex: 0, modelId: "fixture-research" },
        },
        {
          type: "step.completed",
          data: {
            stepIndex: 0,
            usage: {
              inputTokens: 1000,
              outputTokens: 500,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
            },
          },
        },
        {
          type: "result.completed",
          data: {
            result: {
              summary: "A bounded, scripted research result.",
              artifacts: [],
              proposedActions: [],
              delegationCandidates: [],
              memoryCitations: [],
              memoryCandidates: [],
              lifecycleCandidates: {
                observations: [],
                opportunities: [],
                hypotheses: [],
              },
              contentReviewCritique: null,
            },
          },
        },
        {
          type: "session.waiting",
          data: {
            turnId: "research-turn-1",
            usage: {
              inputTokens: 1000,
              outputTokens: 500,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
            },
          },
        },
      ];

      async start(input: Parameters<EveClientPort["start"]>[0]) {
        this.starts++;
        this.prompts.push(input.message);
        return {
          sessionId: "scripted-research-session",
          events: (async function* (events: readonly EveStreamEvent[]) {
            for (const event of events) yield event;
          })(this.events),
        };
      }
      async resume(): Promise<never> {
        throw new Error(
          "Unexpected Eve resume in customer research integration",
        );
      }
      async continue(): Promise<never> {
        throw new Error(
          "Unexpected Eve continuation in customer research integration",
        );
      }
      async cancel(): Promise<void> {}
    }

    const client = new ScriptedEveClient();

    beforeAll(async () => {
      if (!databaseUrl)
        throw new Error("Guarded disposable integration database required");
      setup = postgres(databaseUrl, { max: 1, prepare: false });
      cleanup.setup = setup;
      await setup.unsafe(`CREATE SCHEMA "${schema}"`);
      await setup.unsafe(`CREATE SCHEMA "${queueSchema}"`);
      await setup.unsafe(`SET search_path TO "${schema}", public`);
      await setup.unsafe("SELECT pg_advisory_lock(724651987)");
      try {
        const directory = new URL("../../db/migrations/", import.meta.url);
        const migrations = readdirSync(directory)
          .filter((name) => /^\d+.*\.sql$/.test(name))
          .sort()
          .map((name) => readFileSync(new URL(name, directory), "utf8"))
          .join("\n");
        await setup.unsafe(migrations);
      } finally {
        await setup.unsafe("SELECT pg_advisory_unlock(724651987)");
      }
      const scopedUrl = new URL(databaseUrl);
      scopedUrl.searchParams.set("options", `-c search_path=${schema},public`);
      database = createDatabaseClient(scopedUrl.toString());
      cleanup.database = database;
      const auth = createAuth(database.db, {
        secret: "integration-test-secret-with-at-least-32-characters",
        baseUrl: origin,
        trustedOrigins: [origin],
        signupEnabled: true,
        email: emails.sender,
        logger,
      });
      transport = new PgBossAgentTransport(
        new PgBoss({
          connectionString: databaseUrl,
          schema: queueSchema,
          supervise: false,
        }),
        logger,
      );
      const coordinator = new AgentRunCoordinator(
        new PostgresRunStore(database.sql),
        transport,
      );
      const runtimeAudit = createAuditRecorder({
        audit: new PostgresAuditStore(database.sql),
        logger,
        service: "account-research-runtime-test",
      });
      runtime = new AgentWorkerRuntime(
        new PostgresRunStore(database.sql),
        transport,
        logger,
        runtimeAudit,
      );
      cleanup.runtime = runtime;
      const config = {
        defaultModel: {
          model: "fixture-research",
          inputMicrosPerMillionTokens: 1_000_000n,
          outputMicrosPerMillionTokens: 2_000_000n,
        },
        largeModel: {
          model: "fixture-research-large",
          inputMicrosPerMillionTokens: 1_000_000n,
          outputMicrosPerMillionTokens: 2_000_000n,
        },
        maxOutputTokens: 256,
      };
      const host = new EveHost(
        client,
        new PostgresEveRunBindingStore(database.sql),
        new EveAgentRegistry(createMarketingEveRegistrations(config)),
        createPostgresEveBudgetPort(database.sql),
      );
      registerMarketingCapabilities(
        runtime,
        database,
        config,
        coordinator,
        host,
      );
      app = createApp({
        database,
        auth,
        trustedOrigins: [origin],
        logger,
        accountRunTransport: transport,
      });
      server = app.listen(0, "127.0.0.1");
      cleanup.server = server;
      await new Promise<void>((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Account research HTTP listener did not bind TCP");
      baseUrl = `http://127.0.0.1:${String(address.port)}`;
      await runtime.start();
    }, 120_000);

    afterAll(async () => {
      if (!cleanup.setup) return;
      try {
        if (cleanup.server?.listening)
          await new Promise<void>((resolve, reject) =>
            cleanup.server!.close((error) =>
              error ? reject(error) : resolve(),
            ),
          );
        await cleanup.runtime?.stop();
      } finally {
        await cleanup.database?.close();
        await cleanup.setup.unsafe(
          `DROP SCHEMA IF EXISTS "${queueSchema}" CASCADE`,
        );
        await cleanup.setup.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
        await cleanup.setup.end({ timeout: 5 });
      }
    });

    async function customer(productSummary: string) {
      const email = `${randomUUID()}@example.test`;
      const signup = await httpRequest("POST", "/api/auth/sign-up/email", {
        origin,
        forwardedFor: `192.0.2.${String(++authCount)}`,
        body: {
          name: "Research owner",
          email,
          password: "correct-horse-battery-staple",
        },
      });
      expect(signup.status).toBe(200);
      const verification = new URL(emails.take("verification", email).url);
      expect(verification.origin).toBe(origin);
      const verified = await fetch(
        `${baseUrl}${verification.pathname}${verification.search}`,
        { redirect: "manual", headers: { origin } },
      );
      expect(verified.status).toBe(302);
      const signedIn = await httpRequest("POST", "/api/auth/sign-in/email", {
        origin,
        forwardedFor: `192.0.2.${String(authCount)}`,
        body: { email, password: "correct-horse-battery-staple" },
      });
      expect(signedIn.status).toBe(200);
      const cookies = signedIn.headers.getSetCookie();
      const cookie = cookies.map((value) => value.split(";", 1)[0]).join("; ");
      const workspace = await httpRequest("POST", "/api/account/workspace", {
        origin,
        cookie,
        body: {},
      });
      expect(workspace.status).toBe(201);
      const application = await httpRequest(
        "POST",
        "/api/account/applications",
        {
          origin,
          cookie,
          body: {
            requestId: randomUUID(),
            name: `Research ${String(authCount)}`,
            productSummary,
          },
        },
      );
      expect(application.status).toBe(201);
      return {
        cookie,
        userId: signup.body.user.id as string,
        companyId: workspace.body.workspace.companyId as string,
        applicationId: application.body.application.id as string,
      };
    }

    async function httpRequest(
      method: "GET" | "POST",
      path: string,
      options: {
        origin?: string;
        cookie?: string;
        forwardedFor?: string;
        body?: unknown;
      } = {},
    ) {
      const headers = new Headers();
      if (options.origin) headers.set("origin", options.origin);
      if (options.cookie) headers.set("cookie", options.cookie);
      if (options.forwardedFor)
        headers.set("x-forwarded-for", options.forwardedFor);
      if (options.body !== undefined)
        headers.set("content-type", "application/json");
      const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        ...(options.body === undefined
          ? {}
          : { body: JSON.stringify(options.body) }),
      });
      return {
        status: response.status,
        body: await response.json(),
        headers: response.headers,
      };
    }

    async function activateAndFund(
      owner: Awaited<ReturnType<typeof customer>>,
    ) {
      await new PostgresWorkspaceSpendingStore(database.sql).setControl({
        companyId: owner.companyId,
        monthlyLimitMicros: "100000000",
        active: true,
        reason: "account_research_fixture_funding",
        actor: { kind: "service", id: "integration-test-operator" },
      });
      await database.sql`
      UPDATE applications SET status = 'active', default_monthly_budget_micros = 100000000
      WHERE id = ${owner.applicationId}`;
      await database.sql`
      UPDATE budget_limits SET monthly_limit_micros = 100000000
      WHERE application_id = ${owner.applicationId}`;
      await database.sql`
      UPDATE application_controls SET model_actions_enabled = true
      WHERE application_id = ${owner.applicationId}`;
    }

    async function waitForSettled(runId: string) {
      const deadline = Date.now() + 12_000;
      while (Date.now() < deadline) {
        const rows = await database.sql<Array<{ status: string }>>`
        SELECT status FROM agent_runs WHERE id = ${runId}`;
        const reservations = await database.sql<Array<{ status: string }>>`
        SELECT status FROM budget_reservations WHERE agent_run_id = ${runId}`;
        if (
          rows[0] &&
          (rows[0].status === "waiting" || rows[0].status === "completed") &&
          reservations[0]?.status === "settled"
        )
          return rows[0].status;
        await delay(50);
      }
      throw new Error(
        "Scripted research worker did not settle before deadline",
      );
    }

    it("enforces real owner scope, queue atomicity, canonical execution, and settled usage", async () => {
      const primary = await customer(
        "Primary owner scoped context; never reveal sibling material.",
      );
      const secondary = await customer(
        "Secondary owner's confidential context.",
      );
      await activateAndFund(primary);
      await activateAndFund(secondary);

      const primaryActivity = await httpRequest(
        "GET",
        `/api/account/applications/${primary.applicationId}/activity`,
        { cookie: primary.cookie },
      );
      expect(primaryActivity.status).toBe(200);
      expect(primaryActivity.body.readiness).toMatchObject({
        allowed: true,
        reason: "ready",
      });
      await database.sql`DELETE FROM workspace_spending_controls WHERE company_id = ${primary.companyId}`;
      const missingControls = await httpRequest(
        "GET",
        `/api/account/applications/${primary.applicationId}/activity`,
        { cookie: primary.cookie },
      );
      expect(missingControls.status).toBe(200);
      expect(missingControls.body.readiness).toEqual({
        allowed: false,
        reason: "controls_missing",
      });
      expect(missingControls.body.spending).toMatchObject({
        monthlyLimitMicros: null,
        remainingMicros: null,
      });
      const unfunded = await httpRequest(
        "POST",
        `/api/account/applications/${primary.applicationId}/research`,
        {
          origin,
          cookie: primary.cookie,
          body: {
            requestId: randomUUID(),
            objective: "Must not dispatch without controls",
          },
        },
      );
      expect(unfunded.status).toBe(409);
      expect(unfunded.body.reason).toBe("controls_missing");
      expect(client.starts).toBe(0);
      await activateAndFund(primary);

      expect(
        (
          await httpRequest(
            "GET",
            `/api/account/applications/${secondary.applicationId}/activity`,
            { cookie: primary.cookie },
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await httpRequest(
            "GET",
            `/api/account/applications/${primary.applicationId}/activity`,
            { cookie: secondary.cookie },
          )
        ).status,
      ).toBe(404);

      const requestId = randomUUID();
      const body = {
        requestId,
        objective: "Research safe woodland trail ideas",
      };
      expect(
        (
          await httpRequest(
            "POST",
            `/api/account/applications/${primary.applicationId}/research`,
            { cookie: primary.cookie, body },
          )
        ).status,
      ).toBe(403);
      const spoofed = await httpRequest(
        "POST",
        `/api/account/applications/${primary.applicationId}/research`,
        {
          origin,
          cookie: primary.cookie,
          body: {
            ...body,
            companyId: secondary.companyId,
            actor: { kind: "agent", id: "attacker" },
            role: "director",
            capability: "marketing.publish",
            monthlyLimitMicros: "999999999999",
          },
        },
      );
      expect(spoofed.status).toBe(400);

      const beforeJobs = await database.sql<Array<{ count: number }>>`
      SELECT count(*)::int AS count FROM ${database.sql(queueSchema)}.job`;
      expect(beforeJobs[0]?.count).toBe(0);
      await database.sql
        .unsafe(`CREATE FUNCTION fail_customer_research_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.event_type = 'account.research_queued' THEN
          RAISE EXCEPTION 'fixture account research audit failure';
        END IF;
        RETURN NEW;
      END; $$`);
      await database.sql.unsafe(
        `CREATE TRIGGER fail_customer_research_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fail_customer_research_audit()`,
      );
      const failedRequestId = randomUUID();
      const failedKey = `account-research:${createHash("sha256")
        .update(JSON.stringify([primary.userId, failedRequestId]))
        .digest("hex")}`;
      const auditFailure = await httpRequest(
        "POST",
        `/api/account/applications/${primary.applicationId}/research`,
        {
          origin,
          cookie: primary.cookie,
          body: {
            requestId: failedRequestId,
            objective: "Rollback everything",
          },
        },
      );
      expect(auditFailure.status).toBe(500);
      const rolledBack = await database.sql<
        Array<{ runs: number; messages: number; jobs: number }>
      >`
      SELECT
        (SELECT count(*)::int FROM agent_runs WHERE application_id = ${primary.applicationId} AND idempotency_key = ${failedKey}) AS runs,
        (SELECT count(*)::int FROM agent_messages) AS messages,
        (SELECT count(*)::int FROM ${database.sql(queueSchema)}.job) AS jobs`;
      expect(rolledBack[0]).toEqual({ runs: 0, messages: 0, jobs: 0 });
      await database.sql.unsafe(
        "DROP TRIGGER fail_customer_research_audit ON audit_events",
      );
      await database.sql.unsafe("DROP FUNCTION fail_customer_research_audit()");

      const accepted = await httpRequest(
        "POST",
        `/api/account/applications/${primary.applicationId}/research`,
        { origin, cookie: primary.cookie, body },
      );
      expect(accepted.status).toBe(201);
      expect(accepted.body.replayed).toBe(false);
      const runId = accepted.body.run.id as string;
      expect(accepted.body.run).toMatchObject({
        applicationId: primary.applicationId,
        status: "queued",
        objective: body.objective,
      });

      const replay = await httpRequest(
        "POST",
        `/api/account/applications/${primary.applicationId}/research`,
        { origin, cookie: primary.cookie, body },
      );
      expect(replay.status).toBe(200);
      expect(replay.body).toMatchObject({ replayed: true, run: { id: runId } });
      const changed = await httpRequest(
        "POST",
        `/api/account/applications/${primary.applicationId}/research`,
        {
          origin,
          cookie: primary.cookie,
          body: {
            ...body,
            objective: "A changed objective using the same request ID",
          },
        },
      );
      expect(changed.status).toBe(409);
      const jobsBeforeWorker = await database.sql<Array<{ count: number }>>`
      SELECT count(*)::int AS count FROM ${database.sql(queueSchema)}.job WHERE id = ${runId}`;
      expect(jobsBeforeWorker[0]?.count).toBe(1);

      const ownerRun = await httpRequest(
        "GET",
        `/api/account/applications/${primary.applicationId}/runs/${runId}`,
        { cookie: primary.cookie },
      );
      expect(ownerRun.status, JSON.stringify(ownerRun.body)).toBe(200);
      expect(
        (
          await httpRequest(
            "GET",
            `/api/account/applications/${primary.applicationId}/runs/${runId}`,
            { cookie: secondary.cookie },
          )
        ).status,
      ).toBe(404);

      const status = await waitForSettled(runId);
      // A session.waiting boundary without an explicit input request is a
      // completed customer run; usage must still be settled at that boundary.
      expect(status).toBe("completed");
      const completedReplay = await httpRequest(
        "POST",
        `/api/account/applications/${primary.applicationId}/research`,
        { origin, cookie: primary.cookie, body },
      );
      expect(completedReplay.status).toBe(200);
      expect(completedReplay.body).toMatchObject({
        replayed: true,
        run: { id: runId, status: "completed" },
      });
      expect(client.starts).toBe(1);
      expect(client.prompts).toHaveLength(1);
      expect(client.prompts[0]).toContain(body.objective);
      expect(client.prompts[0]).toContain("Primary owner scoped context");
      expect(client.prompts[0]).not.toContain(
        "Secondary owner's confidential context",
      );

      const detail = await httpRequest(
        "GET",
        `/api/account/applications/${primary.applicationId}/runs/${runId}`,
        { cookie: primary.cookie },
      );
      expect(detail.status).toBe(200);
      expect(detail.body.run).toMatchObject({
        status: "completed",
        objective: body.objective,
      });

      const usage = await httpRequest(
        "GET",
        `/api/account/usage?applicationId=${primary.applicationId}`,
        { cookie: primary.cookie },
      );
      expect(usage.status).toBe(200);
      const parsed = AccountUsageResponseSchema.parse(usage.body);
      expect(parsed.workspace).toMatchObject({
        tokenCoverage: "complete",
        tokens: { inputTokens: "1000", outputTokens: "500" },
        costs: {
          settledMicros: "2000",
          settledByProvenance: { configuredRateEstimateMicros: "2000" },
        },
      });
      expect(parsed.applications).toMatchObject([
        {
          applicationId: primary.applicationId,
          tokenCoverage: "complete",
          tokens: { inputTokens: "1000", outputTokens: "500" },
          costs: {
            settledMicros: "2000",
            settledByProvenance: { configuredRateEstimateMicros: "2000" },
          },
        },
      ]);
      const canonical = await database.sql<
        Array<{
          run_count: number;
          message_count: number;
          reservation_status: string;
          actual_cost_micros: string;
        }>
      >`
      SELECT
        (SELECT count(*)::int FROM agent_runs WHERE id = ${runId}) AS run_count,
        (SELECT count(*)::int FROM agent_messages WHERE run_id = ${runId} AND kind = 'command') AS message_count,
        r.status AS reservation_status,
        r.actual_cost_micros::text AS actual_cost_micros
      FROM budget_reservations r WHERE r.agent_run_id = ${runId}`;
      expect(canonical).toEqual([
        {
          run_count: 1,
          message_count: 1,
          reservation_status: "settled",
          actual_cost_micros: "2000",
        },
      ]);
      const otherUsage = await httpRequest(
        "GET",
        `/api/account/usage?applicationId=${primary.applicationId}`,
        { cookie: secondary.cookie },
      );
      expect(otherUsage.status).toBe(404);
    }, 30_000);
  },
);
