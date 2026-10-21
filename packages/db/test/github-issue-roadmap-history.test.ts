import type { Sql } from "postgres";
import {
  githubIssueCreateActionKind,
  githubIssueCreateCapability,
} from "@lantern/contracts";
import {
  buildGitHubIssueContent,
  buildGitHubIssueCreateActionRequest,
  canonicalSha256,
  gitHubIssueCreateRequestSha256,
} from "@lantern/core";
import { describe, expect, it } from "vitest";
import {
  GitHubIssueReceiptStateError,
  PostgresGitHubIssueReceiptStore,
} from "../src/github-issue-receipt-store.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const roadmapItemId = "22222222-2222-4222-8222-222222222222";
const bindingId = "33333333-3333-4333-8333-333333333333";

describe("GitHub issue roadmap receipt history query", () => {
  it("validates scope UUIDs before issuing SQL", async () => {
    const database = controlledSql();
    const store = new PostgresGitHubIssueReceiptStore(database.sql);
    await expect(
      store.listForRoadmapItem("bad", roadmapItemId),
    ).rejects.toBeInstanceOf(GitHubIssueReceiptStateError);
    await expect(
      store.listForRoadmapItem(applicationId, "bad"),
    ).rejects.toBeInstanceOf(GitHubIssueReceiptStateError);
    expect(database.calls).toEqual([]);
  });

  it("binds both scope IDs and uses deterministic newest-first fixed-20 SQL", async () => {
    const database = controlledSql();
    const store = new PostgresGitHubIssueReceiptStore(database.sql);
    await expect(
      store.listForRoadmapItem(applicationId, roadmapItemId),
    ).resolves.toEqual([]);
    expect(database.calls).toHaveLength(1);
    expect(database.calls[0]?.values).toEqual([applicationId, roadmapItemId]);
    expect(database.calls[0]?.text).toContain("receipt.application_id = ?");
    expect(database.calls[0]?.text).toContain("receipt.roadmap_item_id = ?");
    expect(database.calls[0]?.text).not.toContain("effect->>'roadmapItemId'");
    expect(database.calls[0]?.text).toContain(
      "ORDER BY receipt.recorded_at DESC, receipt.action_id DESC",
    );
    expect(database.calls[0]?.text).toContain("LIMIT 20");
    expect(database.calls[0]?.text).not.toContain("SELECT *");
  });

  it("fails closed on a returned receipt whose stored effect links another item", async () => {
    const content = buildGitHubIssueContent({
      applicationId,
      bindingId,
      roadmapItemId,
      title: "History fixture",
      body: "Validated request for a corrupted-link regression.",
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
        readConnectionId: "44444444-4444-4444-8444-444444444444",
        repositoryIdentity: "github://installations/7/repositories/9",
        owner: "frozen-owner",
        name: "frozen-repository",
        baseBranch: "main",
      },
      decision: {
        id: "55555555-5555-4555-8555-555555555555",
        requestSha256: canonicalSha256({ kind: "decision" }),
        citedEvidenceId: "66666666-6666-4666-8666-666666666666",
        policyVersion: "test-v1",
      },
      writeConnection: {
        id: "77777777-7777-4777-8777-777777777777",
        version: 1,
        manifestRevision: "github-issue-write.v1",
        accountIdentity: "github://installations/7/repositories/9",
      },
    });
    const requestSha256 = gitHubIssueCreateRequestSha256(request);
    const response = {
      application_id: applicationId,
      action_id: "88888888-8888-4888-8888-888888888888",
      dispatch_lease_id: "99999999-9999-4999-8999-999999999999",
      request_sha256: requestSha256,
      effect: {
        schemaVersion: "1.0.0",
        applicationId,
        bindingId,
        roadmapItemId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        repositoryIdentity: "github://installations/7/repositories/9",
        requestSha256,
        contentSha256: content.contentSha256,
        issueId: "123",
        issueNumber: 12,
      },
      evidence_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      recorded_at: new Date("2026-10-21T12:00:00.000Z"),
      roadmap_item_id: roadmapItemId,
      binding_id: bindingId,
      company_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      action_company_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      action_type: githubIssueCreateCapability,
      action_request: request,
      action_request_sha256: requestSha256,
    };
    const database = controlledSql([[response]]);
    const store = new PostgresGitHubIssueReceiptStore(database.sql);
    await expect(
      store.listForRoadmapItem(applicationId, roadmapItemId),
    ).rejects.toBeInstanceOf(GitHubIssueReceiptStateError);
    expect(database.calls).toHaveLength(1);
  });
});

function controlledSql(responses: unknown[][] = []) {
  const calls: {
    readonly text: string;
    readonly values: readonly unknown[];
  }[] = [];
  const tag = async (
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<unknown[]> => {
    calls.push({ text: strings.join("?"), values });
    return responses.shift() ?? [];
  };
  return {
    calls,
    sql: tag as unknown as Sql,
  };
}
