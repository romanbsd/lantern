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
  AsoConnectPublicationActionRequestSchema,
  StoreListingProposalInputSchema,
  StoreListingSnapshotInputSchema,
  asoConnectAccountIdentity,
  asoConnectAdapterRevision,
  asoConnectProvider,
  asoConnectPublicationCapability,
  asoConnectMetadataReadScope,
  asoConnectMetadataWriteScope,
  asoConnectValidationScope,
} from "@lantern/contracts";
import {
  AsoConnectClient,
  AppleStoreListingCollector,
} from "@lantern/adapters";
import {
  canonicalSha256,
  PostgresStoreListingStore,
  PostgresIntegrationConnectionStore,
  type DatabaseClient,
} from "@lantern/db";
import {
  createAsoConnectPublicationActionAdapter,
  registerAsoConnectPublicationActionAdapter,
} from "../src/aso-connect-publication-actions.js";
import { ExternalActionAdapterRegistry } from "../src/external-action-runtime.js";
import { createLogger } from "@lantern/observability";
import { loadApplicationExecutionState } from "../src/application-execution-state.js";
import { databaseUrlForTests } from "../../../test-support/database-url.js";

const url = databaseUrlForTests();
if (!url)
  describe.skip("Apple publication drift PostgreSQL path", () => {
    it("requires disposable PostgreSQL", () => expect(url).toBeUndefined());
  });
