import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDatabaseClient,
  PostgresAuditStore,
  PostgresPlatformEmergencyStopStore,
  type DatabaseClient,
} from "@lantern/db";
import { createLogger } from "@lantern/observability";
import { CapabilityAutonomyPolicyRevisionSchema } from "@lantern/contracts";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { createApp } from "../src/app.js";

const databaseUrl = databaseUrlForTests();
if (!databaseUrl) {
  describe.skip("mounted capability autonomy PostgreSQL API", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_autonomy_api_${randomBytes(6).toString("hex")}`;
  const applicationId = randomUUID();
  const otherApplicationId = randomUUID();
  const companyId = randomUUID();
  const origin = "https://operator.example";
  const secret = "disposable-autonomy-command-secret-123456789";
  const capability = "social.publish";
  const actionType = "mastodon_post";
  const base = `/api/applications/${applicationId}/capability-autonomy`;
  let setup: ReturnType<typeof postgres>;
  let database: DatabaseClient;
  let app: ReturnType<typeof createApp>;
  const headers = { origin, authorization: "Bearer operator-session" };
  const relay = (command: unknown) =>
    request(app)
      .post("/internal/payload/commands")
      .set({
        authorization: `Bearer ${secret}`,
        "x-lantern-service-id": "payload-cms",
      })
      .send({ actor: { id: "payload-user:operator" }, command });

  beforeAll(async () => {
    setup = postgres(databaseUrl, { max: 1, prepare: false });
    await setup.unsafe(`CREATE SCHEMA "${schema}"`);
    await setup.unsafe(`SET search_path TO "${schema}", public`);
    await setup`SELECT pg_advisory_lock(724651989)`;
    try {
      const migrations = readdirSync(
        new URL("../../db/migrations/", import.meta.url),
      )
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) =>
          readFileSync(
            new URL(`../../db/migrations/${name}`, import.meta.url),
            "utf8",
          ),
        )
        .join("\n");
      await setup.unsafe(migrations);
    } finally {
      await setup`SELECT pg_advisory_unlock(724651989)`;
    }
    await setup`INSERT INTO companies (id, slug, name, status) VALUES (${companyId}, 'autonomy-api', 'Autonomy API', 'active')`;
    await setup`INSERT INTO applications (id, company_id, slug, name, status, default_monthly_budget_micros) VALUES (${applicationId}, ${companyId}, 'autonomy-first', 'First', 'active', 1000000), (${otherApplicationId}, ${companyId}, 'autonomy-second', 'Second', 'active', 1000000)`;
    await setup`INSERT INTO application_controls (application_id, external_actions_enabled) VALUES (${applicationId}, true), (${otherApplicationId}, true)`;
    const url = new URL(databaseUrl);
    url.searchParams.set("options", `-c search_path=${schema},public`);
    database = createDatabaseClient(url.toString());
    app = createApp({
      database,
      trustedOrigins: [origin],
      sessionResolver: async (incoming) =>
        incoming.header("authorization") === headers.authorization
          ? {
              session: { id: "session", userId: "operator-1" },
              user: {
                id: "operator-1",
                email: "operator@example.com",
                name: "Operator",
              },
            }
          : null,
      payloadCommandSecrets: [secret],
      payloadServiceId: "payload-cms",
      audit: new PostgresAuditStore(database.sql),
      logger: createLogger({ service: "autonomy-api-test", level: "silent" }),
    });
  });

  afterAll(async () => {
    await database.close();
    await setup.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await setup.end();
  });

  describe("mounted capability autonomy PostgreSQL API", () => {
    it("authenticates the mounted routes and rejects untrusted mutations before writes", async () => {
      expect(
        (
          await request(app).get(
            `${base}/current?capability=${capability}&actionType=${actionType}`,
          )
        ).status,
      ).toBe(401);
      expect(
        (
          await request(app)
            .put(`${base}/capabilities/${capability}/kill`)
            .set("authorization", headers.authorization)
            .send({
              requestId: randomUUID(),
              killed: true,
              reason: "untrusted",
            })
        ).status,
      ).toBe(403);
      expect(
        (await request(app).post("/internal/payload/commands").send({})).status,
      ).toBe(401);
      const [row] = await database.sql<
        { count: string }[]
      >`SELECT count(*) FROM capability_autonomy_commands`;
      expect(Number(row?.count)).toBe(0);
    });

    it("shares draft, activation, preview and retirement between API and signed Payload commands", async () => {
      const input = {
        requestId: randomUUID(),
        reason: "Supervised pilot",
        policy: {
          capability,
          actionType,
          autonomyLevel: "propose",
          maxRiskClass: 0,
          reversibleOnly: false,
          permittedAudienceClasses: ["internal"],
          maxAudienceSize: null,
          timeWindows: null,
          maxSpendPerActionMicros: "0",
          rollingSpendCeiling: null,
          evidence: { minimumCount: 0, maxAgeSeconds: 3600 },
          effectiveFrom: "2026-01-01T00:00:00.000Z",
          expiresAt: "2099-01-01T00:00:00.000Z",
        },
      };
      const created = await request(app)
        .post(`${base}/revisions`)
        .set(headers)
        .send(input);
      expect(created.status).toBe(201);
      const revisionId = String(created.body.revision.id);
      expect(created.body.revision.createdBy).toEqual({
        kind: "human",
        id: "operator-1",
      });
      expect(
        (
          await request(app)
            .get(
              `/api/applications/${otherApplicationId}/capability-autonomy/revisions/${revisionId}`,
            )
            .set(headers)
        ).status,
      ).toBe(404);
      const activate = {
        type: "capability_autonomy.revision.activate",
        applicationId,
        revisionId,
        input: {
          requestId: randomUUID(),
          expectedActiveRevisionId: null,
          reason: "Reviewed preview policy",
        },
      };
      expect((await relay(activate)).body.result.revision.status).toBe(
        "active",
      );
      expect((await relay(activate)).body.result.replayed).toBe(true);
      const current = await request(app)
        .get(
          `${base}/current?capability=${capability}&actionType=${actionType}`,
        )
        .set(headers);
      expect(current.body.activeRevision.id).toBe(revisionId);
      const proposal = {
        capability,
        actionType,
        impactClass: "external_mutation",
        riskClass: 0,
        reversible: true,
        proposedSpendMicros: "0",
        audienceClass: "internal",
        evidence: [],
      };
      expect(
        (await request(app).post(`${base}/preview`).set(headers).send(proposal))
          .body.evaluation.disposition,
      ).toBe("require_approval");
      const [beforePreview] = await database.sql<{ count: string }[]>`
        SELECT count(*) FROM capability_autonomy_commands
      `;
      const relayedPreview = await relay({
        type: "capability_autonomy.preview",
        applicationId,
        input: proposal,
      });
      expect(relayedPreview.status).toBe(200);
      expect(relayedPreview.body.result).toMatchObject({
        disposition: "require_approval",
        policyRevisionId: revisionId,
      });
      const [afterPreview] = await database.sql<{ count: string }[]>`
        SELECT count(*) FROM capability_autonomy_commands
      `;
      expect(afterPreview).toEqual(beforePreview);
      expect(
        (
          await relay({
            type: "capability_autonomy.preview",
            applicationId: randomUUID(),
            input: proposal,
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await relay({
            type: "capability_autonomy.preview",
            applicationId,
            input: { ...proposal, requestedAt: "2000-01-01T00:00:00.000Z" },
          })
        ).status,
      ).toBe(400);
      const platform = new PostgresPlatformEmergencyStopStore(database.sql);
      await platform.set(
        { requestId: randomUUID(), stopped: true, reason: "Platform incident" },
        { kind: "human", id: "operator-1" },
      );
      expect(
        (await request(app).post(`${base}/preview`).set(headers).send(proposal))
          .body.evaluation.reasons,
      ).toContain("platform_emergency_stop");
      expect(
        (
          await relay({
            type: "capability_autonomy.preview",
            applicationId,
            input: proposal,
          })
        ).body.result.reasons,
      ).toContain("platform_emergency_stop");
      await platform.set(
        { requestId: randomUUID(), stopped: false, reason: "Recovered" },
        { kind: "human", id: "operator-1" },
      );
      const next = await relay({
        type: "capability_autonomy.draft.create",
        applicationId,
        input: { ...input, requestId: randomUUID() },
      });
      expect(next.body.result.revision.version).toBe(2);
      expect(next.body.result.revision.createdBy.id).toBe(
        "payload-user:operator",
      );
      expect(
        (
          await relay({
            type: "capability_autonomy.revision.retire",
            applicationId,
            revisionId,
            input: { requestId: randomUUID(), reason: "Pilot ended" },
          })
        ).body.result.revision.status,
      ).toBe("retired");
      const [audit] = await database.sql<
        { actor_id: string }[]
      >`SELECT actor_id FROM audit_events WHERE event_type = 'capability_autonomy.revision_activated' ORDER BY occurred_at LIMIT 1`;
      expect(audit?.actor_id).toBe("payload-user:operator");
      const history = await request(app)
        .get(
          `${base}/revisions?capability=${capability}&actionType=${actionType}`,
        )
        .set(headers);
      expect(
        CapabilityAutonomyPolicyRevisionSchema.array()
          .parse(history.body.revisions)
          .map((revision) => revision.status),
      ).toEqual(["draft", "retired"]);
    });

    it("refuses a stale resume and preserves a newer incident when an old command replays", async () => {
      const kill = (requestId: string) => ({
        type: "capability_autonomy.kill.set",
        applicationId,
        capability,
        input: { requestId, killed: true, reason: "Incident pause" },
      });
      const firstId = randomUUID();
      expect((await relay(kill(firstId))).status).toBe(200);
      const newerId = randomUUID();
      expect((await relay(kill(newerId))).status).toBe(200);
      const resume = {
        type: "capability_autonomy.kill.set",
        applicationId,
        capability,
        input: {
          requestId: randomUUID(),
          killed: false,
          expectedKillRequestId: firstId,
          reason: "Reviewed recovery",
        },
      };
      const stale = await relay(resume);
      expect(stale.status).toBe(409);
      expect(stale.body).toMatchObject({
        error: "StaleKillControl",
        currentKillRequestId: newerId,
      });
      expect(
        (
          await request(app)
            .put(`${base}/capabilities/${capability}/kill`)
            .set(headers)
            .send({
              requestId: randomUUID(),
              killed: false,
              reason: "Missing reviewed state",
            })
        ).status,
      ).toBe(400);
      const valid = {
        ...resume,
        input: {
          ...resume.input,
          requestId: randomUUID(),
          expectedKillRequestId: newerId,
        },
      };
      expect((await relay(valid)).body.result.control.killed).toBe(false);
      const latestId = randomUUID();
      await relay(kill(latestId));
      expect((await relay(valid)).body.result.replayed).toBe(true);
      const [state] = await database.sql<
        { killed: boolean; request_id: string }[]
      >`SELECT killed, request_id FROM capability_autonomy_kill_controls WHERE application_id = ${applicationId} AND capability = ${capability}`;
      expect(state).toEqual({ killed: true, request_id: latestId });
      const other = await request(app)
        .get(
          `/api/applications/${otherApplicationId}/capability-autonomy/current?capability=${capability}&actionType=${actionType}`,
        )
        .set(headers);
      expect(other.body.killControl).toBeNull();
      const concurrent = await Promise.all(
        [1, 2].map(() =>
          relay({
            ...valid,
            input: {
              ...valid.input,
              requestId: randomUUID(),
              expectedKillRequestId: latestId,
            },
          }),
        ),
      );
      expect(concurrent.map((response) => response.status).sort()).toEqual([
        200, 409,
      ]);
    });
  });
}
