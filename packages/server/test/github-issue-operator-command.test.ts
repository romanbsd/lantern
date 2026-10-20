import { describe, expect, it, vi } from "vitest";
import { OperatorCommandService } from "../src/operator-command-service.js";
import type { OperatorCommandServices } from "../src/operator-command-service.js";

const command = {
  type: "github_issue_create.propose",
  applicationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  input: {
    requestId: "issue-create-request-001",
    bindingId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    roadmapItemId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    writeConnectionId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    baseBranch: "release/next",
    title: "Create a focused issue",
    body: "Describe the requested change and its acceptance criteria.",
  },
} as const;

const minimalServices = (githubIssueProposals?: {
  propose: ReturnType<typeof vi.fn>;
}) =>
  ({
    githubIssueProposals,
  }) as unknown as OperatorCommandServices;

describe("GitHub issue operator command", () => {
  it("relays through the configured proposal service with only the authenticated actor", async () => {
    const proposed = { id: "action-id" };
    const propose = vi.fn(async () => proposed);
    const commands = new OperatorCommandService(minimalServices({ propose }));

    await expect(commands.execute(command, "session-user:42")).resolves.toBe(
      proposed,
    );
    expect(propose).toHaveBeenCalledExactlyOnceWith(
      command.applicationId,
      command.input,
      "session-user:42",
    );
  });

  it("fails closed when the GitHub proposal service is not configured", async () => {
    const commands = new OperatorCommandService(minimalServices());

    await expect(commands.execute(command, "session-user:42")).rejects.toThrow(
      "GitHub issue proposal service is unavailable",
    );
  });
});
