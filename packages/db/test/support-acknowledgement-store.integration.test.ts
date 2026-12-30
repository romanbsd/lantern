import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PostgresSupportAcknowledgementStore } from "../src/support-acknowledgement-store.js";
import { PostgresEvidenceStore } from "../src/evidence-store.js";
import { PostgresSupportEventStore } from "../src/support-event-store.js";
import { canonicalSha256 } from "../src/canonical-json.js";
import type { NormalizedSupportEvent } from "@lantern/contracts";
import { seedSupportAcknowledgementFixture } from "./support-acknowledgement-fixture.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("support acknowledgement PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () => {
      expect(databaseUrl).toBeUndefined();
    });
  });
} else {
  const schema = `lantern_support_ack_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const sql = postgres(databaseUrl, {
    max: 3,
    prepare: false,
    connection: { options: `-c search_path=${schema},public` },
  });

  beforeAll(async () => {
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe("SELECT pg_advisory_lock(724651989)");
    const migrations = readdirSync(new URL("../migrations/", import.meta.url))
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort()
      .map((name) =>
        readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"),
      )
      .join("\n");
    try {
      await sql.unsafe(migrations);
    } finally {
      await sql.unsafe("SELECT pg_advisory_unlock(724651989)");
    }
  }, 120_000);

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA IF EXISTS ${quote(schema)} CASCADE`);
    await sql.end();
  });

  type Fixture = Awaited<ReturnType<typeof seedSupportAcknowledgementFixture>>;

  async function anotherConversation(fixture: Fixture) {
    const endpoints = new PostgresSupportEventStore(sql);
    const endpoint = await endpoints.resolveEndpoint(fixture.endpointId);
    if (!endpoint) throw new Error("Test endpoint disappeared");
    const [clock] = await sql<
      { now: Date }[]
    >`SELECT clock_timestamp() - interval '1 second' AS now`;
    const now = clock!.now.toISOString();
    const conversationId = String(
      Number(fixture.candidate.conversationId) + 10_000,
    );
    const messageId = String(Number(fixture.candidate.messageId) + 10_000);
    const normalized: NormalizedSupportEvent = {
      providerEventType: "message_created",
      kind: "message_created",
      direction: "incoming",
      isPrivate: false,
      providerConversationId: conversationId,
      providerMessageId: messageId,
      occurredAt: now,
      providerUpdatedAt: now,
      status: "open",
      priority: "none",
      labels: [],
      text: "Another support question",
      contentState: "redacted",
      redactions: {},
      attachmentCount: 0,
      attachmentTypes: [],
      attachmentBytes: 0,
      untrusted: true,
    };
    const recorded = await endpoints.recordReceipt({
      endpoint,
      traceId: randomUUID(),
      providerDeliveryId: randomUUID(),
      replayFingerprintSha256: randomBytes(32).toString("hex"),
      rawBodySha256: randomBytes(32).toString("hex"),
      providerEventType: "message_created",
      normalizedKind: "message_created",
      providerConversationId: conversationId,
      providerMessageId: messageId,
      occurredAt: now,
      providerUpdatedAt: now,
      receivedAt: now,
      lifecycle: "recorded",
      contentState: "redacted",
      reasonCode: null,
      normalized,
      normalizedContentSha256: canonicalSha256(normalized),
    });
    if (!recorded.evidenceId)
      throw new Error("Test did not retain support evidence");
    return {
      candidate: {
        ...fixture.candidate,
        receiptId: recorded.receiptId,
        evidenceId: recorded.evidenceId,
        conversationId,
        messageId,
        receivedAt: now,
        occurredAt: now,
      },
      context: {
        ...fixture.context,
        conversationId,
        latestMessageId: messageId,
      },
    };
  }

  describe("support acknowledgement PostgreSQL integration", () => {
    it("runs bounded prefiltered candidate selection against the current schema", async () => {
      const store = new PostgresSupportAcknowledgementStore(sql);
      await expect(store.listCandidates(0)).rejects.toThrow(RangeError);
      await expect(store.listCandidates(11)).rejects.toThrow(RangeError);
      await expect(store.listCandidates(10)).resolves.toEqual([]);
    });

    it("enumerates a real retained confidential webhook receipt without exposing source text", async () => {
      const fixture = await seedSupportAcknowledgementFixture(sql);
      const candidates = await new PostgresSupportAcknowledgementStore(
        sql,
      ).listCandidates(10);
      expect(candidates).toContainEqual(fixture.candidate);
      const evidence = await new PostgresEvidenceStore(sql).get(
        fixture.applicationId,
        fixture.evidenceId,
      );
      expect(evidence).toMatchObject({
        sensitivity: "confidential",
        source: "customer_voice:chatwoot_webhook",
      });
      expect(evidence?.content).not.toHaveProperty("rawBody");
      expect(JSON.stringify(candidates)).not.toContain("redacted-email");
    });

    it("excludes paused companies before the candidate limit and refuses their otherwise valid grant", async () => {
      const eligible = await seedSupportAcknowledgementFixture(sql);
      const paused = await seedSupportAcknowledgementFixture(sql);
      await sql`UPDATE companies SET status = 'paused' WHERE id = ${paused.companyId}`;

      const store = new PostgresSupportAcknowledgementStore(sql);
      const candidates = await store.listCandidates(1);
      expect(candidates).toContainEqual(eligible.candidate);
      expect(candidates).not.toContainEqual(paused.candidate);
      await expect(
        store.grant(paused.candidate, paused.context),
      ).rejects.toMatchObject({ reason: "company_inactive" });
      await expect(
        store.authorizeProviderRead(paused.candidate),
      ).rejects.toMatchObject({
        reason: "provider_read_not_authorized",
      });
    });

    it("serializes concurrent duplicate policy grants into one risk-three approval and audit event", async () => {
      const fixture = await seedSupportAcknowledgementFixture(sql, {
        maxAcknowledgementsPerDay: 1,
      });
      const store = new PostgresSupportAcknowledgementStore(sql);
      const [left, right] = await Promise.all([
        store.grant(fixture.candidate, fixture.context),
        store.grant(fixture.candidate, fixture.context),
      ]);
      expect(left?.action).toMatchObject({
        status: "approved",
        riskClass: 3,
        capability: "support.chatwoot.acknowledge",
      });
      expect(right?.action.id).toBe(left?.action.id);
      expect([left?.replayed, right?.replayed].sort()).toEqual([false, true]);
      const approvals = await sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM external_action_approvals
         WHERE application_id = ${fixture.applicationId}
      `;
      const events = await sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM company_events
         WHERE application_id = ${fixture.applicationId}
           AND event_type IN ('external_action.approved', 'support.acknowledgement.approved')
      `;
      expect(approvals[0]?.count).toBe(1);
      expect(events[0]?.count).toBe(2);
      const policy = await sql<{ resolved_by: string; status: string }[]>`
        SELECT resolved_by, status FROM external_action_approvals
         WHERE application_id = ${fixture.applicationId}
      `;
      expect(policy[0]).toEqual({
        resolved_by: "support-acknowledgement-policy",
        status: "approved",
      });
    });

    it("enforces a rolling per-project ceiling under different-conversation races, including failed attempts", async () => {
      const fixture = await seedSupportAcknowledgementFixture(sql, {
        maxAcknowledgementsPerDay: 1,
      });
      const another = await anotherConversation(fixture);
      const store = new PostgresSupportAcknowledgementStore(sql);
      // Prove that this fixture can use distinct sessions, rather than passing
      // the race through a single-connection queue.
      const connections = await Promise.all([sql.reserve(), sql.reserve()]);
      try {
        const pids = await Promise.all(
          connections.map(async (connection) => {
            const [row] = await connection<
              { pid: number }[]
            >`SELECT pg_backend_pid() AS pid`;
            return row!.pid;
          }),
        );
        expect(new Set(pids).size).toBe(2);
      } finally {
        for (const connection of connections) connection.release();
      }
      const results = await Promise.allSettled([
        store.grant(fixture.candidate, fixture.context),
        store.grant(another.candidate, another.context),
      ]);
      const accepted = results.filter(
        (result) => result.status === "fulfilled",
      );
      const refused = results.filter((result) => result.status === "rejected");
      expect(accepted).toHaveLength(1);
      expect(refused).toHaveLength(1);
      expect(refused[0]).toMatchObject({
        reason: { reason: "daily_ceiling_reached" },
      });
      if (accepted[0]?.status !== "fulfilled" || !accepted[0].value)
        throw new Error("Missing winning grant");
      const winner = accepted[0].value.action;
      const loser =
        (winner.request as { conversationId: string }).conversationId ===
        fixture.candidate.conversationId
          ? another
          : fixture;
      await sql`UPDATE external_actions SET status = 'failed' WHERE application_id = ${fixture.applicationId} AND id = ${winner.id}`;
      await expect(
        store.grant(loser.candidate, loser.context),
      ).rejects.toMatchObject({ reason: "daily_ceiling_reached" });
      const independent = await seedSupportAcknowledgementFixture(sql, {
        maxAcknowledgementsPerDay: 1,
        companyId: fixture.companyId,
      });
      expect(independent.applicationId).not.toBe(fixture.applicationId);
      expect(independent.companyId).toBe(fixture.companyId);
      expect(
        (await store.grant(independent.candidate, independent.context))?.action
          .status,
      ).toBe("approved");
      await sql`UPDATE external_actions SET created_at = clock_timestamp() - interval '25 hours' WHERE application_id = ${fixture.applicationId} AND id = ${winner.id}`;
      expect(
        (await store.grant(loser.candidate, loser.context))?.action.status,
      ).toBe("approved");
    });

    it("rolls back proposal, approval and both events together when policy audit persistence fails", async () => {
      const fixture = await seedSupportAcknowledgementFixture(sql);
      await sql.unsafe(`CREATE FUNCTION ${quote(schema)}.reject_ack_policy_event() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.application_id = '${fixture.applicationId}'::uuid
             AND NEW.event_type = 'support.acknowledgement.approved' THEN
            RAISE EXCEPTION 'fixture policy event failure';
          END IF;
          RETURN NEW;
        END $$`);
      await sql.unsafe(`CREATE TRIGGER reject_ack_policy_event BEFORE INSERT ON company_events
        FOR EACH ROW EXECUTE FUNCTION ${quote(schema)}.reject_ack_policy_event()`);
      const store = new PostgresSupportAcknowledgementStore(sql);
      try {
        await expect(
          store.grant(fixture.candidate, fixture.context),
        ).rejects.toThrow("fixture policy event failure");
        const [counts] = await sql<
          { actions: number; approvals: number; events: number }[]
        >`
          SELECT
            (SELECT count(*)::int FROM external_actions WHERE application_id = ${fixture.applicationId}) AS actions,
            (SELECT count(*)::int FROM external_action_approvals WHERE application_id = ${fixture.applicationId}) AS approvals,
            (SELECT count(*)::int FROM company_events WHERE application_id = ${fixture.applicationId}
              AND event_type IN ('external_action.approved', 'support.acknowledgement.approved')) AS events
        `;
        expect(counts).toEqual({ actions: 0, approvals: 0, events: 0 });
      } finally {
        await sql.unsafe(
          "DROP TRIGGER reject_ack_policy_event ON company_events",
        );
        await sql.unsafe(
          `DROP FUNCTION ${quote(schema)}.reject_ack_policy_event()`,
        );
      }
      expect(
        (await store.grant(fixture.candidate, fixture.context))?.action.status,
      ).toBe("approved");
    });

    it.each(["disabled", "private", "unhealthy", "grants", "stale"] as const)(
      "filters a newer %s candidate before LIMIT so another project can progress",
      async (refusal) => {
        const eligible = await seedSupportAcknowledgementFixture(sql);
        const blocked = await seedSupportAcknowledgementFixture(
          sql,
          refusal === "private" ? { isPrivate: true } : {},
        );
        await sql`UPDATE support_event_receipts SET received_at = clock_timestamp() - interval '1 millisecond'
          WHERE application_id = ${blocked.applicationId} AND id = ${blocked.receiptId}`;
        if (refusal === "disabled") {
          await sql`UPDATE application_configurations SET configuration = jsonb_set(configuration, '{supportAutomation,enabled}', 'false') WHERE application_id = ${blocked.applicationId}`;
        } else if (refusal === "private") {
          expect(blocked.candidate.sourceIsPrivate).toBe(true);
        } else if (refusal === "unhealthy") {
          await sql`UPDATE integration_connections SET health_status = 'unavailable' WHERE application_id = ${blocked.applicationId} AND id = ${blocked.connectionId}`;
        } else if (refusal === "grants") {
          await sql`UPDATE integration_connections SET granted_scopes = '[]'::jsonb WHERE application_id = ${blocked.applicationId} AND id = ${blocked.connectionId}`;
        } else {
          await sql`UPDATE support_event_receipts SET occurred_at = clock_timestamp() - interval '6 minutes' WHERE application_id = ${blocked.applicationId} AND id = ${blocked.receiptId}`;
        }
        expect(
          await new PostgresSupportAcknowledgementStore(sql).listCandidates(1),
        ).toEqual([eligible.candidate]);
      },
    );
  });
}
