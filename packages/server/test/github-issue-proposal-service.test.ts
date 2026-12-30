import {
  ApplicationIdSchema,
  RepositoryBindingIdSchema,
  EvidenceIdSchema,
  RoadmapDecisionIdSchema,
} from "@lantern/contracts";
import {
  buildGitHubIssueContent,
  buildGitHubIssueCreateActionRequest,
} from "@lantern/core";
import {
  RoadmapItemIdSchema,
  IntegrationConnectionIdSchema,
} from "@lantern/contracts";
import { describe, expect, it, vi } from "vitest";
import type { GitHubIssueIntentStore } from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { GitHubIssueProposalService } from "../src/github-issue-proposal-service.js";

const applicationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const input = {
  requestId: "issue-create-request-001",
  bindingId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  roadmapItemId: RoadmapItemIdSchema.parse(
    "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  ),
  writeConnectionId: IntegrationConnectionIdSchema.parse(
    "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
  ),
  baseBranch: "release/next",
  title: "Create a focused issue",
  body: "Describe the requested change and its acceptance criteria.",
};

describe("GitHubIssueProposalService", () => {
  it("builds from the store's trusted context and audits metadata after success", async () => {
    const uppercaseInput = {
      ...input,
      bindingId: input.bindingId.toUpperCase(),
      roadmapItemId: input.roadmapItemId.toUpperCase(),
    };
    const trustedRequest = buildGitHubIssueCreateActionRequest({
      schemaVersion: "1.0.0",
      kind: "github_issue_create",
      provider: "github",
      adapterRevision: "github-issue-create.v1",
      applicationId: ApplicationIdSchema.parse(applicationId),
      content: buildGitHubIssueContent({
        applicationId,
        bindingId: input.bindingId,
        roadmapItemId: input.roadmapItemId,
        title: "Store-approved title",
        body: input.body,
      }),
      repository: {
        bindingId: RepositoryBindingIdSchema.parse(input.bindingId),
        version: 1,
        readConnectionId: IntegrationConnectionIdSchema.parse(
          "11111111-1111-4111-8111-111111111111",
        ),
        repositoryIdentity: "github://installations/920/repositories/1801",
        owner: "lantern-test",
        name: "issue-server",
        baseBranch: input.baseBranch,
      },
      decision: {
        id: RoadmapDecisionIdSchema.parse(
          "22222222-2222-4222-8222-222222222222",
        ),
        requestSha256: "1".repeat(64),
        citedEvidenceId: EvidenceIdSchema.parse(
          "33333333-3333-4333-8333-333333333333",
        ),
        policyVersion: "1.0.0",
      },
      writeConnection: {
        id: input.writeConnectionId,
        version: 1,
        manifestRevision: "github-issue-write.v1",
        accountIdentity: "github://installations/920/repositories/1801",
      },
    });
    const auditEvents: Array<Record<string, unknown>> = [];
    const audit: AuditRecorder = async (event) => {
      auditEvents.push(event);
    };
    const propose = vi.fn<GitHubIssueIntentStore["propose"]>(
      async (_applicationId, _input, buildAction) =>
        buildAction({
          companyId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
          idempotencyKey: `github-issue:${"e".repeat(64)}`,
          request: trustedRequest,
          requestSha256: "f".repeat(64),
          createdAt: "2026-10-20T00:00:00.000Z",
        }),
    );
    const intents: GitHubIssueIntentStore = { propose };
    const service = new GitHubIssueProposalService(intents, audit);

    const action = await service.propose(
      applicationId.toUpperCase(),
      uppercaseInput,
      "operator:17",
    );

    expect(propose).toHaveBeenCalledTimes(1);
    expect(propose).toHaveBeenCalledWith(
      applicationId,
      uppercaseInput,
      expect.any(Function),
    );
    expect(action).toMatchObject({
      applicationId,
      companyId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      createdAt: "2026-10-20T00:00:00.000Z",
      createdBy: { kind: "human", id: "operator:17" },
      idempotencyKey: `github-issue:${"e".repeat(64)}`,
      provenance: [
        {
          contentSha256: "f".repeat(64),
          kind: "human",
          observedAt: "2026-10-20T00:00:00.000Z",
          revision: "github-issue-create.v1",
          source: "operator-api",
        },
      ],
      request: trustedRequest,
      requestSha256: "f".repeat(64),
      riskClass: 3,
      runId: null,
      status: "pending_approval",
    });
    expect(action.approvalId).toMatch(/^[0-9a-f-]{36}$/);
    expect(action.traceId).toMatch(/^[0-9a-f-]{36}$/);
    expect(auditEvents).toEqual([
      {
        eventType: "github_issue.proposed",
        message: "GitHub issue proposal recorded",
        applicationId,
        companyId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        actor: { kind: "human", id: "operator:17" },
        metadata: {
          actionId: action.id,
          approvalId: action.approvalId,
          bindingId: input.bindingId,
          capability: "repository.issue.create.github",
          idempotencyKey: action.idempotencyKey,
          itemId: input.roadmapItemId,
          requestSha256: "f".repeat(64),
          requestId: input.requestId,
        },
      },
    ]);
  });

  it("leaves admission refusals intact and emits no successful audit", async () => {
    const refusal = new Error("admission detail must remain internal");
    const audit = vi.fn(async () => undefined);
    const intents = {
      propose: vi.fn(async () => {
        throw refusal;
      }),
    } as unknown as GitHubIssueIntentStore;
    const service = new GitHubIssueProposalService(intents, audit);

    await expect(
      service.propose(applicationId, input, "operator:17"),
    ).rejects.toBe(refusal);
    expect(audit).not.toHaveBeenCalled();
  });
});
