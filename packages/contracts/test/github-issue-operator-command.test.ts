import { describe, expect, it } from "vitest";
import { PayloadOperatorCommandSchema } from "../src/operator.js";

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

describe("GitHub issue operator command", () => {
  it("accepts a scoped proposal and returns only its canonical fields", () => {
    expect(PayloadOperatorCommandSchema.parse(command)).toEqual(command);
  });

  it("rejects actor, company, approval, and provider receipt injection", () => {
    for (const extra of [
      { actorId: "attacker" },
      { companyId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" },
      { approvalId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" },
      { providerReference: { issueNumber: 99 } },
    ]) {
      expect(
        PayloadOperatorCommandSchema.safeParse({ ...command, ...extra })
          .success,
      ).toBe(false);
    }
  });

  it("rejects malformed branch names and nested unknown fields", () => {
    expect(
      PayloadOperatorCommandSchema.safeParse({
        ...command,
        input: { ...command.input, baseBranch: "bad branch" },
      }).success,
    ).toBe(false);
    expect(
      PayloadOperatorCommandSchema.safeParse({
        ...command,
        input: { ...command.input, actorId: "attacker" },
      }).success,
    ).toBe(false);
  });
});
