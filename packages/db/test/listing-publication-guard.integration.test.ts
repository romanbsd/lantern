import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres, { type Sql } from "postgres";
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import { growthStageFixture } from "../../../test-support/growth-stage-fixture.js";
import {
  canonicalSha256,
  PostgresExternalActionStore,
  ExternalActionApprovalStateError,
} from "../src/index.js";
import type { ExternalAction } from "@lantern/company-model";
import { googlePlayListingPublicationCapability as capability } from "@lantern/contracts";
const url = databaseUrlForTests();
if (!url)
  describe.skip("Listing publication guard PostgreSQL", () => {
    it("requires explicit test database", () => expect(url).toBeUndefined());
  });
else
  describe("Listing publication guard PostgreSQL", () => {
    const schema = `lantern_listing_guard_${randomBytes(6).toString("hex")}`;
    const sql = postgres(url, { max: 1, prepare: false });
    const concurrent = postgres(url, { max: 1, prepare: false });
    const store = new PostgresExternalActionStore(sql);
    beforeAll(async () => {
      await sql.unsafe(`CREATE SCHEMA "${schema}"`);
      for (const connection of [sql, concurrent])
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
    }, 120_000);
    afterAll(async () => {
      await sql.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
      await Promise.all([
        sql.end({ timeout: 5 }),
        concurrent.end({ timeout: 5 }),
      ]);
    });
    async function fixture() {
      const { review } = growthStageFixture();
      const app = review.applicationId,
        company = review.companyId;
      if (!review.proposal) throw new Error("Missing fixture proposal");
      await sql`INSERT INTO companies(id,slug,name,status) VALUES(${company},${company},'Guard','active')`;
      await sql`INSERT INTO applications(id,company_id,slug,name,status,default_monthly_budget_micros) VALUES(${app},${company},${app},'Guard','active',0)`;
      await sql`INSERT INTO application_controls(application_id,external_actions_enabled,publishing_enabled) VALUES(${app},true,true)`;
      const request = {
        connectionId: review.connectionId!,
        packageName: review.proposal.externalAppId,
        proposal: review.proposal,
        previewDiff: JSON.parse(
          JSON.stringify(review.proposal.diff),
        ) as ExternalAction["request"],
      };
      const [clock] = await sql<
        { at: Date }[]
      >`SELECT now() - interval '1 second' AS at`;
      const action: ExternalAction = {
        id: randomUUID(),
        type: "external_action",
        schemaVersion: "1.0.0",
        companyId: company,
        applicationId: app,
        createdAt: clock!.at.toISOString(),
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
      return { app, company, action, proposal: review.proposal };
    }
    async function measurement(
      f: Awaited<ReturnType<typeof fixture>>,
      own = false,
      field = "storeConversionPlan",
      connection: Sql = sql,
    ) {
      const id = randomUUID(),
        hypothesisId = randomUUID();
      const target = {
        proposalId: own ? f.proposal.id : randomUUID(),
        targetContentSha256: own
          ? f.proposal.targetContentSha256
          : "a".repeat(64),
        externalAppId: f.proposal.externalAppId,
      };
      const binding = {
        requestId: randomUUID(),
        boundAt: "2026-01-01T00:00:00.000Z",
        boundBy: "operator",
      };
      const plan =
        field === "storeConversionPlan"
          ? { binding: { ...binding, publicationTarget: target } }
          : {
              binding,
              publicationTarget: target,
              packageName: f.proposal.externalAppId,
            };
      await connection`INSERT INTO hypotheses(application_id,id,specification) VALUES(${f.app},${hypothesisId},'{}')`;
      await connection`INSERT INTO experiments(application_id,id,hypothesis_id,title,status,specification) VALUES(${f.app},${id},${hypothesisId},'Guard fixture','draft',${connection.json({ [field]: plan })})`;
      return id;
    }
    async function approve(f: Awaited<ReturnType<typeof fixture>>) {
      await store.propose(f.action);
      await store.resolve(f.app, f.action.id, "approved", "operator", null);
    }
    async function held(f: Awaited<ReturnType<typeof fixture>>) {
      expect(await store.claimNextApproved([capability])).toBeNull();
      const saved = await store.get(f.app, f.action.id);
      expect(saved?.status).toBe("approved");
      const [row] = await sql<
        { attempts: number }[]
      >`SELECT execution_attempt_count AS attempts FROM external_actions WHERE application_id=${f.app} AND id=${f.action.id}`;
      expect(row?.attempts).toBe(0);
    }
    it("refuses a different publication during the bound acquisition window without altering its criteria", async () => {
      const f = await fixture();
      const id = await measurement(f);
      const [before] = await sql<
        { specification: unknown }[]
      >`SELECT specification FROM experiments WHERE application_id=${f.app} AND id=${id}`;
      await expect(store.propose(f.action)).rejects.toBeInstanceOf(
        ExternalActionApprovalStateError,
      );
      expect(await store.get(f.app, f.action.id)).toBeNull();
      const [after] = await sql<
        { specification: unknown }[]
      >`SELECT specification FROM experiments WHERE application_id=${f.app} AND id=${id}`;
      expect(after?.specification).toEqual(before?.specification);
    });
    it("rechecks before approval and dispatch, then permits the exact own target after the prior readout completes", async () => {
      const f = await fixture();
      await store.propose(f.action);
      const id = await measurement(f);
      await expect(
        store.resolve(f.app, f.action.id, "approved", "operator", null),
      ).rejects.toBeInstanceOf(ExternalActionApprovalStateError);
      expect((await store.get(f.app, f.action.id))?.status).toBe(
        "pending_approval",
      );
      await sql`UPDATE experiments SET specification=specification || '{"storeConversionReadout":{"status":"completed"}}'::jsonb WHERE application_id=${f.app} AND id=${id}`;
      await store.resolve(f.app, f.action.id, "approved", "operator", null);
      const intent = await measurement(f, false, "listingIntentPlan");
      await held(f);
      await sql`UPDATE experiments SET status='retired' WHERE application_id=${f.app} AND id=${intent}`;
      const claim = await store.claimNextApproved([capability]);
      expect(claim?.action.id).toBe(f.action.id);
      if (claim)
        await store.succeed(claim, { response: {}, providerReference: null });
    });
    it("permits the bound own target and isolates another application with the same package", async () => {
      const other = await fixture();
      await measurement(other);
      const f = await fixture();
      await measurement(f, true);
      await approve(f);
      const claim = await store.claimNextApproved([capability]);
      expect(claim?.action.id).toBe(f.action.id);
      if (claim)
        await store.succeed(claim, { response: {}, providerReference: null });
    });
    it("does not dispatch while a concurrent binder holds the app lock, then sees its committed window", async () => {
      const f = await fixture();
      await approve(f);
      await concurrent.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`${f.app}:listing-measurement`},0))`;
        await measurement(
          f,
          false,
          "storeConversionPlan",
          tx as unknown as Sql,
        );
        await held(f);
      });
      await held(f);
      await sql`UPDATE experiments SET status='retired' WHERE application_id=${f.app}`;
      const claim = await store.claimNextApproved([capability]);
      expect(claim?.action.id).toBe(f.action.id);
      if (claim)
        await store.succeed(claim, { response: {}, providerReference: null });
    });
    it("requires the exact intent binding before approval and a later approval before dispatch", async () => {
      const f = await fixture();
      const id = await measurement(f, true, "listingIntentPlan");
      const content = { experimentId: id, listingProposalId: f.proposal.id };
      await sql`INSERT INTO evidence_records(application_id,id,company_id,source,observed_at,content_sha256,confidence,sensitivity,trace_id,created_by_kind,created_by_id,content)
        VALUES(${f.app},${randomUUID()},${f.company},'growth-mission.prospective-listing-intent.v1',now(),${canonicalSha256(content)},0,'internal',${randomUUID()},'service','fixture',${sql.json(content)})`;
      await sql`UPDATE experiments SET specification=jsonb_set(specification,'{listingIntentPlan,binding}','null') WHERE application_id=${f.app} AND id=${id}`;
      await expect(store.propose(f.action)).rejects.toBeInstanceOf(
        ExternalActionApprovalStateError,
      );
      expect(await store.get(f.app, f.action.id)).toBeNull();
      const binding = {
        requestId: randomUUID(),
        boundAt: "2026-01-01T00:00:00.000Z",
        boundBy: "operator",
      };
      await sql`UPDATE experiments SET specification=jsonb_set(specification,'{listingIntentPlan,binding}',${sql.json(binding)}) WHERE application_id=${f.app} AND id=${id}`;
      await approve(f);
      // A pre-binding approval cannot be repurposed as approval of a later binding.
      await sql`UPDATE experiments SET specification=jsonb_set(specification,'{listingIntentPlan,binding,boundAt}',to_jsonb((now() + interval '1 day')::text)) WHERE application_id=${f.app} AND id=${id}`;
      await held(f);
      await sql`UPDATE experiments SET specification=jsonb_set(specification,'{listingIntentPlan,binding}',${sql.json(binding)}) WHERE application_id=${f.app} AND id=${id}`;
      const claim = await store.claimNextApproved([capability]);
      expect(claim?.action.id).toBe(f.action.id);
      if (claim)
        await store.succeed(claim, { response: {}, providerReference: null });
    });
  });
