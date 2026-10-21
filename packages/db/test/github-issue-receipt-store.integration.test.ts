import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import {
  githubIssueCreateActionKind,
  githubIssueCreateAdapterRevision,
  githubIssueCreateCapability,
  repositoryCiEvidenceCollectionCapability,
} from "@lantern/contracts";
import {
  buildGitHubIssueContent,
  buildGitHubIssueCreateActionRequest,
  canonicalSha256,
  gitHubIssueCreateRequestSha256,
} from "@lantern/core";
import { databaseUrlForTests } from "../../../test-support/database-url.js";
import postgres, { type TransactionSql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  GitHubIssueReceiptConflictError,
  PostgresGitHubIssueReceiptStore,
} from "../src/index.js";

const databaseUrl = databaseUrlForTests();

if (!databaseUrl) {
  describe.skip("GitHub issue receipt PostgreSQL integration", () => {
    it("requires LANTERN_INTEGRATION_TESTS=1 and DATABASE_URL", () =>
      expect(databaseUrl).toBeUndefined());
  });
} else {
  const schema = `lantern_github_issue_receipt_${randomBytes(6).toString("hex")}`;
  const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
  const companyId = randomUUID();
  const foreignCompanyId = randomUUID();
  const applicationId = randomUUID();
  const foreignApplicationId = randomUUID();
  const bindingId = randomUUID();
  const readConnectionId = randomUUID();
  const writeConnectionId = randomUUID();
  const roadmapItemId = randomUUID();
  const evidenceId = randomUUID();
  const actionId = randomUUID();
  const approvalId = randomUUID();
  const leaseId = randomUUID();
  const traceId = randomUUID();
  const repositoryIdentity = "github://installations/71/repositories/1801";
  const content = buildGitHubIssueContent({
    applicationId,
    bindingId,
    roadmapItemId,
    title: "Confirmed issue",
    body: "A sanitized fixture body.",
  });
  const request = buildGitHubIssueCreateActionRequest({
    schemaVersion: "1.0.0",
    kind: githubIssueCreateActionKind,
    provider: "github",
    adapterRevision: "github-issue-create.v1",
    applicationId,
    content,
    repository: {
      bindingId,
      version: 1,
      readConnectionId,
      repositoryIdentity,
      owner: "lantern-test",
      name: "receipt-test",
      baseBranch: "main",
    },
    decision: {
      id: randomUUID(),
      requestSha256: canonicalSha256({ decision: "fixture" }),
      citedEvidenceId: evidenceId,
      policyVersion: "fixture-v1",
    },
    writeConnection: {
      id: writeConnectionId,
      version: 1,
      manifestRevision: "github-issue-write.v1",
      accountIdentity: repositoryIdentity,
    },
  });
  const requestSha256 = gitHubIssueCreateRequestSha256(request);
  const effect = {
    schemaVersion: "1.0.0" as const,
    applicationId,
    bindingId,
    roadmapItemId,
    repositoryIdentity,
    requestSha256,
    contentSha256: content.contentSha256,
    issueId: "12345",
    issueNumber: 8,
  };
  let setup: ReturnType<typeof postgres>;
  let sql: ReturnType<typeof postgres>;
  let store: PostgresGitHubIssueReceiptStore;

  beforeAll(async () => {
    setup = postgres(databaseUrl, { max: 1, prepare: false });
    await setup.unsafe(`CREATE SCHEMA ${quote(schema)}`);
    await setup.unsafe(`SET search_path TO ${quote(schema)}, public`);
    await setup.unsafe("SELECT pg_advisory_lock(724651990)");
    try {
      const directory = new URL("../migrations/", import.meta.url);
      const migrations = readdirSync(directory)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort()
        .map((name) => readFileSync(new URL(name, directory), "utf8"))
        .join("\n");
      await setup.unsafe(migrations);
    } finally {
      await setup.unsafe("SELECT pg_advisory_unlock(724651990)");
    }

    await setup`
      INSERT INTO companies (id, slug, name, status) VALUES
        (${companyId}, 'github-receipt-test', 'GitHub receipt test', 'active'),
        (${foreignCompanyId}, 'github-receipt-foreign-test', 'Foreign GitHub receipt test', 'active')
    `;
    await setup`
      INSERT INTO applications
        (id, company_id, slug, name, status, default_monthly_budget_micros)
      VALUES
        (${applicationId}, ${companyId}, 'github-receipt-test', 'Receipt test', 'active', 1000000),
        (${foreignApplicationId}, ${foreignCompanyId}, 'github-receipt-foreign', 'Foreign receipt test', 'active', 1000000)
    `;
    await setup`
      INSERT INTO evidence_records (
        application_id, id, company_id, source, observed_at, content,
        content_sha256, confidence, sensitivity, trace_id,
        created_by_kind, created_by_id
      ) VALUES (
        ${applicationId}, ${evidenceId}, ${companyId}, 'fixture',
        clock_timestamp(), ${setup.json({ kind: "fixture" })},
        ${canonicalSha256({ kind: "fixture" })}, 1, 'internal', ${traceId},
        'service', 'github-issue-receipt-test'
      )
    `;
    await setup`
      INSERT INTO application_controls (
        application_id, external_actions_enabled, publishing_enabled
      ) VALUES (${applicationId}, false, false)
    `;
    await setup`
      INSERT INTO integration_connections (
        id, company_id, application_id, scope, provider, display_name,
        capabilities, secret_ref, granted_scopes, account_identity,
        manifest_revision, enabled, created_by
      ) VALUES
        (${readConnectionId}, ${companyId}, ${applicationId}, 'application',
         'github', 'GitHub read fixture', ${setup.json([repositoryCiEvidenceCollectionCapability])},
         NULL, ${setup.json(["repo:read"])}, ${repositoryIdentity},
         'github@1.0.0', true, 'fixture'),
        (${writeConnectionId}, ${companyId}, ${applicationId}, 'application',
         'github_issue_write', 'GitHub write fixture', ${setup.json([githubIssueCreateCapability])},
         NULL, ${setup.json(["issues:write"])}, ${repositoryIdentity},
         'github-issue-write.v1', true, 'fixture')
    `;
    await setup`
      INSERT INTO repository_bindings (
        id, company_id, application_id, provider, connection_id,
        repository_id, owner, name, allowed_base_branches, allowed_workflows,
        issue_project, capabilities, enabled, repository_identity,
        created_by, updated_by
      ) VALUES (
        ${bindingId}, ${companyId}, ${applicationId}, 'github', ${readConnectionId},
        '1801', 'lantern-test', 'receipt-test', ${setup.json(["main"])},
        ${setup.json([])}, NULL, ${setup.json([repositoryCiEvidenceCollectionCapability])},
        true, ${repositoryIdentity}, 'fixture', 'fixture'
      )
    `;
    await setup`
      INSERT INTO product_roadmap_items (
        application_id, id, request_id, request_sha256, title, problem,
        origin_evidence_id, created_by, created_at
      ) VALUES (
        ${applicationId}, ${roadmapItemId}, ${randomUUID()}, ${canonicalSha256({ roadmapItemId })},
        'Receipt test item', 'Exercise durable confirmed issue evidence',
        ${evidenceId}, 'fixture', clock_timestamp()
      )
    `;
    await setup`
      INSERT INTO external_actions (
        application_id, id, action_type, idempotency_key, request_sha256,
        status, company_id, trace_id, risk_class, request,
        approved_request_sha256
      ) VALUES (
        ${applicationId}, ${actionId}, ${githubIssueCreateCapability},
        ${`receipt-test:${actionId}`}, ${requestSha256}, 'failed',
        ${companyId}, ${traceId}, 3, ${setup.json(request)}, ${requestSha256}
      )
    `;
    await setup`
      INSERT INTO external_action_approvals (
        application_id, id, external_action_id, request_sha256,
        status, resolved_at, resolved_by
      ) VALUES (
        ${applicationId}, ${approvalId}, ${actionId}, ${requestSha256},
        'approved', clock_timestamp(), 'fixture-operator'
      )
    `;
    await setup`
      UPDATE external_actions SET approval_id = ${approvalId}
       WHERE application_id = ${applicationId} AND id = ${actionId}
    `;
    await setup`
      INSERT INTO github_issue_intents (
        application_id, binding_id, roadmap_item_id, marker, active_action_id,
        dispatch_started_at, dispatch_action_id, dispatch_lease_id,
        dispatch_request_sha256
      ) VALUES (
        ${applicationId}, ${bindingId}, ${roadmapItemId}, ${content.marker},
        ${actionId}, clock_timestamp() - interval '1 hour', ${actionId},
        ${leaseId}, ${requestSha256}
      )
    `;
    await setup`
      UPDATE integration_connections SET enabled = false
       WHERE application_id = ${applicationId} AND id = ${writeConnectionId}
    `;
    sql = postgres(databaseUrl, {
      max: 8,
      prepare: false,
      connection: { search_path: `${schema},public` },
    });
    store = new PostgresGitHubIssueReceiptStore(sql);
  }, 120_000);

  async function createReceiptFixture(
    options: {
      readonly fenced?: boolean;
      readonly approvalStatus?: "pending" | "approved" | "rejected";
      readonly approvalDigest?: string;
      readonly approvedRequestDigest?: string | null;
      readonly fenceLeaseId?: string | null;
      readonly fenceRequestDigest?: string | null;
      readonly corruptRequest?: boolean;
      readonly noIntent?: boolean;
    } = {},
  ) {
    const itemId = randomUUID();
    const sourceEvidenceId = randomUUID();
    const newActionId = randomUUID();
    const newApprovalId = randomUUID();
    const newLeaseId = randomUUID();
    const newTraceId = randomUUID();
    const newContent = buildGitHubIssueContent({
      applicationId,
      bindingId,
      roadmapItemId: itemId,
      title: "Independent receipt fixture",
      body: `A fresh scoped fixture for ${itemId}.`,
    });
    const newRequest = buildGitHubIssueCreateActionRequest({
      schemaVersion: request.schemaVersion,
      kind: request.kind,
      provider: request.provider,
      adapterRevision: request.adapterRevision,
      applicationId: request.applicationId,
      content: newContent,
      repository: request.repository,
      decision: {
        ...request.decision,
        id: randomUUID(),
        citedEvidenceId: sourceEvidenceId,
      },
      writeConnection: request.writeConnection,
    });
    const newRequestDigest = gitHubIssueCreateRequestSha256(newRequest);
    const newEffect = {
      schemaVersion: "1.0.0" as const,
      applicationId,
      bindingId,
      roadmapItemId: itemId,
      repositoryIdentity,
      requestSha256: newRequestDigest,
      contentSha256: newContent.contentSha256,
      issueId: "54321",
      issueNumber: 21,
    };
    await sql`
      INSERT INTO evidence_records (
        application_id, id, company_id, source, observed_at, content,
        content_sha256, confidence, sensitivity, trace_id,
        created_by_kind, created_by_id
      ) VALUES (
        ${applicationId}, ${sourceEvidenceId}, ${companyId}, 'fixture',
        clock_timestamp(), ${sql.json({ kind: "receipt-fixture" })},
        ${canonicalSha256({ kind: "receipt-fixture" })}, 1, 'internal', ${newTraceId},
        'service', 'github-issue-receipt-test'
      )
    `;
    await sql`
      INSERT INTO product_roadmap_items (
        application_id, id, request_id, request_sha256, title, problem,
        origin_evidence_id, created_by, created_at
      ) VALUES (
        ${applicationId}, ${itemId}, ${randomUUID()}, ${canonicalSha256({ itemId })},
        'Independent receipt item', 'Exercise one valid precondition at a time',
        ${sourceEvidenceId}, 'fixture', clock_timestamp()
      )
    `;
    await sql`
      INSERT INTO external_actions (
        application_id, id, action_type, idempotency_key, request_sha256,
        status, company_id, trace_id, risk_class, request,
        approved_request_sha256
      ) VALUES (
        ${applicationId}, ${newActionId}, ${githubIssueCreateCapability},
        ${`receipt-fixture:${newActionId}`}, ${newRequestDigest}, 'reconciling',
        ${companyId}, ${newTraceId}, 3, ${sql.json(newRequest)},
        ${options.approvedRequestDigest === undefined ? newRequestDigest : options.approvedRequestDigest}
      )
    `;
    const approvalStatus = options.approvalStatus ?? "approved";
    await sql`
      INSERT INTO external_action_approvals (
        application_id, id, external_action_id, request_sha256,
        status, resolved_at, resolved_by
      ) VALUES (
        ${applicationId}, ${newApprovalId}, ${newActionId},
        ${options.approvalDigest ?? newRequestDigest}, ${approvalStatus},
        ${approvalStatus === "pending" ? null : new Date()},
        ${approvalStatus === "pending" ? null : "fixture-operator"}
      )
    `;
    await sql`
      UPDATE external_actions SET approval_id = ${newApprovalId}
       WHERE application_id = ${applicationId} AND id = ${newActionId}
    `;
    if (!options.noIntent) {
      await sql`
        INSERT INTO github_issue_intents (
          application_id, binding_id, roadmap_item_id, marker, active_action_id,
          dispatch_started_at, dispatch_action_id, dispatch_lease_id,
          dispatch_request_sha256
        ) VALUES (
          ${applicationId}, ${bindingId}, ${itemId}, ${newContent.marker},
          ${newActionId},
          ${options.fenced === false ? null : new Date(Date.now() - 60 * 60 * 1000)},
          ${options.fenced === false ? null : newActionId},
          ${options.fenced === false ? null : (options.fenceLeaseId ?? newLeaseId)},
          ${options.fenced === false ? null : (options.fenceRequestDigest ?? newRequestDigest)}
        )
      `;
    }
    if (options.corruptRequest) {
      await sql`
        UPDATE external_actions SET request = ${sql.json({
          ...newRequest,
          content: { ...newContent, title: "Corrupted after approval" },
        })}
         WHERE application_id = ${applicationId} AND id = ${newActionId}
      `;
    }
    return {
      actionId: newActionId,
      leaseId: newLeaseId,
      sourceEvidenceId,
      traceId: newTraceId,
      request: newRequest,
      effect: newEffect,
      requestSha256: newRequestDigest,
    };
  }

  afterAll(async () => {
    await setup.unsafe(`DROP SCHEMA IF EXISTS ${quote(schema)} CASCADE`);
    await setup.end();
    await sql.end();
  });

  describe("GitHub issue receipt PostgreSQL integration", () => {
    it("records after current control and connection revocation under the permanent fence, then replays the first observation", async () => {
      const guardStateBefore = await readActionFenceApprovalState();
      const concurrent = await Promise.all(
        Array.from({ length: 6 }, () =>
          store.recordConfirmedEffect({
            applicationId: applicationId.toUpperCase(),
            actionId: actionId.toUpperCase(),
            dispatchLeaseId: leaseId.toUpperCase(),
            effect,
          }),
        ),
      );
      expect(new Set(concurrent.map((item) => item.evidenceId)).size).toBe(1);
      expect(new Set(concurrent.map((item) => item.recordedAt)).size).toBe(1);
      const first = concurrent[0]!;
      expect(
        await store.get(applicationId.toUpperCase(), actionId.toUpperCase()),
      ).toEqual(first);
      expect(await store.get(foreignApplicationId, actionId)).toBeNull();

      const counts = await sql<
        Array<{ receipts: number; evidence: number; receipt_events: number }>
      >`
        SELECT
          (SELECT count(*)::integer FROM github_issue_receipts WHERE application_id = ${applicationId} AND action_id = ${actionId}) AS receipts,
          (SELECT count(*)::integer FROM evidence_records WHERE application_id = ${applicationId} AND source = 'github:issue_confirmed_effect') AS evidence,
          (SELECT count(*)::integer FROM company_events WHERE application_id = ${applicationId} AND event_type = 'github_issue.confirmed_effect_recorded') AS receipt_events
      `;
      expect(counts[0]).toEqual({
        receipts: 1,
        evidence: 1,
        receipt_events: 1,
      });

      const receiptRows = await sql<
        Array<{
          application_id: string;
          action_id: string;
          company_id: string;
          binding_id: string;
          roadmap_item_id: string;
          dispatch_lease_id: string;
          request_sha256: string;
          evidence_id: string;
          effect: unknown;
          recorded_at: Date;
        }>
      >`
        SELECT application_id::text, action_id::text, company_id::text,
               binding_id::text, roadmap_item_id::text, dispatch_lease_id::text,
               request_sha256, evidence_id::text, effect, recorded_at
          FROM github_issue_receipts
         WHERE application_id = ${applicationId} AND action_id = ${actionId}
      `;
      expect(receiptRows).toEqual([
        {
          application_id: applicationId,
          action_id: actionId,
          company_id: companyId,
          binding_id: bindingId,
          roadmap_item_id: roadmapItemId,
          dispatch_lease_id: leaseId,
          request_sha256: requestSha256,
          evidence_id: first.evidenceId,
          effect,
          recorded_at: new Date(first.recordedAt),
        },
      ]);

      const evidence = await sql<Array<Record<string, unknown>>>`
        SELECT company_id::text, application_id::text, source, content,
               content_sha256, confidence, sensitivity, artifact_id,
               expires_at, provenance, trace_id::text, causation_id::text,
               correlation_id, created_by_kind, created_by_id, created_at,
               observed_at
          FROM evidence_records WHERE application_id = ${applicationId}
            AND id = ${first.evidenceId}
      `;
      expect(evidence[0]).toMatchObject({
        company_id: companyId,
        application_id: applicationId,
        source: "github:issue_confirmed_effect",
        content: {
          schemaVersion: "1.0.0",
          kind: "github_issue_confirmed_effect",
          actionId,
          dispatchLeaseId: leaseId,
          effect,
        },
        content_sha256: canonicalSha256({
          schemaVersion: "1.0.0",
          kind: "github_issue_confirmed_effect",
          actionId,
          dispatchLeaseId: leaseId,
          effect,
        }),
        confidence: 1,
        sensitivity: "internal",
        artifact_id: null,
        expires_at: null,
        trace_id: traceId,
        causation_id: actionId,
        created_by_kind: "service",
        created_by_id: "github-issue-receipt-store",
      });
      expect(evidence[0]?.provenance).toEqual([
        {
          kind: "tool",
          source: "github",
          observedAt: first.recordedAt,
          contentSha256: requestSha256,
          revision: githubIssueCreateAdapterRevision,
        },
      ]);

      const receiptEvents = await sql<
        Array<{
          company_id: string;
          application_id: string;
          run_id: string | null;
          event_type: string;
          aggregate_type: string;
          aggregate_id: string;
          idempotency_key: string;
          payload: unknown;
          occurred_at: Date;
        }>
      >`
        SELECT company_id::text, application_id::text, run_id::text,
               event_type, aggregate_type, aggregate_id, idempotency_key,
               payload, occurred_at
          FROM company_events
         WHERE company_id = ${companyId}
           AND application_id = ${applicationId}
           AND event_type = 'github_issue.confirmed_effect_recorded'
           AND idempotency_key = ${actionId}
      `;
      expect(receiptEvents).toEqual([
        {
          company_id: companyId,
          application_id: applicationId,
          run_id: null,
          event_type: "github_issue.confirmed_effect_recorded",
          aggregate_type: "external_action",
          aggregate_id: actionId,
          idempotency_key: actionId,
          payload: {
            actionId,
            dispatchLeaseId: leaseId,
            requestSha256,
            effectSha256: canonicalSha256(effect),
            evidenceId: first.evidenceId,
          },
          occurred_at: new Date(first.recordedAt),
        },
      ]);
      expect(
        await store.recordConfirmedEffect({
          applicationId: applicationId.toUpperCase(),
          actionId: actionId.toUpperCase(),
          dispatchLeaseId: leaseId.toUpperCase(),
          effect,
        }),
      ).toEqual(first);
      const replayCounts = await sql<
        Array<{ receipts: number; evidence: number; receipt_events: number }>
      >`
        SELECT
          (SELECT count(*)::integer FROM github_issue_receipts WHERE application_id = ${applicationId} AND action_id = ${actionId}) AS receipts,
          (SELECT count(*)::integer FROM evidence_records WHERE application_id = ${applicationId} AND source = 'github:issue_confirmed_effect') AS evidence,
          (SELECT count(*)::integer FROM company_events WHERE application_id = ${applicationId} AND event_type = 'github_issue.confirmed_effect_recorded') AS receipt_events
      `;
      expect(replayCounts[0]).toEqual({
        receipts: 1,
        evidence: 1,
        receipt_events: 1,
      });

      const connection = await sql<Array<{ enabled: boolean }>>`
        SELECT enabled FROM integration_connections
         WHERE application_id = ${applicationId} AND id = ${writeConnectionId}
      `;
      expect(connection[0]?.enabled).toBe(false);
      const controls = await sql<
        Array<{
          external_actions_enabled: boolean;
          publishing_enabled: boolean;
        }>
      >`
        SELECT external_actions_enabled, publishing_enabled
          FROM application_controls WHERE application_id = ${applicationId}
      `;
      expect(controls[0]).toEqual({
        external_actions_enabled: false,
        publishing_enabled: false,
      });
      const action = await sql<
        Array<{ status: string; execution_lease_id: string | null }>
      >`
        SELECT status, execution_lease_id FROM external_actions
         WHERE application_id = ${applicationId} AND id = ${actionId}
      `;
      expect(action[0]).toEqual({ status: "failed", execution_lease_id: null });
      expect(await readActionFenceApprovalState()).toEqual(guardStateBefore);
      const beforeHistoryRead = await countArtifacts();
      const history = await store.listForRoadmapItem(
        applicationId,
        roadmapItemId,
      );
      expect(history).toEqual([
        {
          applicationId,
          roadmapItemId,
          actionId,
          evidenceId: first.evidenceId,
          issueNumber: effect.issueNumber,
          repositoryOwner: request.repository.owner,
          repositoryName: request.repository.name,
          recordedAt: first.recordedAt,
        },
      ]);
      expect(
        await store.listForRoadmapItem(foreignApplicationId, roadmapItemId),
      ).toEqual([]);
      expect(
        await store.listForRoadmapItem(applicationId, randomUUID()),
      ).toEqual([]);
      expect(await countArtifacts()).toEqual(beforeHistoryRead);
    });

    it("rejects a conflicting issue identity or lease without writing duplicate artifacts", async () => {
      const before = await countArtifacts();
      await expect(
        store.recordConfirmedEffect({
          applicationId,
          actionId,
          dispatchLeaseId: leaseId,
          effect: { ...effect, issueId: "12346" },
        }),
      ).rejects.toBeInstanceOf(GitHubIssueReceiptConflictError);
      await expect(
        store.recordConfirmedEffect({
          applicationId,
          actionId,
          dispatchLeaseId: leaseId,
          effect: { ...effect, issueNumber: effect.issueNumber + 1 },
        }),
      ).rejects.toBeInstanceOf(GitHubIssueReceiptConflictError);
      await expect(
        store.recordConfirmedEffect({
          applicationId,
          actionId,
          dispatchLeaseId: randomUUID(),
          effect,
        }),
      ).rejects.toBeInstanceOf(GitHubIssueReceiptConflictError);
      expect(await countArtifacts()).toEqual(before);
    });

    it("records a valid effect after the dispatch fence timestamp expires while action reconciliation continues", async () => {
      const fixture = await createReceiptFixture();
      const before = await countArtifacts();
      const receipt = await store.recordConfirmedEffect({
        applicationId,
        actionId: fixture.actionId,
        dispatchLeaseId: fixture.leaseId,
        effect: fixture.effect,
      });
      expect(await store.get(applicationId, fixture.actionId)).toEqual(receipt);
      expect(await countArtifacts()).toEqual({
        receipts: before.receipts + 1,
        evidence: before.evidence + 1,
        receipt_events: before.receipt_events + 1,
      });
      const action = await sql<
        Array<{ status: string; execution_lease_id: string | null }>
      >`
        SELECT status, execution_lease_id FROM external_actions
         WHERE application_id = ${applicationId} AND id = ${fixture.actionId}
      `;
      expect(action[0]).toEqual({
        status: "reconciling",
        execution_lease_id: null,
      });
    });

    it("refuses each invalid first observation while its action, approval, and surrounding scope remain valid", async () => {
      const cases = [
        {
          name: "missing dispatch fence",
          options: { fenced: false },
          expectedMessage: "Dispatch fence identity is invalid",
        },
        {
          name: "missing matching intent",
          options: { noIntent: true },
          expectedMessage: "Confirmed GitHub issue fence was not found",
        },
        {
          name: "wrong fence lease",
          options: { fenceLeaseId: randomUUID() },
          expectedMessage: "Dispatch fence identity is invalid",
        },
        {
          name: "wrong fence digest",
          options: {
            fenceRequestDigest: canonicalSha256({ wrong: "request" }),
          },
          expectedMessage: "Dispatch fence identity is invalid",
        },
        {
          name: "pending approval",
          options: { approvalStatus: "pending" as const },
          expectedMessage: "Action approval is invalid",
        },
        {
          name: "wrong approval digest",
          options: { approvalDigest: canonicalSha256({ wrong: "approval" }) },
          expectedMessage: "Action approval is invalid",
        },
        {
          name: "missing approved action digest",
          options: { approvedRequestDigest: null },
          expectedMessage: "Action approval or request identity is invalid",
        },
        {
          name: "corrupt full request",
          options: { corruptRequest: true },
          expectedMessage: "Action request is invalid",
        },
      ];

      for (const testCase of cases) {
        const before = await countsForBothApplications();
        const fixture = await createReceiptFixture(testCase.options);
        await expect(
          store.recordConfirmedEffect({
            applicationId,
            actionId: fixture.actionId,
            dispatchLeaseId: fixture.leaseId,
            effect: fixture.effect,
          }),
        ).rejects.toMatchObject({
          name: "GitHubIssueReceiptStateError",
          message: testCase.expectedMessage,
        });
        expect(await store.get(applicationId, fixture.actionId)).toBeNull();
        expect(await countsForBothApplications()).toEqual(before);
      }

      const beforeMismatch = await countsForBothApplications();
      const fixture = await createReceiptFixture();
      await expect(
        store.recordConfirmedEffect({
          applicationId,
          actionId: fixture.actionId,
          dispatchLeaseId: fixture.leaseId,
          effect: {
            ...fixture.effect,
            contentSha256: canonicalSha256({ changed: "content" }),
          },
        }),
      ).rejects.toMatchObject({
        name: "GitHubIssueReceiptStateError",
        message: "Confirmed effect does not match the approved request",
      });
      expect(await store.get(applicationId, fixture.actionId)).toBeNull();
      expect(await countsForBothApplications()).toEqual(beforeMismatch);
    });

    it("does not allow an action from one company to be receipted in another application", async () => {
      const before = await countsForBothApplications();
      await expect(
        store.recordConfirmedEffect({
          applicationId: foreignApplicationId,
          actionId,
          dispatchLeaseId: leaseId,
          effect,
        }),
      ).rejects.toMatchObject({
        name: "GitHubIssueReceiptStateError",
        message: "Confirmed GitHub issue fence was not found",
      });
      expect(await store.get(foreignApplicationId, actionId)).toBeNull();
      expect(await countsForBothApplications()).toEqual(before);
    });

    it("rejects malformed provenance timestamps and request markers with otherwise valid receipt links", async () => {
      const before = await countsForBothApplications();
      const positiveControlFixture = await createReceiptFixture();
      const positiveControlEvidenceId = randomUUID();
      const [eventCountBefore] = await sql<Array<{ count: number }>>`
        SELECT count(*)::integer AS count FROM company_events
         WHERE application_id = ${applicationId}
      `;
      const intentionalRollback = new Error(
        "rollback direct receipt SQL positive control",
      );
      await expect(
        sql.begin(async (transaction) => {
          const expected = await insertDirectReceipt(
            transaction,
            positiveControlFixture,
            {
              evidenceId: positiveControlEvidenceId,
            },
          );
          const [receiptRows, evidenceRows, eventRows] = await Promise.all([
            transaction<Array<Record<string, unknown>>>`
              SELECT application_id::text, action_id::text, company_id::text,
                     binding_id::text, roadmap_item_id::text, dispatch_lease_id::text,
                     request_sha256, evidence_id::text, effect, recorded_at
                FROM github_issue_receipts
               WHERE application_id = ${applicationId}
                 AND action_id = ${positiveControlFixture.actionId}
            `,
            transaction<Array<Record<string, unknown>>>`
              SELECT application_id::text, id::text, company_id::text, source,
                     observed_at, content, content_sha256, confidence, sensitivity,
                     artifact_id, expires_at, provenance, trace_id::text,
                     causation_id::text, correlation_id::text, created_by_kind,
                     created_by_id, created_at
                FROM evidence_records
               WHERE application_id = ${applicationId}
                 AND id = ${positiveControlEvidenceId}
            `,
            transaction<Array<{ count: number }>>`
              SELECT count(*)::integer AS count FROM company_events
               WHERE application_id = ${applicationId}
            `,
          ]);
          expect(receiptRows).toEqual([
            {
              application_id: applicationId,
              action_id: positiveControlFixture.actionId,
              company_id: companyId,
              binding_id: bindingId,
              roadmap_item_id: positiveControlFixture.effect.roadmapItemId,
              dispatch_lease_id: positiveControlFixture.leaseId,
              request_sha256: positiveControlFixture.requestSha256,
              evidence_id: positiveControlEvidenceId,
              effect: positiveControlFixture.effect,
              recorded_at: expected.recordedAt,
            },
          ]);
          expect(evidenceRows).toEqual([
            {
              application_id: applicationId,
              id: positiveControlEvidenceId,
              company_id: companyId,
              source: "github:issue_confirmed_effect",
              observed_at: expected.recordedAt,
              content: expected.evidenceContent,
              content_sha256: canonicalSha256(expected.evidenceContent),
              confidence: 1,
              sensitivity: "internal",
              artifact_id: null,
              expires_at: null,
              provenance: expected.provenance,
              trace_id: positiveControlFixture.traceId,
              causation_id: positiveControlFixture.actionId,
              correlation_id: null,
              created_by_kind: "service",
              created_by_id: "github-issue-receipt-store",
              created_at: expected.recordedAt,
            },
          ]);
          expect(eventRows[0]?.count).toBe(eventCountBefore?.count);
          throw intentionalRollback;
        }),
      ).rejects.toBe(intentionalRollback);
      await expectNoDirectReceiptArtifacts(
        positiveControlFixture,
        positiveControlEvidenceId,
        positiveControlFixture.request,
      );
      expect(await countsForBothApplications()).toEqual(before);

      const malformedProvenanceFixture = await createReceiptFixture();
      const malformedProvenanceEvidenceId = randomUUID();
      await expect(
        sql.begin((transaction) =>
          insertDirectReceipt(transaction, malformedProvenanceFixture, {
            evidenceId: malformedProvenanceEvidenceId,
            observedAt: "not-a-timestamp",
          }),
        ),
      ).rejects.toMatchObject({ code: "23514" });
      await expectNoDirectReceiptArtifacts(
        malformedProvenanceFixture,
        malformedProvenanceEvidenceId,
        malformedProvenanceFixture.request,
      );
      expect(await countsForBothApplications()).toEqual(before);

      const alteredMarkerFixture = await createReceiptFixture();
      const alteredMarkerEvidenceId = randomUUID();
      await expect(
        sql.begin((transaction) =>
          insertDirectReceipt(transaction, alteredMarkerFixture, {
            evidenceId: alteredMarkerEvidenceId,
            alterActionMarker: true,
          }),
        ),
      ).rejects.toMatchObject({ code: "23514" });
      await expectNoDirectReceiptArtifacts(
        alteredMarkerFixture,
        alteredMarkerEvidenceId,
        alteredMarkerFixture.request,
      );
      expect(await countsForBothApplications()).toEqual(before);
    });

    it("refuses direct receipt update, delete, and truncate", async () => {
      const malformedEffect = Object.fromEntries(
        Object.entries(effect).filter(([key]) => key !== "issueId"),
      );
      const [stored] = await sql<
        Array<{ evidence_id: string; recorded_at: Date }>
      >`
        SELECT evidence_id::text, recorded_at FROM github_issue_receipts
         WHERE application_id = ${applicationId} AND action_id = ${actionId}
      `;
      await expect(
        sql.begin(
          async (transaction) => transaction`
            INSERT INTO github_issue_receipts (
              application_id, action_id, company_id, binding_id, roadmap_item_id,
              dispatch_lease_id, request_sha256, evidence_id, effect, recorded_at
            ) VALUES (
              ${applicationId}, ${actionId}, ${companyId}, ${bindingId},
              ${roadmapItemId}, ${leaseId}, ${requestSha256}, ${stored!.evidence_id},
              ${transaction.json(malformedEffect)}, ${stored!.recorded_at}
            )
          `,
        ),
      ).rejects.toMatchObject({ code: "23514" });
      const scopedFixture = await createReceiptFixture();
      await expect(
        sql.begin(async (transaction) => {
          await transaction.unsafe(
            "ALTER TABLE github_issue_receipts DISABLE TRIGGER github_issue_receipts_guard",
          );
          await transaction`
              INSERT INTO github_issue_receipts (
                application_id, action_id, company_id, binding_id, roadmap_item_id,
                dispatch_lease_id, request_sha256, evidence_id, effect, recorded_at
              ) VALUES (
                ${applicationId}, ${scopedFixture.actionId}, ${foreignCompanyId},
                ${bindingId}, ${scopedFixture.effect.roadmapItemId},
                ${scopedFixture.leaseId}, ${scopedFixture.requestSha256},
                ${scopedFixture.sourceEvidenceId}, ${transaction.json(scopedFixture.effect)},
                ${new Date()}
              )
            `;
        }),
      ).rejects.toMatchObject({ code: "23503" });
      await expect(
        sql.begin(
          async (transaction) => transaction`
            INSERT INTO github_issue_receipts (
              application_id, action_id, company_id, binding_id, roadmap_item_id,
              dispatch_lease_id, request_sha256, evidence_id, effect, recorded_at
            ) VALUES (
              ${applicationId}, ${actionId}, ${companyId}, ${bindingId},
              ${roadmapItemId}, ${randomUUID()}, ${requestSha256}, ${stored!.evidence_id},
              ${transaction.json(effect)}, ${stored!.recorded_at}
            )
          `,
        ),
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        sql.begin(
          async (transaction) => transaction`
        UPDATE github_issue_receipts SET dispatch_lease_id = ${randomUUID()}
         WHERE application_id = ${applicationId} AND action_id = ${actionId}
      `,
        ),
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        sql.begin(
          async (transaction) => transaction`
        DELETE FROM github_issue_receipts
         WHERE application_id = ${applicationId} AND action_id = ${actionId}
      `,
        ),
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        sql.begin(
          async (transaction) => transaction`TRUNCATE github_issue_receipts`,
        ),
      ).rejects.toMatchObject({ code: "23514" });
      expect(await countArtifacts()).toEqual({
        receipts: 2,
        evidence: 2,
        receipt_events: 2,
      });
    });
  });

  async function countArtifacts(scopedApplicationId: string = applicationId) {
    const rows = await sql<
      Array<{ receipts: number; evidence: number; receipt_events: number }>
    >`
      SELECT
        (SELECT count(*)::integer FROM github_issue_receipts WHERE application_id = ${scopedApplicationId}) AS receipts,
        (SELECT count(*)::integer FROM evidence_records WHERE application_id = ${scopedApplicationId} AND source = 'github:issue_confirmed_effect') AS evidence,
        (SELECT count(*)::integer FROM company_events WHERE application_id = ${scopedApplicationId} AND event_type = 'github_issue.confirmed_effect_recorded') AS receipt_events
    `;
    const row = rows[0]!;
    return {
      receipts: row.receipts,
      evidence: row.evidence,
      receipt_events: row.receipt_events,
    };
  }

  async function countsForBothApplications() {
    return {
      primary: await countArtifacts(applicationId),
      foreign: await countArtifacts(foreignApplicationId),
    };
  }

  async function insertDirectReceipt(
    transaction: TransactionSql,
    fixture: Awaited<ReturnType<typeof createReceiptFixture>>,
    options: {
      readonly evidenceId: string;
      readonly observedAt?: string;
      readonly alterActionMarker?: boolean;
    },
  ) {
    const recordedAt = new Date();
    const evidenceContent = {
      schemaVersion: "1.0.0",
      kind: "github_issue_confirmed_effect",
      actionId: fixture.actionId,
      dispatchLeaseId: fixture.leaseId,
      effect: fixture.effect,
    };
    const provenance = [
      {
        kind: "tool",
        source: "github",
        observedAt: options.observedAt ?? recordedAt.toISOString(),
        contentSha256: fixture.requestSha256,
        revision: "github-issue-create.v1",
      },
    ];

    await transaction`
        INSERT INTO evidence_records (
          application_id, id, company_id, source, observed_at, content,
          content_sha256, confidence, sensitivity, artifact_id, expires_at,
          provenance, trace_id, causation_id, correlation_id, created_by_kind,
          created_by_id, created_at
        ) VALUES (
          ${applicationId}, ${options.evidenceId}, ${companyId},
          'github:issue_confirmed_effect', ${recordedAt},
          ${transaction.json(evidenceContent)}, ${canonicalSha256(evidenceContent)},
          1, 'internal', NULL, NULL, ${transaction.json(provenance)},
          ${fixture.traceId}, ${fixture.actionId}, NULL, 'service',
          'github-issue-receipt-store', ${recordedAt}
        )
      `;
    if (options.alterActionMarker) {
      await transaction`
          UPDATE external_actions
             SET request = jsonb_set(
               request, '{content,marker}',
               ${transaction.json("<!-- mismatched Lantern marker -->")}
             )
           WHERE application_id = ${applicationId} AND id = ${fixture.actionId}
      `;
    }
    await transaction`
        INSERT INTO github_issue_receipts (
          application_id, action_id, company_id, binding_id, roadmap_item_id,
          dispatch_lease_id, request_sha256, evidence_id, effect, recorded_at
        ) VALUES (
          ${applicationId}, ${fixture.actionId}, ${companyId}, ${bindingId},
          ${fixture.effect.roadmapItemId}, ${fixture.leaseId},
          ${fixture.requestSha256}, ${options.evidenceId},
          ${transaction.json(fixture.effect)}, ${recordedAt}
        )
      `;
    return {
      evidenceId: options.evidenceId,
      recordedAt,
      evidenceContent,
      provenance,
    };
  }

  async function expectNoDirectReceiptArtifacts(
    fixture: Awaited<ReturnType<typeof createReceiptFixture>>,
    evidenceId: string,
    expectedRequest: unknown,
  ) {
    const [receipts, evidence, action] = await Promise.all([
      sql<Array<{ count: number }>>`
        SELECT count(*)::integer AS count FROM github_issue_receipts
         WHERE application_id = ${applicationId} AND action_id = ${fixture.actionId}
      `,
      sql<Array<{ count: number }>>`
        SELECT count(*)::integer AS count FROM evidence_records
         WHERE application_id = ${applicationId} AND id = ${evidenceId}
      `,
      sql<Array<{ request: unknown }>>`
        SELECT request FROM external_actions
         WHERE application_id = ${applicationId} AND id = ${fixture.actionId}
      `,
    ]);
    expect(receipts[0]?.count).toBe(0);
    expect(evidence[0]?.count).toBe(0);
    expect(action[0]?.request).toEqual(expectedRequest);
  }

  async function readActionFenceApprovalState() {
    const [actionRows, intentRows, approvalRows] = await Promise.all([
      sql<Array<Record<string, unknown>>>`
        SELECT id::text, company_id::text, action_type, idempotency_key,
               request_sha256, approved_request_sha256, status,
               approval_id::text, execution_lease_id::text, request
          FROM external_actions
         WHERE application_id = ${applicationId} AND id = ${actionId}
      `,
      sql<Array<Record<string, unknown>>>`
        SELECT binding_id::text, roadmap_item_id::text, marker,
               active_action_id::text, dispatch_started_at,
               dispatch_action_id::text, dispatch_lease_id::text,
               dispatch_request_sha256
          FROM github_issue_intents
         WHERE application_id = ${applicationId} AND active_action_id = ${actionId}
      `,
      sql<Array<Record<string, unknown>>>`
        SELECT id::text, external_action_id::text, request_sha256, status,
               resolved_at, resolved_by
          FROM external_action_approvals
         WHERE application_id = ${applicationId}
           AND external_action_id = ${actionId}
      `,
    ]);
    return {
      action: actionRows,
      intent: intentRows,
      approval: approvalRows,
    };
  }
}
