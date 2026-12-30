import {
  RoadmapItemIdSchema,
  IntegrationConnectionIdSchema,
} from "@lantern/contracts";
import {
  RepositoryBindingIdSchema,
  IdempotencyKeySchema,
  ApplicationIdSchema,
} from "@lantern/contracts";
import { describe, expect, it, vi } from "vitest";
import type { ExternalAction } from "@lantern/company-model";
import type { GitHubIssueProposalService } from "../src/github-issue-proposal-service.js";
import { testOperatorCommands } from "./helpers/command-services.js";

const command = {
  type: "github_issue_create.propose",
  applicationId: ApplicationIdSchema.parse(
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  ),
  input: {
    requestId: IdempotencyKeySchema.parse("issue-create-request-001"),
    bindingId: RepositoryBindingIdSchema.parse(
      "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    ),
    roadmapItemId: RoadmapItemIdSchema.parse(
      "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    ),
    writeConnectionId: IntegrationConnectionIdSchema.parse(
      "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    ),
    baseBranch: "release/next",
    title: "Create a focused issue",
    body: "Describe the requested change and its acceptance criteria.",
  },
} as const;

describe("GitHub issue operator command", () => {
  it("relays through the configured proposal service with only the authenticated actor", async () => {
    const proposed = { id: "action-id" };
    const propose = vi.fn<GitHubIssueProposalService["propose"]>(
      async () => proposed as unknown as ExternalAction,
    );
    const commands = testOperatorCommands({
      githubIssueProposals: { propose },
    });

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
    const commands = testOperatorCommands();

    await expect(commands.execute(command, "session-user:42")).rejects.toThrow(
      "GitHub issue proposal service is unavailable",
    );
  });
});