else {
  const schema = `apple_publication_${randomBytes(5).toString("hex")}`;
  const companyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    appId = "123456789",
    bundleId = "com.example.apple";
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

  async function fixture(
    mode: "base" | "metadata-drift" | "native-drift" | "identity-drift",
  ) {
    const applicationId = randomUUID(),
      connectionId = randomUUID(),
      actionId = randomUUID();
    const at = new Date(Date.now() - 60_000).toISOString();
    const configuration = ApplicationConfigurationSchema.parse({
      productSummary: "Apple fixture",
      stores: { appleAppId: appId },
      packageIdentifiers: { iosBundleId: bundleId },
    });
    await sql`INSERT INTO applications(id,company_id,slug,name,status,default_monthly_budget_micros) VALUES (${applicationId},${companyId},${applicationId},'Apple fixture','active',1000000)`;
    await sql`INSERT INTO application_controls(application_id,external_actions_enabled,publishing_enabled) VALUES (${applicationId},true,true)`;
    await sql`INSERT INTO application_configurations(application_id,configuration) VALUES (${applicationId},${sql.json(configuration)})`;
    await sql`INSERT INTO integration_connections(id,company_id,application_id,scope,provider,display_name,capabilities,secret_ref,granted_scopes,account_identity,manifest_revision,created_by,enabled,health_status)
      VALUES (${connectionId},${companyId},${applicationId},'application',${asoConnectProvider},'ASO',${sql.json([asoConnectPublicationCapability])},'FIXTURE_ONLY',${sql.json([asoConnectMetadataReadScope, asoConnectMetadataWriteScope, asoConnectValidationScope])},${asoConnectAccountIdentity(bundleId)},${asoConnectAdapterRevision},'fixture',true,'healthy')`;

    let nativeDrift = false;
    const fetchNative: typeof fetch = vi.fn(async (input) => {
      const path = new URL(String(input)).pathname;
      const resource = (
        id: string,
        type: string,
        attributes: Record<string, unknown>,
      ) => ({ id, type, attributes });
      const data: Record<string, unknown> = {
        [`/v1/apps/${appId}`]: resource(appId, "apps", {
          primaryLocale: "en-US",
        }),
        [`/v1/apps/${appId}/appInfos`]: [
          resource("info", "appInfos", {
            appStoreState: "PREPARE_FOR_SUBMISSION",
          }),
        ],
        "/v1/appInfos/info/appInfoLocalizations": [
          resource("info-en", "appInfoLocalizations", {
            locale: "en-US",
            name: "Fixture",
            subtitle: "Journal",
          }),
        ],
        [`/v1/apps/${appId}/appStoreVersions`]: [
          resource("draft", "appStoreVersions", {
            platform: "IOS",
            versionString: "1.0",
            appStoreState: "PREPARE_FOR_SUBMISSION",
          }),
        ],
        "/v1/appStoreVersions/draft/appStoreVersionLocalizations": [
          resource("draft-en", "appStoreVersionLocalizations", {
            locale: "en-US",
            description: nativeDrift
              ? "Changed native description"
              : "Original description",
            keywords: "journal",
            promotionalText: null,
            whatsNew: null,
          }),
        ],
      };
      if (!(path in data))
        throw new Error(`Unexpected native fixture path ${path}`);
      return new Response(JSON.stringify({ data: data[path] }), {
        status: 200,
      });
    });
    const native = new AppleStoreListingCollector(
      { getToken: async () => "fixture-only" },
      1000,
      fetchNative,
    );
    const collected = await native.collect(appId, "IOS");
    const evidenceContent = { kind: "native_fixture_listing" };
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
      source: "fixture:apple",
      observedAt: at,
      content: evidenceContent,
      contentSha256: canonicalSha256(evidenceContent),
      confidence: 1,
      sensitivity: "internal",
      artifactId: null,
      expiresAt: null,
    });
    const listings = new PostgresStoreListingStore(sql);
    const base = await listings.recordCollectedSnapshot(
      applicationId,
      evidence,
      StoreListingSnapshotInputSchema.parse({
        requestId: randomUUID(),
        platform: "apple_app_store",
        externalAppId: appId,
        sourceRevision: collected.sourceRevision,
        sourceUpdatedAt: null,
        collectedAt: at,
        evidenceIds: [evidence.id],
        content: collected.content,
      }),
      "fixture",
    );
    const proposal = await listings.createProposal(
      applicationId,
      StoreListingProposalInputSchema.parse({
        requestId: randomUUID(),
        platform: "apple_app_store",
        externalAppId: appId,
        expectedBaseRevisionSha256: base.revisionSha256,
        evidenceIds: [evidence.id],
        opportunityIds: [],
        targetContent: {
          ...collected.content,
          localizations: [
            {
              ...collected.content.localizations[0]!,
              subtitle: "Approved subtitle",
            },
          ],
        },
      }),
      "operator",
    );
    const request = AsoConnectPublicationActionRequestSchema.parse({
      connectionId,
      bundleId,
      proposal,
      previewDiff: proposal.diff,
    });
    // Starts after ExternalActionRuntime admission; this fixture does not certify an approval lifecycle.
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
      capability: asoConnectPublicationCapability,
      riskClass: 2,
      status: "executing",
      request,
      requestSha256: canonicalSha256(request),
      idempotencyKey: randomUUID(),
      approvalId: randomUUID(),
      providerReference: null,
    });
    let subtitle = "Journal";
    const callTool = vi.fn(
      async (name: string, args: Readonly<Record<string, unknown>>) => {
        if (name === "validate_metadata")
          return {
            valid: true,
            errors: [],
            warnings: [],
            charCounts: {
              title: "7/30",
              subtitle: "17/30",
              keywords: "7/100",
              keywordsRemaining: 93,
            },
            keywordCount: 1,
          };
        if (name === "asc_update_app_info_localization") {
          expect(args).toEqual({
            localizationId: "info-en",
            bundleId,
            source: "lantern",
            subtitle: "Approved subtitle",
          });
          subtitle = "Approved subtitle";
          return { id: "info-en", locale: "en-US" };
        }
        if (name !== "asc_get_current_metadata")
          throw new Error(`Unexpected fixture mutation ${name}`);
        const fields = {
          keywords: "journal",
          description:
            mode === "metadata-drift"
              ? "Independent operator description"
              : "Original description",
          whatsNew: null,
          promotionalText: null,
        };
        return {
          app: { id: appId, bundleId, primaryLocale: "en-US" },
          liveVersion: { id: "live" },
          editableVersion: {
            id: mode === "identity-drift" ? "new-draft" : "draft",
          },
          requestedLocale: "en-US",
          localeStatus: {
            versionLocaleExists: true,
            editableLocaleExists: true,
            appInfoLocaleExists: true,
            existingVersionLocales: ["en-US"],
            existingEditableLocales: ["en-US"],
            existingAppInfoLocales: ["en-US"],
          },
          current: { ...fields, name: "Fixture", subtitle },
          editable: fields,
          localizationIds: {
            appInfoId: "info",
            appInfo: "info-en",
            liveVersion: "live-en",
            editableVersion: "draft-en",
          },
        };
      },
    );
    const client = new AsoConnectClient({
      listTools: async () => [],
      callTool,
    });
    const adapter = createAsoConnectPublicationActionAdapter({
      connections: new PostgresIntegrationConnectionStore(sql),
      listings,
      loadApplication: (id) =>
        loadApplicationExecutionState({ sql } as DatabaseClient, id),
      loadSecret: () => "fixture-only",
      publish: async ({
        proposal: approved,
        baseSnapshot,
        bundleId: bundle,
      }) => {
        nativeDrift = mode === "native-drift";
        const fresh = await native.collect(approved.externalAppId, "IOS");
        return client.publishProposal(
          approved,
          bundle,
          baseSnapshot,
          fresh.providerResultSha256Input,
        );
      },
    });
    return {
      applicationId,
      base,
      action,
      callTool,
      execute: () =>
        adapter.execute({
          action,
          idempotencyKey: action.idempotencyKey,
          signal: new AbortController().signal,
        }),
    };
  }

  describe("Apple immutable approval/base production path", () => {
    it("classifies malformed credentials through the actual registered publisher", async () => {
      const test = await fixture("base");
      const registry = new ExternalActionAdapterRegistry();
      const network = vi
        .spyOn(globalThis, "fetch")
        .mockRejectedValue(new Error("unexpected network"));
      try {
        registerAsoConnectPublicationActionAdapter(
          registry,
          { sql } as DatabaseClient,
          { FIXTURE_ONLY: "not-json" },
          { command: "must-not-spawn", timeoutMs: 1000 },
          createLogger({ service: "aso-credential-test", level: "silent" }),
        );
        const adapter = registry.resolve(asoConnectPublicationCapability)!;
        const error = await adapter
          .execute({
            action: test.action,
            idempotencyKey: test.action.idempotencyKey,
            signal: new AbortController().signal,
          })
          .catch((cause: unknown) => cause);
        expect(error).toMatchObject({
          code: "aso_connect_configuration",
          retryable: false,
          cause: {
            name: "AsoConnectError",
            cause: { name: "AppleStoreCollectorError", kind: "configuration" },
          },
        });
        expect(network).not.toHaveBeenCalled();
      } finally {
        network.mockRestore();
      }
    });
    it.each(["metadata-drift", "native-drift", "identity-drift"] as const)(
      "refuses %s with unchanged immutable history and no writes",
      async (mode) => {
        const test = await fixture(mode);
        await expect(test.execute()).rejects.toMatchObject({
          code: "aso_connect_contract",
          retryable: false,
        });
        expect(
          test.callTool.mock.calls.some(([name]) =>
            name.startsWith("asc_update_"),
          ),
        ).toBe(false);
        const rows = await sql<
          Array<{ count: number }>
        >`SELECT count(*)::int AS count FROM store_listing_snapshots WHERE application_id=${test.applicationId}`;
        expect(rows[0]?.count).toBe(1);
      },
    );
    it("dispatches only the approved subtitle and persists real readback evidence", async () => {
      const test = await fixture("base");
      const result = await test.execute();
      expect(result.response).toMatchObject({
        publication: {
          proposalId: test.action.causationId,
          kind: "metadata_publication",
        },
      });
      expect(
        test.callTool.mock.calls.filter(([name]) =>
          name.startsWith("asc_update_"),
        ),
      ).toHaveLength(1);
      const rows = await sql<
        Array<{ content: { localizations: Array<{ subtitle: string }> } }>
      >`SELECT content FROM store_listing_snapshots WHERE application_id=${test.applicationId} ORDER BY version`;
      expect(rows).toHaveLength(2);
      expect(rows.map((row) => row.content.localizations[0]?.subtitle)).toEqual(
        ["Journal", "Approved subtitle"],
      );
      const evidence = await sql<
        Array<{ count: number }>
      >`SELECT count(*)::int AS count FROM evidence_records WHERE application_id=${test.applicationId} AND causation_id=${test.action.id}`;
      expect(evidence[0]?.count).toBe(1);
    });
  });
}
