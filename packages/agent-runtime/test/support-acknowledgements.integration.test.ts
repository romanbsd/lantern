import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  PostgresExternalActionStore,
  PostgresSupportAcknowledgementStore,
} from "@lantern/db";
import { createLogger } from "@lantern/observability";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { seedSupportAcknowledgementFixture } from "../../db/test/support-acknowledgement-fixture.js";
import { registerChatwootSupportAcknowledgementAdapter } from "../src/chatwoot-support-actions.js";
import {
  ExternalActionAdapterRegistry,
  ExternalActionRuntime,
  type ExternalActionExecutionStore,
} from "../src/external-action-runtime.js";

const databaseUrl = databaseUrlForTests();
const acknowledgement =
  "Thanks for your message. This is an automated acknowledgement.";

if (!databaseUrl) {
  describe.skip("website acknowledgement production dispatch PostgreSQL", () => {
    it("requires the guarded disposable database", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_ack_dispatch_${randomBytes(6).toString("hex")}`;
  const setup = postgres(databaseUrl, { max: 1, prepare: false });
  const sql = postgres(databaseUrl, {
    max: 3,
    prepare: false,
    connection: { search_path: `${schema},public` },
  });
  const logger = createLogger({
    service: "acknowledgement-test",
    level: "silent",
  });
  const actions = new PostgresExternalActionStore(sql);
  const policy = new PostgresSupportAcknowledgementStore(sql);
  type Fixture = Awaited<ReturnType<typeof seedSupportAcknowledgementFixture>>;

  beforeAll(async () => {
    await setup.unsafe(`CREATE SCHEMA "${schema}"`);
    await setup.unsafe(`SET search_path TO "${schema}", public`);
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
    await setup.unsafe("SELECT pg_advisory_lock(724651989)");
    try {
      await setup.unsafe(migrations);
    } finally {
      await setup.unsafe("SELECT pg_advisory_unlock(724651989)");
    }
  }, 120_000);

  afterEach(() => vi.unstubAllGlobals());
  afterAll(async () => {
    await sql.end({ timeout: 5 });
    await setup.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await setup.end({ timeout: 5 });
  });

  function transport(fixture: Fixture, ambiguous = false) {
    const posts: unknown[] = [];
    const fetchMock = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(
          input instanceof Request ? input.url : String(input),
        );
        const { candidate } = fixture;
        if (init?.method === "POST") {
          expect(url.href).toBe(
            `${candidate.accountIdentity}/conversations/${candidate.conversationId}/messages`,
          );
          posts.push(JSON.parse(String(init.body)) as unknown);
          if (ambiguous)
            throw new Error("fixture connection lost after dispatch");
          return Response.json({
            id: 70001,
            conversation_id: Number(candidate.conversationId),
            account_id: Number(candidate.externalAccountId),
            inbox_id: Number(candidate.inboxId),
            private: false,
          });
        }
        if (url.pathname.endsWith(`/inboxes/${candidate.inboxId}`)) {
          return Response.json({
            id: Number(candidate.inboxId),
            channel_type: "Channel::WebWidget",
            continuity_via_email: false,
            greeting_enabled: false,
            working_hours_enabled: false,
            // Real inboxes include unrelated sensitive fields; these must not enter actions/results.
            api_token: "fixture-inbox-admin-secret",
          });
        }
        expect(url.href).toBe(
          `${candidate.accountIdentity}/conversations/${candidate.conversationId}`,
        );
        return Response.json({
          id: Number(candidate.conversationId),
          inbox_id: Number(candidate.inboxId),
          channel: "Channel::WebWidget",
          can_reply: true,
          status: "open",
          labels: [],
          first_reply_created_at: null,
          priority: fixture.context.priority,
          meta: {
            assignee: null,
            assignee_type: null,
            team: null,
            sender: { email: "fixture@example.invalid" },
          },
          messages: [
            {
              id: Number(candidate.messageId),
              message_type: 0,
              private: false,
              content: "untrusted customer text",
            },
          ],
        });
      },
    );
    vi.stubGlobal("fetch", fetchMock);
    return { fetchMock, posts };
  }

  function runtime(afterClaim?: () => Promise<void>) {
    const secretReads = vi.fn();
    const environment = new Proxy<NodeJS.ProcessEnv>(
      { CHATWOOT_API_TOKEN: "fixture-api-token" },
      {
        get(target, key: string) {
          secretReads(key);
          return target[key];
        },
      },
    );
    const registry = new ExternalActionAdapterRegistry();
    registerChatwootSupportAcknowledgementAdapter(
      registry,
      { sql } as never,
      environment,
      { timeoutMs: 1_000, allowedHosts: ["chatwoot.example.com"] },
      logger,
    );
    const execution: ExternalActionExecutionStore = {
      claimNextApproved: async (...args) => {
        const claim = await actions.claimNextApproved(...args);
        if (claim && afterClaim) await afterClaim();
        return claim;
      },
      succeed: actions.succeed.bind(actions),
      retry: actions.retry.bind(actions),
      reconcile: actions.reconcile.bind(actions),
      failExecution: actions.failExecution.bind(actions),
      recoverExpiredLeases: actions.recoverExpiredLeases.bind(actions),
    };
    return {
      registry,
      secretReads,
      worker: new ExternalActionRuntime(execution, registry, logger, {
        pollIntervalMs: 30_000,
        leaseDurationMs: 30_000,
        executionTimeoutMs: 2_000,
        maxAttempts: 3,
      }),
    };
  }

  it("consumes a real policy approval and persists exactly one public acknowledgement", async () => {
    const fixture = await seedSupportAcknowledgementFixture(sql);
    const granted = await policy.grant(fixture.candidate, fixture.context);
    expect(granted?.action.status).toBe("approved");
    const provider = transport(fixture);
    const { worker, registry } = runtime();
    expect(registry.retryAfterExpiredLeaseCapabilities()).toEqual([]);
    expect(registry.shutdownSafeCapabilities()).toEqual([]);
    expect(await worker.drainOnce()).toBe(true);
    expect(provider.posts).toEqual([
      {
        content: acknowledgement,
        message_type: "outgoing",
        private: false,
        content_type: "text",
      },
    ]);
    const result = await actions.get(fixture.applicationId, granted!.action.id);
    expect(result?.status).toBe("succeeded");
    expect(result?.providerReference).toBe(
      `chatwoot:conversation:${fixture.candidate.conversationId}:message:70001`,
    );
    expect(JSON.stringify(result)).not.toContain("fixture-inbox-admin-secret");
    expect(JSON.stringify(result?.request)).not.toContain(
      "untrusted customer text",
    );
    expect(await worker.drainOnce()).toBe(false);
    expect(provider.posts).toHaveLength(1);
  });

  it.each(["controls", "configuration", "endpoint", "source"] as const)(
    "refuses a %s change after claim before reading credentials or sending",
    async (changed) => {
      const fixture = await seedSupportAcknowledgementFixture(sql);
      const granted = await policy.grant(fixture.candidate, fixture.context);
      expect(granted?.action.status).toBe("approved");
      const provider = transport(fixture);
      const { worker, secretReads } = runtime(async () => {
        if (changed === "controls") {
          await sql`UPDATE application_controls SET publishing_enabled = false WHERE application_id = ${fixture.applicationId}`;
        } else if (changed === "configuration") {
          await sql`UPDATE application_configurations SET configuration = jsonb_set(configuration, '{supportAutomation,enabled}', 'false') WHERE application_id = ${fixture.applicationId}`;
        } else if (changed === "endpoint") {
          await sql`UPDATE integration_connection_endpoints SET enabled = false WHERE application_id = ${fixture.applicationId} AND id = ${fixture.endpointId}`;
        } else {
          await sql`UPDATE support_event_receipts
            SET received_at = clock_timestamp() - interval '2 seconds',
                retention_deadline = clock_timestamp() - interval '1 second'
            WHERE application_id = ${fixture.applicationId} AND id = ${fixture.receiptId}`;
        }
      });
      expect(await worker.drainOnce()).toBe(true);
      expect(
        (await actions.get(fixture.applicationId, granted!.action.id))?.status,
      ).toBe("failed");
      expect(secretReads).not.toHaveBeenCalled();
      expect(provider.fetchMock).not.toHaveBeenCalled();
      expect(provider.posts).toEqual([]);
    },
  );

  it("does not accept a human approval as the automatic policy's authority", async () => {
    const fixture = await seedSupportAcknowledgementFixture(sql);
    const granted = await policy.grant(fixture.candidate, fixture.context);
    expect(granted?.action.approvalId).toBeTruthy();
    await sql`UPDATE external_action_approvals SET resolved_by = 'operator-1' WHERE application_id = ${fixture.applicationId} AND id = ${granted!.action.approvalId!}`;
    const provider = transport(fixture);
    const { worker, secretReads } = runtime();
    expect(await worker.drainOnce()).toBe(true);
    expect(
      (await actions.get(fixture.applicationId, granted!.action.id))?.status,
    ).toBe("failed");
    expect(secretReads).not.toHaveBeenCalled();
    expect(provider.fetchMock).not.toHaveBeenCalled();
  });

  it("retains an uncertain dispatched write without replay across worker restart or lease recovery", async () => {
    const fixture = await seedSupportAcknowledgementFixture(sql);
    const granted = await policy.grant(fixture.candidate, fixture.context);
    expect(granted?.action.status).toBe("approved");
    const provider = transport(fixture, true);
    expect(await runtime().worker.drainOnce()).toBe(true);
    expect(
      (await actions.get(fixture.applicationId, granted!.action.id))?.status,
    ).toBe("reconciling");
    expect(provider.posts).toHaveLength(1);
    const restarted = runtime();
    await actions.recoverExpiredLeases(
      restarted.registry.retryAfterExpiredLeaseCapabilities(),
    );
    expect(await restarted.worker.drainOnce()).toBe(false);
    expect(provider.posts).toHaveLength(1);
    expect(
      (await policy.grant(fixture.candidate, fixture.context))?.action.id,
    ).toBe(granted!.action.id);
  });
}
