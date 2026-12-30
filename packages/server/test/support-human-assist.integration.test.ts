import { ApplicationConfigurationSchema } from "@lantern/contracts";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MoneyMicrosSchema } from "@lantern/contracts";
import {
  PostgresApplicationStore,
  PostgresAuditStore,
  PostgresEvidenceStore,
  PostgresExternalActionStore,
  PostgresIntegrationConnectionStore,
  PostgresSupportEventStore,
  canonicalSha256,
} from "@lantern/db";
import { createAuditRecorder, createLogger } from "@lantern/observability";
import { ExternalActionRuntime } from "@lantern/agent-runtime";
import { createChatwootSupportActionAdapter } from "@lantern/agent-runtime";
import { ExternalActionAdapterRegistry } from "@lantern/agent-runtime";
import { SupportHumanAssistCommandService } from "../src/support-human-assist-command-service.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("Chatwoot human-assist PostgreSQL", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () => {
      expect(databaseUrl).toBeUndefined();
    });
  });
} else {
  const schema = `lantern_assist_${randomBytes(4).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  let sql: ReturnType<typeof postgres>;
  let applicationId = "";
  let otherApplicationId = "";
  let connectionId = "";
  let endpointId = "";
  let evidenceId = "";
  let companyId = "";

  beforeAll(async () => {
    sql = postgres(databaseUrl, { max: 1, prepare: false });
    await sql.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await sql.unsafe(`SET search_path TO ${quote(schema)}, public`);
    const directory = new URL("../../db/migrations/", import.meta.url);
    const source = readdirSync(directory)
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort()
      .map((name) => readFileSync(new URL(name, directory), "utf8"))
      .join("\n");
    await sql.unsafe(source);
    const applications = new PostgresApplicationStore(sql);
    const primary = await applications.create(
      {
        slug: `assist-${randomBytes(3).toString("hex")}`,
        name: "Assist",
        monthlyLimitMicros: MoneyMicrosSchema.parse("1000000"),
        timezone: "UTC",
        configuration: ApplicationConfigurationSchema.parse({
          publicHost: null,
          locale: "en",
          productSummary: "Support assist test",
          analytics: {
            firstPartyAnalyticsId: null,
            ga4PropertyId: null,
            searchConsoleSiteUrl: null,
          },
          contentPolicy: {
            allowedTopics: ["support"],
            forbiddenTopics: ["secrets"],
          },
        }),
      },
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    );
    const other = await applications.create(
      {
        slug: `assist-other-${randomBytes(3).toString("hex")}`,
        name: "Other",
        monthlyLimitMicros: MoneyMicrosSchema.parse("1000000"),
        timezone: "UTC",
        configuration: ApplicationConfigurationSchema.parse({
          publicHost: null,
          locale: "en",
          productSummary: "Other application",
          analytics: {
            firstPartyAnalyticsId: null,
            ga4PropertyId: null,
            searchConsoleSiteUrl: null,
          },
          contentPolicy: {
            allowedTopics: ["support"],
            forbiddenTopics: ["secrets"],
          },
        }),
      },
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    );
    applicationId = primary.id;
    otherApplicationId = other.id;
    const rows = await sql<Array<{ company_id: string }>>`
      SELECT company_id::text FROM applications WHERE id = ${applicationId}
    `;
    companyId = rows[0]?.company_id ?? "";
    await sql`
      UPDATE applications SET status = 'active'
       WHERE id IN (${applicationId}, ${otherApplicationId})
    `;
    await sql`
      UPDATE application_controls SET external_actions_enabled = true
       WHERE application_id IN (${applicationId}, ${otherApplicationId})
    `;
    connectionId = randomUUID();
    await sql`
      INSERT INTO integration_connections (
        id, company_id, application_id, scope, provider, display_name,
        capabilities, secret_ref, granted_scopes, account_identity,
        manifest_revision, created_by, enabled, health_status
      ) VALUES (
        ${connectionId}, ${companyId}, ${applicationId}, 'application',
        'chatwoot', 'Chatwoot',
        ${sql.json(["support.chatwoot.human_assist"])},
        'CHATWOOT_API_TOKEN',
        ${sql.json(["chatwoot.conversations.human_assist"])},
        'https://chatwoot.example.com/api/v1/accounts/42',
        'v1', 'operator-1', true, 'healthy'
      )
    `;
    endpointId = randomUUID();
    await sql`
      INSERT INTO integration_connection_endpoints (
        id, company_id, application_id, connection_id, provider,
        endpoint_kind, external_account_id, external_endpoint_id,
        authentication_scheme, authentication_secret_ref, created_by
      ) VALUES (
        ${endpointId}, ${companyId}, ${applicationId}, ${connectionId},
        'chatwoot', 'support_inbox', '42', '7', 'chatwoot-hmac-sha256-v1',
        'CHATWOOT_WEBHOOK_SECRET', 'operator-1'
      )
    `;
    evidenceId = randomUUID();
    await sql`
      INSERT INTO evidence_records (
        application_id, id, company_id, source, observed_at, content,
        content_sha256, confidence, sensitivity, trace_id,
        created_by_kind, created_by_id
      ) VALUES (
        ${applicationId}, ${evidenceId}, ${companyId}, 'support_test',
        now(), ${sql.json({ kind: "note" })}, ${"b".repeat(64)}, 1,
        'internal', ${evidenceId}, 'human', 'operator-1'
      )
    `;
  });

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${quote(schema)} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  function service(fetchImplementation: typeof fetch) {
    return new SupportHumanAssistCommandService(
      new PostgresApplicationStore(sql),
      new PostgresExternalActionStore(sql),
      createAuditRecorder({
        audit: new PostgresAuditStore(sql),
        logger: createLogger({ service: "test", level: "silent" }),
        service: "lantern-test",
      }),
      new PostgresIntegrationConnectionStore(sql),
      new PostgresSupportEventStore(sql),
      new PostgresEvidenceStore(sql),
      {
        chatwootAllowedHosts: ["chatwoot.example.com"],
        chatwootTimeoutMs: 1_000,
        loadSecret: () => "token",
        fetchImplementation,
      },
    );
  }

  function conversationFetch(mutate?: "ok" | "ambiguous"): typeof fetch {
    return (async (_url: string | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        if (mutate === "ambiguous") {
          throw Object.assign(new Error("aborted"), { name: "AbortError" });
        }
        return new Response(
          JSON.stringify({ id: 12, private: true, conversation_id: 555 }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          id: 555,
          inbox_id: 7,
          status: "open",
          labels: [],
          meta: {},
        }),
        { status: 200 },
      );
    }) as typeof fetch;
  }

  function proposal(key: string, content = "Investigated the crash") {
    return {
      applicationId,
      connectionId,
      endpointId,
      externalConversationId: "555",
      idempotencyKey: key,
      evidenceIds: [evidenceId],
      action: { operation: "private_note" as const, content },
    };
  }

  it("proposes, approves, executes, isolates applications, and reconciles ambiguity", async () => {
    const proposed = await service(conversationFetch()).propose(
      applicationId,
      proposal("human-assist-key-01") as never,
      "operator-1",
    );
    expect(proposed.status).toBe("pending_approval");
    expect(proposed.requestSha256).toBe(canonicalSha256(proposed.request));
    const audits = await sql<Array<{ metadata: { content?: string } }>>`
      SELECT metadata FROM audit_events
       WHERE application_id = ${applicationId}
         AND event_type = 'support.human_assist.proposed'
    `;
    expect(JSON.stringify(audits[0]?.metadata)).not.toContain(
      "Investigated the crash",
    );

    await expect(
      service(conversationFetch()).propose(
        otherApplicationId,
        {
          ...proposal("human-assist-key-02"),
          applicationId: otherApplicationId,
        } as never,
        "operator-1",
      ),
    ).rejects.toThrow(/not found|cannot perform/i);

    await expect(
      service(conversationFetch()).propose(
        applicationId,
        proposal("human-assist-key-01", "A different note") as never,
        "operator-1",
      ),
    ).rejects.toThrow(/idempotency/i);

    const actions = new PostgresExternalActionStore(sql);
    const approved = await actions.resolve(
      applicationId,
      proposed.id,
      "approved",
      "operator-1",
      "reviewed",
    );
    expect(approved.status).toBe("approved");

    const registry = new ExternalActionAdapterRegistry();
    registry.register(
      "support.chatwoot.human_assist",
      createChatwootSupportActionAdapter({
        connections: new PostgresIntegrationConnectionStore(sql),
        endpoints: new PostgresSupportEventStore(sql),
        evidence: new PostgresEvidenceStore(sql),
        loadApplication: async (id) => {
          const rows = await sql<
            Array<{ status: string; external_actions_enabled: boolean }>
          >`
            SELECT app.status, controls.external_actions_enabled
              FROM applications app
              JOIN application_controls controls
                ON controls.application_id = app.id
             WHERE app.id = ${id}
          `;
          const row = rows[0];
          return row
            ? {
                status: row.status,
                externalActionsEnabled: row.external_actions_enabled,
              }
            : null;
        },
        loadSecret: () => "token",
        allowedHosts: ["chatwoot.example.com"],
        timeoutMs: 1_000,
        fetchImplementation: conversationFetch("ok"),
      }),
      { policyAdmission: "approval_only" },
    );
    const runtime = new ExternalActionRuntime(
      actions,
      registry,
      createLogger({ service: "test", level: "silent" }),
      {
        pollIntervalMs: 60_000,
        leaseDurationMs: 60_000,
        executionTimeoutMs: 10_000,
        maxAttempts: 3,
      },
    );
    await vi.waitFor(async () => {
      expect(await runtime.drainAvailable()).toBe(1);
    });
    const succeeded = await sql<
      Array<{ status: string; provider_reference: string }>
    >`
      SELECT status, provider_reference FROM external_actions WHERE id = ${proposed.id}
    `;
    expect(succeeded[0]?.status).toBe("succeeded");
    expect(succeeded[0]?.provider_reference).toMatch(/^[a-f0-9]{64}$/);

    const ambiguousProposal = await service(conversationFetch()).propose(
      applicationId,
      proposal("human-assist-key-03") as never,
      "operator-1",
    );
    await actions.resolve(
      applicationId,
      ambiguousProposal.id,
      "approved",
      "operator-1",
      "reviewed",
    );
    const ambiguousRegistry = new ExternalActionAdapterRegistry();
    ambiguousRegistry.register(
      "support.chatwoot.human_assist",
      createChatwootSupportActionAdapter({
        connections: new PostgresIntegrationConnectionStore(sql),
        endpoints: new PostgresSupportEventStore(sql),
        evidence: new PostgresEvidenceStore(sql),
        loadApplication: async () => ({
          status: "active",
          externalActionsEnabled: true,
        }),
        loadSecret: () => "token",
        allowedHosts: ["chatwoot.example.com"],
        timeoutMs: 1_000,
        fetchImplementation: conversationFetch("ambiguous"),
      }),
      { policyAdmission: "approval_only" },
    );
    const ambiguousRuntime = new ExternalActionRuntime(
      actions,
      ambiguousRegistry,
      createLogger({ service: "test", level: "silent" }),
      {
        pollIntervalMs: 60_000,
        leaseDurationMs: 60_000,
        executionTimeoutMs: 10_000,
        maxAttempts: 3,
      },
    );
    // Claiming is clock-gated and polled in production. A first empty drain
    // must not be mistaken for completion of this approved action.
    await vi.waitFor(async () => {
      expect(await ambiguousRuntime.drainAvailable()).toBe(1);
    });
    const reconciling = await sql<Array<{ status: string }>>`
      SELECT status FROM external_actions WHERE id = ${ambiguousProposal.id}
    `;
    expect(reconciling[0]?.status).toBe("reconciling");
  });
}
