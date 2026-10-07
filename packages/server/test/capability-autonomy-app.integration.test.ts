import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDatabaseClient,
  PostgresAuditStore,
  PostgresPlatformEmergencyStopStore,
  PostgresExternalActionStore,
  PostgresEvidenceStore,
  type DatabaseClient,
} from "@lantern/db";
import { createLogger } from "@lantern/observability";
import {
  CapabilityAutonomyPolicyRevisionSchema,
  DraftPolicySimulationResultSchema,
  ExternalActionAutonomyPreviewResultSchema,
  mastodonPublicationCapability,
  mastodonAutonomyActionType,
} from "@lantern/contracts";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { createApp } from "../src/app.js";
import { actionAutonomyFixture } from "../../../test-support/external-action-autonomy-fixture.js";
import { canonicalSha256 } from "@lantern/core";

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
      expect((await relay(activate)).body.result).toMatchObject({
        requestId: activate.input.requestId,
        revision: { id: revisionId, status: "active" },
      });
      expect((await relay(activate)).body.result).toMatchObject({
        requestId: activate.input.requestId,
        replayed: true,
      });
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
      const retire = {
        type: "capability_autonomy.revision.retire",
        applicationId,
        revisionId,
        input: { requestId: randomUUID(), reason: "Pilot ended" },
      };
      expect((await relay(retire)).body.result).toMatchObject({
        requestId: retire.input.requestId,
        revision: { status: "retired" },
        previousStatus: "active",
      });
      expect((await relay(retire)).body.result).toMatchObject({
        requestId: retire.input.requestId,
        replayed: true,
      });
      // Historical activation receipts must never reactivate a retired revision.
      expect((await relay(activate)).body.result).toMatchObject({
        requestId: activate.input.requestId,
        replayed: true,
      });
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

    it("rejects stale activation and preserves its successor when historical receipts replay", async () => {
      const tuple = {
        capability: "social.publish",
        actionType: "reviewed_revision_test",
      };
      const makeDraft = async () =>
        relay({
          type: "capability_autonomy.draft.create",
          applicationId,
          input: {
            requestId: randomUUID(),
            reason: "Scoped lifecycle test",
            policy: {
              ...tuple,
              autonomyLevel: "propose",
              maxRiskClass: 0,
              reversibleOnly: true,
              permittedAudienceClasses: ["internal"],
              maxAudienceSize: null,
              timeWindows: null,
              maxSpendPerActionMicros: "0",
              rollingSpendCeiling: null,
              evidence: { minimumCount: 0, maxAgeSeconds: 3600 },
              effectiveFrom: "2026-01-01T00:00:00.000Z",
              expiresAt: "2099-01-01T00:00:00.000Z",
            },
          },
        });
      const first = await makeDraft();
      const second = await makeDraft();
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      const firstId = String(first.body.result.revision.id);
      const secondId = String(second.body.result.revision.id);
      const activate = (
        revisionId: string,
        expectedActiveRevisionId: string | null,
      ) => ({
        type: "capability_autonomy.revision.activate",
        applicationId,
        revisionId,
        input: {
          requestId: randomUUID(),
          expectedActiveRevisionId,
          reason: "Human reviewed immutable policy",
        },
      });
      const firstCommand = activate(firstId, null);
      expect(
        (await relay({ ...firstCommand, applicationId: otherApplicationId }))
          .status,
      ).toBe(404);
      expect((await relay(firstCommand)).body.result).toMatchObject({
        requestId: firstCommand.input.requestId,
        supersededRevisionId: null,
        authorityIncreases: ["no_active_revision"],
        revision: { id: firstId, status: "active" },
      });
      const stale = activate(secondId, null);
      expect((await relay(stale)).status).toBe(409);
      const successor = activate(secondId, firstId);
      expect((await relay(successor)).body.result).toMatchObject({
        requestId: successor.input.requestId,
        supersededRevisionId: firstId,
        revision: { id: secondId, status: "active" },
      });
      expect((await relay(firstCommand)).body.result).toMatchObject({
        requestId: firstCommand.input.requestId,
        replayed: true,
      });
      expect(
        (
          await relay({
            type: "capability_autonomy.revision.retire",
            applicationId,
            revisionId: firstId,
            input: { requestId: randomUUID(), reason: "Stale retirement" },
          })
        ).status,
      ).toBe(422);
      const current = await request(app)
        .get(
          `${base}/current?capability=${tuple.capability}&actionType=${tuple.actionType}`,
        )
        .set(headers);
      expect(current.body.activeRevision.id).toBe(secondId);
      const rows = await database.sql<{ id: string; status: string }[]>`
        SELECT id, status FROM capability_autonomy_policy_revisions
        WHERE application_id = ${applicationId} AND action_type = ${tuple.actionType} ORDER BY version`;
      expect(rows).toEqual([
        { id: firstId, status: "retired" },
        { id: secondId, status: "active" },
      ]);
    });

    it("compares a pinned draft through API and relay without changing operational state", async () => {
      const tuple = {
        capability: "social.publish",
        actionType: "simulation_test",
      };
      const policy = {
        ...tuple,
        autonomyLevel: "propose",
        maxRiskClass: 1,
        reversibleOnly: true,
        permittedAudienceClasses: ["internal"],
        maxAudienceSize: null,
        timeWindows: null,
        maxSpendPerActionMicros: "0",
        rollingSpendCeiling: null,
        evidence: { minimumCount: 0, maxAgeSeconds: 3600 },
        effectiveFrom: "2026-01-01T00:00:00.000Z",
        expiresAt: "2099-01-01T00:00:00.000Z",
      };
      const create = async (autonomyLevel: string) =>
        relay({
          type: "capability_autonomy.draft.create",
          applicationId,
          input: {
            requestId: randomUUID(),
            reason: "Simulation fixture",
            policy: { ...policy, autonomyLevel },
          },
        });
      const first = await create("propose");
      const firstId = String(first.body.result.revision.id);
      expect(
        (
          await relay({
            type: "capability_autonomy.revision.activate",
            applicationId,
            revisionId: firstId,
            input: {
              requestId: randomUUID(),
              reason: "Reviewed baseline",
              expectedActiveRevisionId: null,
            },
          })
        ).status,
      ).toBe(200);
      const created = await create("low_risk_execute");
      const draft = CapabilityAutonomyPolicyRevisionSchema.parse(
        created.body.result.revision,
      );
      const input = {
        requestId: randomUUID(),
        expectedPolicySha256: draft.policySha256,
        proposal: {
          ...tuple,
          impactClass: "external_mutation",
          riskClass: 1,
          reversible: true,
          proposedSpendMicros: "0",
          audienceClass: "internal",
          audienceSize: 0,
          evidence: [],
        },
      };
      const path = `${base}/revisions/${draft.id}/simulate`;
      const state = async () => {
        const [counts] = await database.sql`
          SELECT
            (SELECT count(*) FROM capability_autonomy_commands WHERE application_id = ${applicationId}) AS commands,
            (SELECT count(*) FROM audit_events WHERE application_id = ${applicationId}) AS audits,
            (SELECT count(*) FROM external_actions WHERE application_id = ${applicationId}) AS actions,
            (SELECT count(*) FROM approvals WHERE application_id = ${applicationId}) AS approvals,
            (SELECT count(*) FROM budget_reservations WHERE application_id = ${applicationId}) AS reservations`;
        const revisions =
          await database.sql`SELECT id, status, policy_sha256 FROM capability_autonomy_policy_revisions
          WHERE application_id = ${applicationId} AND action_type = ${tuple.actionType} ORDER BY version`;
        return { counts, revisions };
      };
      const before = await state();
      expect(
        (await request(app).post(path).set("origin", origin).send(input))
          .status,
      ).toBe(401);
      expect(
        (
          await request(app)
            .post(path)
            .set("authorization", headers.authorization)
            .send(input)
        ).status,
      ).toBe(403);
      const api = await request(app).post(path).set(headers).send(input);
      expect(api.status).toBe(200);
      const result = DraftPolicySimulationResultSchema.parse(api.body.result);
      expect(result.currentEvaluation).toMatchObject({
        policyRevisionId: firstId,
        disposition: "require_approval",
      });
      expect(result.draftEvaluation).toMatchObject({
        policyRevisionId: draft.id,
        reasons: ["within_policy"],
      });
      expect(result.proposal.requestedAt).not.toBe(policy.effectiveFrom);
      expect(result.draftEvaluation.constraints.effective).toMatchObject({
        requestedAt: result.proposal.requestedAt,
      });
      const command = {
        type: "capability_autonomy.draft.simulate",
        applicationId,
        revisionId: draft.id,
        input,
      };
      const signed = await relay(command);
      expect(signed.status).toBe(200);
      expect(
        DraftPolicySimulationResultSchema.parse(signed.body.result),
      ).toMatchObject({
        requestId: input.requestId,
        advisoryOnly: true,
        draftRevision: { status: "draft" },
        limitations: {
          dispatchPermissionGranted: false,
          rollingSpendChecked: false,
        },
      });
      expect(
        (await relay({ ...command, applicationId: otherApplicationId })).status,
      ).toBe(404);
      expect(
        (
          await request(app)
            .post(path)
            .set(headers)
            .send({ ...input, expectedPolicySha256: "f".repeat(64) })
        ).status,
      ).toBe(409);
      expect(
        (
          await request(app)
            .post(path)
            .set(headers)
            .send({
              ...input,
              proposal: {
                ...input.proposal,
                requestedAt: policy.effectiveFrom,
              },
            })
        ).status,
      ).toBe(400);
      expect(
        (
          await request(app)
            .post(`${base}/revisions/${firstId}/simulate`)
            .set(headers)
            .send(input)
        ).status,
      ).toBe(422);
      expect(await state()).toEqual(before);
      expect(before.revisions).toEqual([
        {
          id: firstId,
          status: "active",
          policy_sha256: first.body.result.revision.policySha256,
        },
        { id: draft.id, status: "draft", policy_sha256: draft.policySha256 },
      ]);
      await relay({
        type: "capability_autonomy.kill.set",
        applicationId,
        capability: tuple.capability,
        input: {
          requestId: randomUUID(),
          killed: true,
          reason: "Simulation stop test",
        },
      });
      const paused = await state();
      const denied = await request(app).post(path).set(headers).send(input);
      expect(denied.body.result.currentEvaluation.reasons).toContain(
        "capability_killed",
      );
      expect(denied.body.result.draftEvaluation.reasons).toContain(
        "capability_killed",
      );
      expect(await state()).toEqual(paused);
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
    it("derives an immutable action-bound preview through API and signed relay without writing state", async () => {
      const fixture = actionAutonomyFixture(applicationId, companyId);
      const r = fixture.revision;
      const sql = database.sql;
      await sql`INSERT INTO campaigns(application_id,id,name,brief,created_by)
        VALUES (${applicationId},${r.campaignId},'Profile fixture','{}','operator')`;
      await sql`INSERT INTO campaign_deliverables(application_id,id,campaign_id,name,channel,format,brief,risk,distribution,target_metric)
        VALUES (${applicationId},${r.deliverableId},${r.campaignId},'Profile post','social','mastodon_post','Fixture','low','{}','{}')`;
      await sql`INSERT INTO social_export_packages(application_id,id,campaign_id,deliverable_id,request_id,request_sha256,created_by)
        VALUES (${applicationId},${r.packageId},${r.campaignId},${r.deliverableId},${randomUUID()},${"a".repeat(64)},'operator')`;
      await sql`INSERT INTO social_export_package_revisions(application_id,package_id,campaign_id,deliverable_id,
        revision,package_sha256,campaign_revision,deliverable_revision,constraint_pack_key,constraint_pack_revision,
        constraint_pack_platform,constraint_pack_placement,account_ref,locale,copy,thread,media,destination,scheduled_at,
        checklist,source_evidence_ids,request_id,request_sha256,created_by,created_at)
        VALUES (${applicationId},${r.packageId},${r.campaignId},${r.deliverableId},1,${r.sha256},1,1,'mastodon_post',1,
          'mastodon','status',${r.accountRef},${r.locale},${r.copy},'[]','[]',NULL,NULL,'[]',${sql.array(r.sourceEvidenceIds)}::uuid[],
          ${randomUUID()},${"b".repeat(64)},${r.createdBy},${r.createdAt})`;
      const store = new PostgresExternalActionStore(sql);
      await store.propose(fixture.action);
      const now = new Date(Date.now() - 500).toISOString();
      const content = { kind: "source_claim", claim: "untrusted fixture" };
      await new PostgresEvidenceStore(sql).record({
        id: r.sourceEvidenceIds[0]!,
        type: "evidence",
        schemaVersion: "1.0.0",
        companyId,
        applicationId,
        source: "fixture",
        observedAt: now,
        createdAt: now,
        createdBy: { kind: "service", id: "fixture" },
        traceId: randomUUID(),
        causationId: null,
        correlationId: null,
        provenance: [],
        content,
        contentSha256: canonicalSha256(content),
        confidence: 1,
        sensitivity: "public",
        expiresAt: null,
        artifactId: null,
      });
      const policy = {
        capability: mastodonPublicationCapability,
        actionType: mastodonAutonomyActionType,
        autonomyLevel: "low_risk_execute",
        maxRiskClass: 4,
        reversibleOnly: true,
        permittedAudienceClasses: ["public"],
        maxAudienceSize: null,
        timeWindows: null,
        maxSpendPerActionMicros: "0",
        rollingSpendCeiling: null,
        evidence: { minimumCount: 1, maxAgeSeconds: 3600 },
        effectiveFrom: "2026-01-01T00:00:00.000Z",
        expiresAt: "2027-01-01T00:00:00.000Z",
      };
      const draft = await relay({
        type: "capability_autonomy.draft.create",
        applicationId,
        input: {
          requestId: randomUUID(),
          policy,
          reason: "Diagnostic profile fixture",
        },
      });
      expect(draft.status).toBe(200);
      expect(
        (
          await relay({
            type: "capability_autonomy.revision.activate",
            applicationId,
            revisionId: draft.body.result.revision.id,
            input: {
              requestId: randomUUID(),
              expectedActiveRevisionId: null,
              reason: "Reviewed diagnostic fixture",
            },
          })
        ).status,
      ).toBe(200);
      const state = async () => {
        const [counts] = await sql`SELECT
          (SELECT count(*) FROM external_action_approvals WHERE application_id=${applicationId}) AS approvals,
          (SELECT count(*) FROM budget_reservations WHERE application_id=${applicationId}) AS reservations,
          (SELECT count(*) FROM company_events WHERE application_id=${applicationId}) AS events,
          (SELECT count(*) FROM audit_events WHERE application_id=${applicationId}) AS audits`;
        return {
          counts,
          action: await store.get(applicationId, fixture.action.id),
        };
      };
      const before = await state();
      const path = `${base}/actions/${fixture.action.id}/preview`;
      expect(
        (
          await request(app)
            .post(path)
            .set("origin", origin)
            .send(fixture.input)
        ).status,
      ).toBe(401);
      expect(
        (
          await request(app)
            .post(path)
            .set("authorization", headers.authorization)
            .send(fixture.input)
        ).status,
      ).toBe(403);
      const api = await request(app)
        .post(path)
        .set(headers)
        .send(fixture.input);
      expect(api.status).toBe(200);
      const result = ExternalActionAutonomyPreviewResultSchema.parse(
        api.body.result,
      );
      expect(result).toMatchObject({
        dispatchPermissionGranted: false,
        advisoryOnly: true,
        action: {
          id: fixture.action.id,
          requestSha256: fixture.action.requestSha256,
        },
        package: { sha256: r.sha256 },
        proposal: {
          riskClass: 4,
          reversible: false,
          evidence: r.sourceEvidenceIds.map((id) => ({ id })),
        },
        evaluation: {
          disposition: "require_approval",
          reasons: ["irreversible_action"],
        },
      });
      expect(result.evaluation.constraints.evidenceHydration).toMatchObject({
        resolvedCount: 1,
        unavailableIds: [],
      });
      const command = {
        type: "capability_autonomy.external_action.preview",
        applicationId,
        actionId: fixture.action.id,
        input: fixture.input,
      };
      expect((await relay(command)).body.result).toMatchObject({
        action: result.action,
        package: result.package,
        profile: result.profile,
      });
      expect(JSON.stringify(api.body)).not.toContain(r.copy);
      expect(JSON.stringify(api.body)).not.toContain("fixture.example");
      expect(await state()).toEqual(before);
      expect(await store.get(otherApplicationId, fixture.action.id)).toBeNull();
      expect(
        await store.autonomyPreviewCandidates(
          otherApplicationId,
          mastodonPublicationCapability,
        ),
      ).toEqual([]);
      expect(
        await store.autonomyPreviewCandidates(
          applicationId,
          mastodonPublicationCapability,
          1,
        ),
      ).toEqual([result.action]);
      await expect(
        store.autonomyPreviewCandidates(
          applicationId,
          mastodonPublicationCapability,
          101,
        ),
      ).rejects.toThrow("Invalid action preview candidate limit");
      expect(
        (await relay({ ...command, applicationId: otherApplicationId })).status,
      ).toBe(404);
      expect(
        (
          await relay({
            ...command,
            input: { expectedRequestSha256: "c".repeat(64) },
          })
        ).status,
      ).toBe(409);
      expect(
        (await relay({ ...command, input: { ...fixture.input, riskClass: 0 } }))
          .status,
      ).toBe(400);
      const unsupported = {
        ...fixture.action,
        id: randomUUID(),
        approvalId: randomUUID(),
        idempotencyKey: randomUUID(),
        capability: "other.write",
      };
      await store.propose(unsupported);
      expect(
        (await relay({ ...command, actionId: unsupported.id })).status,
      ).toBe(422);
      const paused = await relay({
        type: "capability_autonomy.kill.set",
        applicationId,
        capability: mastodonPublicationCapability,
        input: {
          requestId: randomUUID(),
          killed: true,
          reason: "Fixture pause",
        },
      });
      expect(paused.status).toBe(200);
      expect((await relay(command)).body.result.evaluation).toMatchObject({
        disposition: "deny",
        reasons: ["capability_killed", "irreversible_action"],
      });
      expect((await store.get(applicationId, fixture.action.id))?.status).toBe(
        "pending_approval",
      );
      const corrupt = {
        ...fixture.action,
        id: randomUUID(),
        approvalId: randomUUID(),
        idempotencyKey: randomUUID(),
        requestSha256: "d".repeat(64),
      };
      await store.propose(corrupt);
      const invariant = await request(app)
        .post(`${base}/actions/${corrupt.id}/preview`)
        .set(headers)
        .send({ expectedRequestSha256: corrupt.requestSha256 });
      expect(invariant.status).toBe(500);
      expect(JSON.stringify(invariant.body)).not.toContain(r.copy);
      // Raw fixture corruption exercises the actual store mapper's ZodError,
      // not a nullable fake port. A broken pin is a server invariant failure.
      await sql`UPDATE social_export_package_revisions SET thread = '{}'::jsonb
        WHERE application_id = ${applicationId} AND package_id = ${r.packageId} AND revision = 1`;
      expect((await relay(command)).status).toBe(500);
      const malformedRevision = await request(app)
        .post(`${base}/actions/${fixture.action.id}/preview`)
        .set(headers)
        .send(fixture.input);
      expect(malformedRevision.status).toBe(500);
      expect(JSON.stringify(malformedRevision.body)).not.toContain(r.copy);
      await sql`DELETE FROM social_export_package_revisions
        WHERE application_id = ${applicationId} AND package_id = ${r.packageId} AND revision = 1`;
      expect((await relay(command)).status).toBe(500);
      const missingRevision = await request(app)
        .post(`${base}/actions/${fixture.action.id}/preview`)
        .set(headers)
        .send(fixture.input);
      expect(missingRevision.status).toBe(500);
      expect((await store.get(applicationId, fixture.action.id))?.status).toBe(
        "pending_approval",
      );
    });
  });
}
