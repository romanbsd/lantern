import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  parseCompanyDefinition,
  type Evidence,
  type ExternalAction,
} from "@lantern/company-model";
import {
  ApplicationConfigurationSchema,
  GooglePlayPublicationActionRequestSchema,
  StoreListingContentSchema,
  StoreListingSnapshotInputSchema,
  StoreListingProposalInputSchema,
  googlePlayEditCommitScope,
  googlePlayListingPublicationCapability,
  googlePlayListingWriteScope,
  googlePlayMcpAdapterRevision,
  googlePlayMcpProvider,
  googlePlayMcpPublicationMethods,
  googlePlayPublisherScope,
} from "@lantern/contracts";
import {
  PostgresIntegrationConnectionStore,
  PostgresStoreListingStore,
  canonicalSha256,
  type DatabaseClient,
} from "@lantern/db";
import { GooglePlayMcpListingCollector } from "@lantern/adapters";
import { createGooglePlayPublicationActionAdapter } from "../src/google-play-publication-actions.js";
import { loadApplicationExecutionState } from "../src/application-execution-state.js";
import { databaseUrlForTests } from "../../../test-support/database-url.js";

const url = databaseUrlForTests();
if (!url)
  describe.skip("Play publication drift PostgreSQL path", () => {
    it("requires a disposable integration database", () =>
      expect(url).toBeUndefined());
  });
