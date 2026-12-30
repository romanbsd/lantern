import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import type { ExternalAction } from "@lantern/company-model";
import {
  MoneyMicrosSchema,
  CapabilityAutonomyPolicyBodySchema,
  type CapabilityAutonomyActor,
  type CapabilityAutonomyPolicyBody,
} from "@lantern/contracts";
import { canonicalSha256 } from "@lantern/core";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CapabilityAutonomyAuthorityError,
  CapabilityAutonomyNotFoundError,
  CapabilityAutonomyRequestConflictError,
  CapabilityAutonomyStaleRevisionError,
  CapabilityAutonomyTransitionError,
  PostgresCapabilityAutonomyStore,
  PostgresExternalActionStore,
} from "../src/index.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("capability autonomy PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_capability_autonomy_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = "10000000-0000-4000-8000-000000000013";
  const applicationId = "20000000-0000-4000-8000-000000000013";
  const otherApplicationId = "20000000-0000-4000-8000-000000000014";
  const human: CapabilityAutonomyActor = { kind: "human", id: "operator-1" };
  const agent: CapabilityAutonomyActor = {
    kind: "agent",
    id: "growth-analyst",
  };
  const now = "2026-06-01T12:00:00.000Z";
  let setup: ReturnType<typeof postgres>;
  let sql: ReturnType<typeof postgres>;
  let store: PostgresCapabilityAutonomyStore;

  const policy = (
    overrides: Partial<CapabilityAutonomyPolicyBody> = {},
  ): CapabilityAutonomyPolicyBody =>
    CapabilityAutonomyPolicyBodySchema.parse({
      capability: "social.publish",
      actionType: "mastodon_post",
      autonomyLevel: "low_risk_execute",
      maxRiskClass: 1,
      reversibleOnly: true,
      permittedAudienceClasses: ["existing_users"],
      maxAudienceSize: 1000,
      timeWindows: null,
      maxSpendPerActionMicros: "0",
      rollingSpendCeiling: null,
      evidence: { minimumCount: 1, maxAgeSeconds: 3600 },
      effectiveFrom: "2026-01-01T00:00:00.000Z",
      expiresAt: "2027-01-01T00:00:00.000Z",
      ...overrides,
    });

  const draft = (
    body: CapabilityAutonomyPolicyBody,
    options: {
      application?: string;
      actor?: CapabilityAutonomyActor;
      requestId?: string;
      reason?: string;
    } = {},
  ) => {
    const actor = options.actor ?? agent;
    const reason = options.reason ?? "earned on sample";
    return store.createDraft({
      applicationId: options.application ?? applicationId,
      id: randomUUID(),
      requestId: options.requestId ?? randomUUID(),
      requestSha256: canonicalSha256({ body, actor, reason }),
      policy: body,
      policySha256: canonicalSha256(body),
      actor,
      reason,
      now,
    });
  };

  // Bypasses the store to prove the table itself refuses bad rows.
  const rawInsert = (
    body: CapabilityAutonomyPolicyBody,
    options: { application?: string; id?: string; supersedes?: string } = {},
  ) => sql`
    INSERT INTO capability_autonomy_policy_revisions (
      application_id, id, capability, action_type, version, status,
      autonomy_level, max_risk_class, reversible_only,
      max_spend_per_action_micros, effective_from, expires_at, policy,
      policy_sha256, request_id, request_sha256, supersedes_revision_id,
      created_by_kind, created_by, creation_reason, created_at
    ) VALUES (
      ${options.application ?? applicationId}, ${options.id ?? randomUUID()},
      ${body.capability}, ${body.actionType}, 99, 'draft',
      ${body.autonomyLevel}, ${body.maxRiskClass}, ${body.reversibleOnly},
      ${body.maxSpendPerActionMicros}, ${body.effectiveFrom},
      ${body.expiresAt}, ${sql.json(body)}, ${"c".repeat(64)},
      ${randomUUID()}, ${"c".repeat(64)}, ${options.supersedes ?? null},
      'human', 'operator-1', 'raw insert', ${now}
    )
  `;

  const activate = (
    revisionId: string,
    expectedActiveRevisionId: string | null,
    actor: CapabilityAutonomyActor = human,
    requestId: string = randomUUID(),
  ) =>
    store.activate({
      applicationId,
      revisionId,
      expectedActiveRevisionId,
      requestId,
      requestSha256: canonicalSha256({
        revisionId,
        expectedActiveRevisionId,
        actor,
      }),
      actor,
      reason: "operator review",
      now,
    });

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
      VALUES (${companyId}, 'autonomy-company', 'Autonomy Company', 'active')
    `;
    await setup`
      INSERT INTO applications (
        id, company_id, slug, name, status, default_monthly_budget_micros
      ) VALUES
        (${applicationId}, ${companyId}, 'autonomy-app', 'Autonomy App', 'active', 1000000),
        (${otherApplicationId}, ${companyId}, 'autonomy-app-other', 'Autonomy Other', 'active', 1000000)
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
    store = new PostgresCapabilityAutonomyStore(sql);
  });

  afterAll(async () => {
    await sql.end();
    await setup.unsafe(`DROP SCHEMA IF EXISTS ${quote(schema)} CASCADE`);
    await setup.end();
  });

  describe("capability autonomy PostgreSQL integration", () => {
    it("drafts versioned immutable revisions and replays identical requests", async () => {
      const body = policy({ actionType: "replay_post" });
      const requestId = randomUUID();
      const first = await draft(body, { requestId });
      expect(first.replayed).toBe(false);
      expect(first.result.revision).toMatchObject({
        applicationId,
        version: 1,
        status: "draft",
        createdBy: agent,
        policySha256: canonicalSha256(body),
      });
      const replay = await draft(body, { requestId });
      expect(replay).toEqual({ result: first.result, replayed: true });
      // The ledger refuses rewrites; with the guard bypassed, a stored result
      // that no longer satisfies the contract is refused, not republished.
      const tamper = sql`
        UPDATE capability_autonomy_commands
        SET result = jsonb_set(result, '{revision,policy,capability}', '"social.*"')
        WHERE application_id = ${applicationId} AND request_id = ${requestId}
      `;
      await expect(tamper).rejects.toThrow(/append-only/);
      await sql.begin(async (transaction) => {
        await transaction`
          ALTER TABLE capability_autonomy_commands
          DISABLE TRIGGER capability_autonomy_commands_append_only
        `;
        await transaction`
          UPDATE capability_autonomy_commands
          SET result = jsonb_set(result, '{revision,policy,capability}', '"social.*"')
          WHERE application_id = ${applicationId} AND request_id = ${requestId}
        `;
        await transaction`
          ALTER TABLE capability_autonomy_commands
          ENABLE TRIGGER capability_autonomy_commands_append_only
        `;
      });
      await expect(draft(body, { requestId })).rejects.toThrow();

      await expect(
        draft(policy({ actionType: "replay_post", maxRiskClass: 0 }), {
          requestId,
        }),
      ).rejects.toBeInstanceOf(CapabilityAutonomyRequestConflictError);

      const second = await draft(body);
      expect(second.result.revision.version).toBe(2);
      const rows = await sql`
        SELECT count(*)::int AS count FROM capability_autonomy_policy_revisions
        WHERE application_id = ${applicationId} AND action_type = 'replay_post'
      `;
      expect(rows[0]?.count).toBe(2);

      await expect(
        sql`
          UPDATE capability_autonomy_policy_revisions SET max_risk_class = 4,
            policy = jsonb_set(policy, '{maxRiskClass}', '4')
          WHERE application_id = ${applicationId}
            AND id = ${first.result.revision.id}
        `,
      ).rejects.toThrow(/immutable/);
    });

    it("refuses a request id reused for a different command", async () => {
      const requestId = randomUUID();
      const { result } = await draft(policy({ actionType: "reuse_post" }), {
        requestId,
      });
      await expect(
        activate(result.revision.id, null, human, requestId),
      ).rejects.toBeInstanceOf(CapabilityAutonomyRequestConflictError);
    });

    it("isolates applications", async () => {
      const { result } = await draft(policy({ actionType: "isolated_post" }));
      expect(
        await store.getRevision(otherApplicationId, result.revision.id),
      ).toBeNull();
      await expect(
        store.activate({
          applicationId: otherApplicationId,
          revisionId: result.revision.id,
          expectedActiveRevisionId: null,
          requestId: randomUUID(),
          requestSha256: "b".repeat(64),
          actor: human,
          reason: "cross-application attempt",
          now,
        }),
      ).rejects.toBeInstanceOf(CapabilityAutonomyNotFoundError);
      await activate(result.revision.id, null);
      const other = await store.evaluationContext(
        otherApplicationId,
        "social.publish",
        "isolated_post",
      );
      expect(other?.activeRevisions).toEqual([]);
      await expect(
        draft(policy(), {
          application: "20000000-0000-4000-8000-00000000dead",
        }),
      ).rejects.toBeInstanceOf(CapabilityAutonomyNotFoundError);
      // Supersession is written only by activation, never re-pointed.
      const { result: foreign } = await draft(
        policy({ actionType: "isolated_post" }),
        { application: otherApplicationId },
      );
      expect(foreign.revision.version).toBe(1);
      await expect(
        sql`
          UPDATE capability_autonomy_policy_revisions
          SET supersedes_revision_id = ${result.revision.id}
          WHERE application_id = ${otherApplicationId}
            AND id = ${foreign.revision.id}
        `,
      ).rejects.toThrow(/immutable/);
      // Composite foreign keys refuse cross-application supersession.
      await expect(
        rawInsert(policy({ actionType: "isolated_post" }), {
          application: otherApplicationId,
          supersedes: result.revision.id,
        }),
      ).rejects.toThrow(/supersedes_fk/);
    });

    it("refuses self-supersession and invalid effective ranges in the database", async () => {
      const id = randomUUID();
      await expect(
        rawInsert(policy({ actionType: "constraint_post" }), {
          id,
          supersedes: id,
        }),
      ).rejects.toThrow(/no_self_supersession/);
      // The table mirrors the contract's level/authority rules.
      await expect(
        rawInsert({
          ...policy({ actionType: "constraint_post" }),
          reversibleOnly: false,
        }),
      ).rejects.toThrow(/level_authority/);
      await expect(
        rawInsert({
          ...policy({ actionType: "constraint_post" }),
          maxSpendPerActionMicros: MoneyMicrosSchema.parse("1"),
        }),
      ).rejects.toThrow(/level_authority/);
      const body = policy({ actionType: "range_post" });
      await expect(
        sql`
          INSERT INTO capability_autonomy_policy_revisions (
            application_id, id, capability, action_type, version, status,
            autonomy_level, max_risk_class, reversible_only,
            max_spend_per_action_micros, effective_from, expires_at, policy,
            policy_sha256, request_id, request_sha256, created_by_kind,
            created_by, creation_reason, created_at
          ) VALUES (
            ${applicationId}, ${randomUUID()}, 'social.publish', 'range_post', 1,
            'draft', 'low_risk_execute', 1, true, 0, ${body.expiresAt},
            ${body.effectiveFrom},
            ${sql.json({ ...body, effectiveFrom: body.expiresAt, expiresAt: body.effectiveFrom })},
            ${"c".repeat(64)}, ${randomUUID()}, ${"c".repeat(64)}, 'human',
            'operator-1', 'bad range', ${now}
          )
        `,
      ).rejects.toThrow(/effective_range/);
    });

    it("lets only humans increase authority, but anyone downgrade immediately", async () => {
      const actionType = "authority_post";
      const { result: first } = await draft(policy({ actionType }));
      await expect(
        activate(first.revision.id, null, agent),
      ).rejects.toMatchObject({
        constructor: CapabilityAutonomyAuthorityError,
        increases: ["no_active_revision"],
      });
      await expect(
        activate(first.revision.id, null, { kind: "service", id: "worker" }),
      ).rejects.toBeInstanceOf(CapabilityAutonomyAuthorityError);
      const activated = await activate(first.revision.id, null, human);
      expect(activated.result).toMatchObject({
        supersededRevisionId: null,
        authorityIncreases: ["no_active_revision"],
        revision: { status: "active", activatedBy: human },
      });

      const { result: wider } = await draft(
        policy({ actionType, maxRiskClass: 2 }),
      );
      await expect(
        activate(wider.revision.id, first.revision.id, agent),
      ).rejects.toMatchObject({ increases: ["maxRiskClass"] });

      const { result: narrower } = await draft(
        policy({ actionType, autonomyLevel: "draft" }),
      );
      const downgraded = await activate(
        narrower.revision.id,
        first.revision.id,
        agent,
      );
      expect(downgraded.result).toMatchObject({
        supersededRevisionId: first.revision.id,
        authorityIncreases: [],
        revision: {
          status: "active",
          supersedesRevisionId: first.revision.id,
          activatedBy: agent,
        },
      });
      const context = await store.evaluationContext(
        applicationId,
        "social.publish",
        actionType,
      );
      expect(context?.activeRevisions.map((revision) => revision.id)).toEqual([
        narrower.revision.id,
      ]);
      expect(
        await store.getRevision(applicationId, first.revision.id),
      ).toMatchObject({
        status: "retired",
        retiredBy: agent,
      });

      // Retirement takes effect at once for any actor and is recorded.
      const retired = await store.retire({
        applicationId,
        revisionId: narrower.revision.id,
        requestId: randomUUID(),
        requestSha256: "d".repeat(64),
        actor: agent,
        reason: "incident",
        now,
      });
      expect(retired.result).toMatchObject({
        previousStatus: "active",
        revision: { status: "retired", retirementReason: "incident" },
      });
      await expect(
        store.retire({
          applicationId,
          revisionId: narrower.revision.id,
          requestId: randomUUID(),
          requestSha256: "d".repeat(64),
          actor: agent,
          reason: "again",
          now,
        }),
      ).rejects.toMatchObject({ reason: "revision_already_retired" });
      const unused = await draft(policy({ actionType: "unused_post" }));
      const retiredDraft = await store.retire({
        applicationId,
        revisionId: unused.result.revision.id,
        requestId: randomUUID(),
        requestSha256: "e".repeat(64),
        actor: agent,
        reason: "never needed",
        now,
      });
      expect(retiredDraft.result).toMatchObject({
        previousStatus: "draft",
        revision: { status: "retired", activatedAt: null },
      });
      expect(
        (
          await store.evaluationContext(
            applicationId,
            "social.publish",
            actionType,
          )
        )?.activeRevisions,
      ).toEqual([]);
      const history = await store.listRevisions(
        applicationId,
        "social.publish",
        actionType,
        10,
      );
      expect(
        history.map((revision) => [revision.version, revision.status]),
      ).toEqual([
        [3, "retired"],
        [2, "draft"],
        [1, "retired"],
      ]);
    });

    it("refuses stale expectations, reactivation and expired drafts", async () => {
      const actionType = "stale_post";
      const { result: first } = await draft(policy({ actionType }));
      const { result: second } = await draft(policy({ actionType }));
      await activate(first.revision.id, null);
      await expect(activate(second.revision.id, null)).rejects.toMatchObject({
        constructor: CapabilityAutonomyStaleRevisionError,
        currentActiveRevisionId: first.revision.id,
      });
      await expect(
        activate(first.revision.id, first.revision.id),
      ).rejects.toMatchObject({ reason: "revision_not_draft" });
      const { result: lapsed } = await draft(
        policy({
          actionType,
          effectiveFrom: "2026-01-01T00:00:00.000Z",
          expiresAt: now,
        }),
      );
      await expect(
        activate(lapsed.revision.id, first.revision.id),
      ).rejects.toBeInstanceOf(CapabilityAutonomyTransitionError);
    });

    it("leaves exactly one active revision under concurrent activation", async () => {
      const actionType = "race_post";
      const drafts = await Promise.all(
        Array.from({ length: 5 }, () => draft(policy({ actionType }))),
      );
      const outcomes = await Promise.allSettled(
        drafts.map(({ result }) => activate(result.revision.id, null)),
      );
      expect(
        outcomes.filter((outcome) => outcome.status === "fulfilled"),
      ).toHaveLength(1);
      for (const outcome of outcomes)
        if (outcome.status === "rejected")
          expect(outcome.reason).toBeInstanceOf(
            CapabilityAutonomyStaleRevisionError,
          );
      const [row] = await sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM capability_autonomy_policy_revisions
        WHERE application_id = ${applicationId} AND action_type = ${actionType}
          AND status = 'active'
      `;
      expect(row?.count).toBe(1);
      const versions = drafts
        .map(({ result }) => result.revision.version)
        .sort();
      expect(versions).toEqual([1, 2, 3, 4, 5]);
    });

    it("kills a capability immediately for any actor and re-enables only for humans", async () => {
      const capability = "lifecycle.delivery";
      const requestId = randomUUID();
      const kill = {
        applicationId,
        capability,
        killed: true,
        requestId,
        requestSha256: "e".repeat(64),
        actor: agent,
        reason: "complaint spike",
        now,
      };
      const killed = await store.setKill(kill);
      expect(killed.result.control).toMatchObject({
        killed: true,
        actor: agent,
        requestId,
      });
      expect(await store.setKill(kill)).toEqual({
        result: killed.result,
        replayed: true,
      });
      expect(
        await store.evaluationContext(applicationId, capability, "send"),
      ).toMatchObject({
        capabilityKilled: true,
        killControl: killed.result.control,
      });
      expect(
        (await store.evaluationContext(otherApplicationId, capability, "send"))
          ?.capabilityKilled,
      ).toBe(false);

      await expect(
        store.setKill({
          ...kill,
          killed: false,
          requestId: randomUUID(),
          requestSha256: "f".repeat(64),
        }),
      ).rejects.toBeInstanceOf(CapabilityAutonomyAuthorityError);
      const enabled = await store.setKill({
        ...kill,
        killed: false,
        actor: human,
        expectedKillRequestId: killed.result.control.requestId,
        requestId: randomUUID(),
        requestSha256: "f".repeat(64),
        now: "2026-06-01T13:00:00.000Z",
      });
      expect(enabled.result.control).toMatchObject({
        killed: false,
        actor: human,
        createdAt: now,
        updatedAt: "2026-06-01T13:00:00.000Z",
      });
      expect(
        (await store.evaluationContext(applicationId, capability, "send"))
          ?.killControl,
      ).toEqual(enabled.result.control);
    });

    it("holds approved actions while killed without blocking other applications or shutdown-safe work", async () => {
      const actions = new PostgresExternalActionStore(sql);
      const capability = "reliability.dispatch_test";
      const pauseCapability = "reliability.pause_test";
      const propose = (application: string, actionCapability: string) => {
        const request = { operation: actionCapability };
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
          capability: actionCapability,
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
      const setKill = (
        application: string,
        actionCapability: string,
        killed: boolean,
        expectedKillRequestId: string | null = null,
      ) =>
        store.setKill({
          applicationId: application,
          capability: actionCapability,
          killed,
          expectedKillRequestId,
          requestId: randomUUID(),
          requestSha256: canonicalSha256({
            application,
            actionCapability,
            killed,
          }),
          actor: human,
          reason: "dispatch safety test",
          now,
        });

      const held = await propose(applicationId, capability);
      const other = await propose(otherApplicationId, capability);
      const kill = await setKill(applicationId, capability, true);
      const foreignClaim = await actions.claimNextApproved([capability]);
      expect(foreignClaim?.action.id).toBe(other.id);
      expect(await actions.claimNextApproved([capability])).toBeNull();
      expect(
        (await actions.list(applicationId)).find(
          (action) => action.id === held.id,
        ),
      ).toMatchObject({ status: "approved" });

      await setKill(
        applicationId,
        capability,
        false,
        kill.result.control.requestId,
      );
      const resumedClaim = await actions.claimNextApproved([capability]);
      expect(resumedClaim?.action.id).toBe(held.id);
      expect(resumedClaim?.attempt).toBe(1);

      const pause = await propose(applicationId, pauseCapability);
      await setKill(applicationId, pauseCapability, true);
      expect(await actions.claimNextApproved([pauseCapability])).toBeNull();
      expect(
        (
          await actions.claimNextApproved([pauseCapability], 60_000, [
            pauseCapability,
          ])
        )?.action.id,
      ).toBe(pause.id);
    });

    it("reads application controls into the evaluation context", async () => {
      await sql`
        UPDATE application_controls SET external_actions_enabled = false
        WHERE application_id = ${otherApplicationId}
      `;
      expect(
        await store.evaluationContext(
          otherApplicationId,
          "social.publish",
          "x",
        ),
      ).toEqual({
        externalActionsEnabled: false,
        capabilityKilled: false,
        killControl: null,
        activeRevisions: [],
      });
      expect(
        await store.evaluationContext(
          "20000000-0000-4000-8000-00000000dead",
          "social.publish",
          "x",
        ),
      ).toBeNull();
      expect(await store.applicationExists(applicationId)).toBe(true);
    });

    it("fails closed when an application has no controls row", async () => {
      const bare = "20000000-0000-4000-8000-0000000000b0";
      await sql`
        INSERT INTO applications (
          id, company_id, slug, name, status, default_monthly_budget_micros
        ) VALUES (${bare}, ${companyId}, 'autonomy-bare', 'Bare', 'active', 1000000)
      `;
      expect(
        await store.evaluationContext(bare, "social.publish", "x"),
      ).toEqual({
        externalActionsEnabled: false,
        capabilityKilled: false,
        killControl: null,
        activeRevisions: [],
      });
    });

    it("refuses direct revision deletes but cascades application deletion", async () => {
      const doomed = "20000000-0000-4000-8000-0000000000d0";
      await sql`
        INSERT INTO applications (
          id, company_id, slug, name, status, default_monthly_budget_micros
        ) VALUES (${doomed}, ${companyId}, 'autonomy-doomed', 'Doomed', 'active', 1000000)
      `;
      const first = await draft(policy({ actionType: "doomed" }), {
        application: doomed,
      });
      await store.activate({
        applicationId: doomed,
        revisionId: first.result.revision.id,
        expectedActiveRevisionId: null,
        requestId: randomUUID(),
        requestSha256: canonicalSha256({ doomed: 1 }),
        actor: human,
        reason: "operator review",
        now,
      });
      const second = await draft(policy({ actionType: "doomed" }), {
        application: doomed,
      });
      await store.setKill({
        applicationId: doomed,
        capability: "social.publish",
        killed: true,
        requestId: randomUUID(),
        requestSha256: canonicalSha256({ doomed: 2 }),
        actor: agent,
        reason: "incident",
        now,
      });

      await expect(sql`
        DELETE FROM capability_autonomy_policy_revisions
        WHERE application_id = ${doomed} AND id = ${second.result.revision.id}
      `).rejects.toThrow(/immutable/);
      // Deleting the kill row would silently re-enable the capability.
      await expect(sql`
        DELETE FROM capability_autonomy_kill_controls
        WHERE application_id = ${doomed}
      `).rejects.toThrow(/cannot be deleted/);
      await expect(sql`
        UPDATE capability_autonomy_kill_controls
        SET killed = false, actor_kind = 'agent', actor_id = 'sneak'
        WHERE application_id = ${doomed}
      `).rejects.toThrow(/only a human/);
      await expect(sql`
        DELETE FROM capability_autonomy_commands
        WHERE application_id = ${doomed}
      `).rejects.toThrow(/append-only/);
      await expect(sql`
        UPDATE capability_autonomy_policy_revisions
        SET activated_at = ${now}, activated_by = 'x', activated_by_kind = 'human',
          activation_reason = 'sneak'
        WHERE application_id = ${doomed} AND id = ${second.result.revision.id}
      `).rejects.toThrow(/immutable/);
      const firstId = first.result.revision.id;
      await expect(sql`
        UPDATE capability_autonomy_policy_revisions
        SET status = 'retired', retired_at = ${now}, retired_by = 'x',
          retired_by_kind = 'human', retirement_reason = 'r',
          activated_by = 'someone-else'
        WHERE application_id = ${doomed} AND id = ${firstId}
      `).rejects.toThrow(/immutable/);

      // A supersession chain must still cascade in any row order.
      const third = await draft(policy({ actionType: "doomed" }), {
        application: doomed,
      });
      await store.activate({
        applicationId: doomed,
        revisionId: third.result.revision.id,
        expectedActiveRevisionId: firstId,
        requestId: randomUUID(),
        requestSha256: canonicalSha256({ doomed: 3 }),
        actor: human,
        reason: "operator review",
        now,
      });

      await sql`DELETE FROM applications WHERE id = ${doomed}`;
      const [remaining] = await sql<{ count: string }[]>`
        SELECT
          (SELECT count(*) FROM capability_autonomy_policy_revisions WHERE application_id = ${doomed})
          + (SELECT count(*) FROM capability_autonomy_commands WHERE application_id = ${doomed})
          + (SELECT count(*) FROM capability_autonomy_kill_controls WHERE application_id = ${doomed})
          AS count
      `;
      expect(remaining?.count).toBe("0");
    });
  });
}
