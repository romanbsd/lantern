import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  ApplicationIdSchema,
  MoneyMicrosSchema,
  ApplicationConfigurationSchema,
} from "@lantern/contracts";
import type { Run } from "@lantern/company-model";
import {
  PostgresApplicationStore,
  PostgresEveRunBindingStore,
  type DatabaseClient,
} from "@lantern/db";
import type { CompanyMemory } from "@lantern/memory";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { registerMarketingCapabilities } from "../src/marketing.js";
import type { AgentCapabilityHandler } from "../src/worker-runtime.js";

const url = databaseUrlForTests();
const describePostgres = url ? describe : describe.skip;

describePostgres(
  "marketing current product context PostgreSQL boundary",
  () => {
    const schema = `marketing_context_${randomBytes(5).toString("hex")}`;
    const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const applicationId = ApplicationIdSchema.parse(randomUUID());
    let sql: ReturnType<typeof postgres>;
    let close: (() => Promise<void>) | undefined;

    beforeAll(async () => {
      if (!url) throw new Error("Disposable integration database required");
      const setup = postgres(url, { max: 1 });
      try {
        await setup.unsafe(`CREATE SCHEMA "${schema}"`);
        await setup.unsafe(`SET search_path TO "${schema}",public`);
        await setup`SELECT pg_advisory_lock(724651987)`;
        try {
          const directory = new URL("../../db/migrations/", import.meta.url);
          await setup.unsafe(
            readdirSync(directory)
              .filter((name) => /^\d+.*\.sql$/.test(name))
              .sort()
              .map((name) => readFileSync(new URL(name, directory), "utf8"))
              .join("\n"),
          );
        } finally {
          await setup`SELECT pg_advisory_unlock(724651987)`;
        }
      } finally {
        await setup.end();
      }
      sql = postgres(url, {
        max: 3,
        prepare: false,
        connection: { search_path: `${schema},public` },
      });
      close = async () => {
        try {
          await sql.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
        } finally {
          await sql.end();
        }
      };
      await sql`INSERT INTO applications (id,company_id,slug,name,status,default_monthly_budget_micros)
      VALUES (${applicationId},${companyId},'context-app','Context app','draft',1000000)`;
      await sql`INSERT INTO application_controls (application_id) VALUES (${applicationId})`;
      await sql`INSERT INTO application_configurations (application_id,configuration)
      VALUES (${applicationId},${sql.json(
        ApplicationConfigurationSchema.parse({
          productSummary: "Initial canonical product summary",
          locale: "en",
          platforms: ["android"],
          stores: { googlePlayPackage: "context.app" },
          analytics: { ga4PropertyId: "must-not-leak" },
          repositories: [
            { kind: "source", url: "https://example.test/private-repository" },
          ],
        }),
      )})`;
      await new PostgresApplicationStore(sql).create(
        {
          slug: "context-other",
          name: "Other context app",
          monthlyLimitMicros: MoneyMicrosSchema.parse("1000000"),
          timezone: "UTC",
          configuration: ApplicationConfigurationSchema.parse({
            productSummary: "Distinct other application's product",
            platforms: ["ios"],
          }),
        },
        "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      );
    });

    afterAll(async () => close?.());

    const baseConfiguration = () =>
      ApplicationConfigurationSchema.parse({
        productSummary: "Initial canonical product summary",
        locale: "en",
        platforms: ["android"],
        stores: { googlePlayPackage: "context.app" },
        analytics: { ga4PropertyId: "must-not-leak" },
        repositories: [
          { kind: "source", url: "https://example.test/private-repository" },
        ],
      });

    beforeEach(async () => {
      await sql`INSERT INTO application_configurations (application_id, configuration)
        VALUES (${applicationId}, ${sql.json(baseConfiguration())})
        ON CONFLICT (application_id) DO UPDATE SET configuration = EXCLUDED.configuration`;
    });

    const createHarness = async () => {
      const handlers = new Map<string, AgentCapabilityHandler>();
      const runtime = {
        register: (capability: string, handler: AgentCapabilityHandler) =>
          handlers.set(capability, handler),
      };
      const sentinel = new Error("stop before result processing");
      const messages: string[] = [];
      const host = {
        invoke: vi.fn(async (input: { message: string }) => {
          messages.push(input.message);
          throw sentinel;
        }),
      };
      registerMarketingCapabilities(
        runtime as never,
        { sql } as DatabaseClient,
        {
          defaultModel: {
            model: "fixture",
            inputMicrosPerMillionTokens: 1n,
            outputMicrosPerMillionTokens: 1n,
          },
          largeModel: {
            model: "fixture-large",
            inputMicrosPerMillionTokens: 1n,
            outputMicrosPerMillionTokens: 1n,
          },
          maxOutputTokens: 100,
        },
        {} as never,
        host as never,
        {} as CompanyMemory,
      );
      const handler = handlers.get("marketing.content");
      if (!handler)
        throw new Error("Expected registered marketing.content handler");
      const applicationStore = new PostgresApplicationStore(sql);
      const otherApplication = (await applicationStore.list()).find(
        (app) => app.slug === "context-other",
      );
      if (!otherApplication) throw new Error("Other app fixture is missing");
      const otherCompanyId = await applicationStore.companyId(
        otherApplication.id,
      );
      if (!otherCompanyId)
        throw new Error("Other app company fixture is missing");
      const run = (
        id: string,
        runApplicationId = applicationId,
        runCompanyId = companyId,
      ): Run => ({
        id,
        type: "run",
        schemaVersion: "1.0.0",
        companyId: runCompanyId,
        applicationId: runApplicationId,
        createdAt: new Date().toISOString(),
        createdBy: { kind: "service", id: "test" },
        traceId: randomUUID(),
        causationId: null,
        correlationId: null,
        provenance: [],
        role: "content-strategist",
        capability: "marketing.content",
        status: "running",
        input: {
          objective: "Prepare a plan",
          productContext: { productSummary: "forged" },
        },
        parentRunId: null,
        completedAt: null,
        startedAt: new Date().toISOString(),
      });
      const invoke = async (
        id: string,
        runApplicationId = applicationId,
        runCompanyId = companyId,
      ) =>
        handler({
          run: run(id, runApplicationId, runCompanyId),
          progress: async () => undefined,
          isCancellationRequested: async () => false,
        });
      return {
        invoke,
        messages,
        host,
        sentinel,
        run,
        otherApplication,
        otherCompanyId,
      };
    };

    it("isolates app context and reloads canonical configuration after correction", async () => {
      const {
        invoke,
        messages,
        host,
        sentinel,
        otherApplication,
        otherCompanyId,
      } = await createHarness();
      await expect(invoke(randomUUID())).rejects.toBe(sentinel);
      const first = JSON.parse(messages[0]!) as {
        task: { productContext: unknown };
        productContext: Record<string, unknown>;
        preparedProductContextSha256: string;
      };
      expect(first.productContext.productSummary).toBe(
        "Initial canonical product summary",
      );
      expect(first.productContext.applicationId).toBe(applicationId);
      expect(first.productContext.companyId).toBe(companyId);
      expect(first.task.productContext).toEqual({ productSummary: "forged" });
      expect(first.preparedProductContextSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(messages[0]).not.toContain("must-not-leak");
      expect(messages[0]).not.toContain("private-repository");

      await new PostgresApplicationStore(sql).updateConfiguration(
        applicationId,
        ApplicationConfigurationSchema.parse({
          productSummary: "Corrected canonical summary",
        }),
      );
      await expect(invoke(randomUUID())).rejects.toBe(sentinel);
      const second = JSON.parse(messages[1]!) as {
        productContext: Record<string, unknown>;
        preparedProductContextSha256: string;
      };
      expect(second.productContext.productSummary).toBe(
        "Corrected canonical summary",
      );
      expect(second.productContext.applicationId).toBe(applicationId);
      expect(second.preparedProductContextSha256).not.toBe(
        first.preparedProductContextSha256,
      );
      expect(host.invoke).toHaveBeenCalledTimes(2);

      await expect(
        invoke(randomUUID(), otherApplication.id, otherCompanyId),
      ).rejects.toBe(sentinel);
      const otherMessage = JSON.parse(messages[2]!) as {
        productContext: Record<string, unknown>;
        task: { productContext: unknown };
      };
      expect(otherMessage.productContext.productSummary).toBe(
        "Distinct other application's product",
      );
      expect(otherMessage.productContext.applicationId).toBe(
        otherApplication.id,
      );
      expect(otherMessage.productContext.applicationId).not.toBe(applicationId);
      expect(otherMessage.task.productContext).toEqual({
        productSummary: "forged",
      });
      expect(messages[2]).not.toContain("Corrected canonical summary");
      expect(host.invoke).toHaveBeenCalledTimes(3);

      await expect(
        invoke(randomUUID(), applicationId, randomUUID()),
      ).rejects.toThrow("scope mismatch");
      expect(host.invoke).toHaveBeenCalledTimes(3);
    });

    it("refuses scope mismatch and invalid, oversized, or missing config before host invocation", async () => {
      const { invoke, host } = await createHarness();
      await expect(
        invoke(randomUUID(), applicationId, randomUUID()),
      ).rejects.toThrow("scope mismatch");
      expect(host.invoke).not.toHaveBeenCalled();

      await sql`UPDATE application_configurations
      SET configuration = '{"productSummary":42}'::jsonb
      WHERE application_id = ${applicationId}`;
      await expect(invoke(randomUUID())).rejects.toThrow();
      expect(host.invoke).not.toHaveBeenCalled();

      await sql`UPDATE application_configurations
      SET configuration = ${sql.json(
        ApplicationConfigurationSchema.parse({
          productSummary: "Oversized configured constraints",
          contentPolicy: {
            forbiddenTopics: Array.from({ length: 100 }, () => "x".repeat(200)),
          },
        }),
      )}
      WHERE application_id = ${applicationId}`;
      await expect(invoke(randomUUID())).rejects.toThrow(
        "exceeds the prompt boundary limit",
      );
      expect(host.invoke).not.toHaveBeenCalled();

      await sql`DELETE FROM application_configurations WHERE application_id = ${applicationId}`;
      await expect(invoke(randomUUID())).rejects.toThrow(
        "configuration is unavailable",
      );
      expect(host.invoke).not.toHaveBeenCalled();
    });

    it("lets existing bindings continue without preparing current product context", async () => {
      const { invoke, messages, host, sentinel, run } = await createHarness();
      const seedBoundRun = async (id: string, requestHash: string) => {
        const boundRun = run(id);
        await sql`INSERT INTO agent_runs (
        id,company_id,application_id,role,capability,status,input,idempotency_key,
        trace_id,requested_by_kind,requested_by_id
      ) VALUES (
        ${boundRun.id},${companyId},${applicationId},${boundRun.role},
        ${boundRun.capability},'running',${sql.json(boundRun.input)},${randomUUID()},
        ${boundRun.traceId},'service','marketing-context-test'
      )`;
        await new PostgresEveRunBindingStore(sql).reserve({
          applicationId,
          runId: id,
          agentId: "content-strategist",
          agentRevision: "fixture-1",
          requestSha256: requestHash,
          modelClass: "default",
          toolGrants: [],
          connectionGrants: [],
        });
      };
      const oversizedBoundRunId = randomUUID();
      await seedBoundRun(oversizedBoundRunId, "a".repeat(64));
      await expect(invoke(oversizedBoundRunId)).rejects.toBe(sentinel);
      expect(host.invoke).toHaveBeenCalledTimes(1);
      expect(JSON.parse(messages[0]!)).not.toHaveProperty("productContext");
      expect(JSON.parse(messages[0]!)).not.toHaveProperty(
        "preparedProductContextSha256",
      );

      await sql`DELETE FROM application_configurations WHERE application_id = ${applicationId}`;
      const missingConfigBoundRunId = randomUUID();
      await seedBoundRun(missingConfigBoundRunId, "b".repeat(64));
      await expect(invoke(missingConfigBoundRunId)).rejects.toBe(sentinel);
      expect(host.invoke).toHaveBeenCalledTimes(2);
      expect(JSON.parse(messages[1]!)).not.toHaveProperty("productContext");
      expect(JSON.parse(messages[1]!)).not.toHaveProperty(
        "preparedProductContextSha256",
      );
    });
  },
);
