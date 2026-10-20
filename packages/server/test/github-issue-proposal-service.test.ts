import { describe, expect, it, vi } from "vitest";
import type { GitHubIssueIntentStore } from "@lantern/db";
import type { AuditRecorder } from "@lantern/observability";
import { GitHubIssueProposalService } from "../src/github-issue-proposal-service.js";

const applicationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const input = {
  requestId: "issue-create-request-001",
  bindingId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  roadmapItemId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  writeConnectionId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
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
    const auditEvents: Array<Record<string, unknown>> = [];
    const audit: AuditRecorder = async (event) => {
      auditEvents.push(event);
    };
    const propose = vi.fn<GitHubIssueIntentStore["propose"]>(
      async (_applicationId, _input, buildAction) =>
        buildAction({
          companyId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
          idempotencyKey: `github-issue:${"e".repeat(64)}`,
          request: { trusted: "store request" },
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
      request: { trusted: "store request" },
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