else {
  const schema = `play_publication_drift_${randomBytes(5).toString("hex")}`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const packageName = "com.example.publication";
  let sql: ReturnType<typeof postgres>;
  let closeDatabase: (() => Promise<void>) | undefined;
  beforeAll(async () => {
    const setup = postgres(url, { max: 1, prepare: false });
    try {
      await setup.unsafe(`CREATE SCHEMA "${schema}"`);
      await setup.unsafe(`SET search_path TO "${schema}",public`);
      await setup`SELECT pg_advisory_lock(724651987)`;
      try {
        const dir = new URL("../../db/migrations/", import.meta.url);
        await setup.unsafe(
          readdirSync(dir)
            .filter((name) => /^\d+.*\.sql$/.test(name))
            .sort()
            .map((name) => readFileSync(new URL(name, dir), "utf8"))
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
    closeDatabase = async () => {
      try {
        await sql.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
      } finally {
        await sql.end();
      }
    };
  });
  afterAll(async () => {
    await closeDatabase?.();
  });

  async function fixture(mode: "base" | "drift" | "target") {
    const applicationId = randomUUID(),
      connectionId = randomUUID(),
      actionId = randomUUID();
    const at = new Date(Date.now() - 60_000).toISOString();
    const configuration = ApplicationConfigurationSchema.parse({
      productSummary: "Publication fixture",
      stores: { googlePlayPackage: packageName },
      packageIdentifiers: { androidPackageName: packageName },
    });
    await sql`INSERT INTO applications (id,company_id,slug,name,status,default_monthly_budget_micros) VALUES (${applicationId},${companyId},${applicationId},'Play fixture','active',1000000)`;
    await sql`INSERT INTO application_controls (application_id,external_actions_enabled,publishing_enabled) VALUES (${applicationId},true,true)`;
    await sql`INSERT INTO application_configurations(application_id,configuration) VALUES (${applicationId},${sql.json(configuration)})`;
    await sql`INSERT INTO integration_connections(id,company_id,application_id,scope,provider,display_name,capabilities,secret_ref,granted_scopes,account_identity,manifest_revision,created_by,enabled,health_status)
      VALUES (${connectionId},${companyId},${applicationId},'application',${googlePlayMcpProvider},'Play',${sql.json([googlePlayListingPublicationCapability])},'FIXTURE_ONLY_KEY',${sql.json([googlePlayPublisherScope, googlePlayListingWriteScope, googlePlayEditCommitScope])},${`applications/${packageName}`},${googlePlayMcpAdapterRevision},'fixture',true,'healthy')`;
    const listings = new PostgresStoreListingStore(sql);
    const content = StoreListingContentSchema.parse({
      defaultLocale: "en-US",
      localizations: [
        {
          locale: "en-US",
          name: "Fixture title",
          shortDescription: "Original short",
          fullDescription: "Unchanged full",
        },
      ],
    });
    const evidenceContent = { kind: "fixture_listing", revision: "base" };
    const evidence = parseCompanyDefinition<Evidence>("Evidence", {
      id: randomUUID(),
      type: "evidence",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: at,
      createdBy: { kind: "service", id: "fixture" },
      traceId: randomUUID(),
      causationId: null,
      correlationId: null,
      provenance: [],
      source: "fixture:listing",
      observedAt: at,
      content: evidenceContent,
      contentSha256: canonicalSha256(evidenceContent),
      confidence: 1,
      sensitivity: "internal",
      artifactId: null,
      expiresAt: null,
    });
    const base = await listings.recordCollectedSnapshot(
      applicationId,
      evidence,
      StoreListingSnapshotInputSchema.parse({
        requestId: randomUUID(),
        platform: "google_play",
        externalAppId: packageName,
        sourceRevision: "fixture-base",
        content,
        sourceUpdatedAt: null,
        collectedAt: at,
        evidenceIds: [evidence.id],
      }),
      "fixture",
    );
    const target = StoreListingContentSchema.parse({
      ...content,
      localizations: [
        { ...content.localizations[0]!, shortDescription: "Approved short" },
      ],
    });
    const proposal = await listings.createProposal(
      applicationId,
      StoreListingProposalInputSchema.parse({
        requestId: randomUUID(),
        platform: "google_play",
        externalAppId: packageName,
        expectedBaseRevisionSha256: base.revisionSha256,
        evidenceIds: [evidence.id],
        opportunityIds: [],
        targetContent: target,
      }),
      "operator",
    );
    const request = GooglePlayPublicationActionRequestSchema.parse({
      connectionId,
      packageName,
      proposal,
      previewDiff: proposal.diff,
    });
    // ExternalActionRuntime owns approval/admission; exercise the actual adapter after that boundary.
    const action = parseCompanyDefinition<ExternalAction>("ExternalAction", {
      id: actionId,
      type: "external_action",
      schemaVersion: "1.0.0",
      companyId,
      applicationId,
      createdAt: at,
      createdBy: { kind: "human", id: "operator" },
      traceId: randomUUID(),
      causationId: proposal.id,
      correlationId: null,
      provenance: [],
      runId: null,
      capability: googlePlayListingPublicationCapability,
      riskClass: 2,
      status: "executing",
      request,
      requestSha256: canonicalSha256(request),
      idempotencyKey: randomUUID(),
      approvalId: randomUUID(),
      providerReference: null,
    });
    let remote = [
      {
        language: "en-US",
        title: "Fixture title",
        shortDescription:
          mode === "target" ? "Approved short" : "Original short",
        fullDescription:
          mode === "drift" ? "Independent change" : "Unchanged full",
      },
    ];
    const callTool = vi.fn(
      async (name: string, input: Readonly<Record<string, unknown>>) => {
        if (name === "edits_insert") return { id: randomUUID() };
        if (name === "edits_listings_list") return { listings: remote };
        if (name === "edits_listings_patch") {
          expect(input).toEqual({
            packageName,
            editId: expect.any(String),
            language: "en-US",
            body: { shortDescription: "Approved short" },
          });
          const body = input.body as Record<string, string>;
          remote = remote.map((item) =>
            item.language === input.language ? { ...item, ...body } : item,
          );
          return {};
        }
        if (["edits_delete", "edits_validate", "edits_commit"].includes(name))
          return {};
        throw new Error("Unexpected fixture MCP method");
      },
    );
    const client = new GooglePlayMcpListingCollector({
      listTools: async () =>
        googlePlayMcpPublicationMethods.map((name) => ({ name })),
      callTool,
    });
    const database = {
      sql,
      db: {} as DatabaseClient["db"],
      close: async () => {},
    };
    const adapter = createGooglePlayPublicationActionAdapter({
      connections: new PostgresIntegrationConnectionStore(sql),
      listings,
      loadApplication: (id) => loadApplicationExecutionState(database, id),
      loadSecret: () => "fixture-not-a-credential",
      publish: ({ proposal, baseSnapshot, packageName }) =>
        client.publishProposal(proposal, packageName, baseSnapshot),
    });
    const execute = () =>
      adapter.execute({
        action,
        idempotencyKey: action.idempotencyKey,
        signal: new AbortController().signal,
      });
    return {
      applicationId,
      actionId,
      base,
      target,
      listings,
      callTool,
      execute,
    };
  }

  it("refuses independently changed provider text without a patch or new evidence/snapshot", async () => {
    const f = await fixture("drift");
    await expect(f.execute()).rejects.toMatchObject({
      code: "google_play_mcp_contract",
      retryable: false,
    });
    expect(f.callTool.mock.calls.map(([name]) => name)).toEqual([
      "edits_insert",
      "edits_listings_list",
      "edits_delete",
    ]);
    expect(await f.listings.listSnapshots(f.applicationId)).toEqual([f.base]);
    const rows = await sql<
      { id: string }[]
    >`SELECT id FROM evidence_records WHERE application_id=${f.applicationId} AND causation_id=${f.actionId}`;
    expect(rows).toHaveLength(0);
  });
  it.each(["base", "target"] as const)(
    "hydrates the scoped base and persists actual adapter %s-state readback",
    async (mode) => {
      const f = await fixture(mode);
      const response = await f.execute();
      expect(response.response).toMatchObject({
        publication: { committed: mode === "base" },
      });
      const patches = f.callTool.mock.calls.filter(
        ([name]) => name === "edits_listings_patch",
      );
      expect(patches).toHaveLength(mode === "base" ? 1 : 0);
      if (mode === "base")
        expect(patches[0]![1].body).toEqual({
          shortDescription: "Approved short",
        });
      expect(
        f.callTool.mock.calls.filter(([name]) => name === "edits_commit"),
      ).toHaveLength(mode === "base" ? 1 : 0);
      const history = await f.listings.listSnapshots(f.applicationId);
      expect(history).toHaveLength(2);
      expect(history.find((item) => item.id === f.base.id)).toEqual(f.base);
      const resulting = history.find((item) => item.id !== f.base.id)!;
      expect(resulting).toMatchObject({ version: 2, content: f.target });
      const rows = await sql<
        { id: string }[]
      >`SELECT id FROM evidence_records WHERE application_id=${f.applicationId} AND causation_id=${f.actionId}`;
      expect(rows.map((row) => row.id)).toEqual(resulting.evidenceIds);
    },
  );
}
