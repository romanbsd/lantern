import { describe, expect, it } from "vitest";
import {
  GitHubIssueContentInputSchema,
  GitHubIssueContentIntentSchema,
  githubIssueCreateCapability,
  githubIssueWriteScope,
} from "../src/github-issue-actions.js";

const valid = {
  applicationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  bindingId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  roadmapItemId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  title: "Exact title",
  body: "Exact body",
};

describe("GitHub issue action contracts", () => {
  it("exports a separate Lantern issue-write capability and grant", () => {
    expect(githubIssueCreateCapability).toBe("repository.issue.create.github");
    expect(githubIssueWriteScope).toBe("issues:write");
  });

  it("accepts exact whitespace and Unicode without normalizing it", () => {
    const input = {
      ...valid,
      title: "  Ångström 🚀  ",
      body: "  First line\r\nSecond\tline e\u0301 ☃  ",
    };
    expect(GitHubIssueContentInputSchema.parse(input)).toEqual(input);
  });

  it("accepts the title and body length limits", () => {
    expect(
      GitHubIssueContentInputSchema.parse({
        ...valid,
        title: `x${"y".repeat(199)}`,
        body: `x${"y".repeat(19_999)}`,
      }),
    ).toMatchObject({ title: expect.any(String), body: expect.any(String) });
  });

  it.each([
    ["malformed application ID", { applicationId: "not-a-uuid" }],
    ["malformed binding ID", { bindingId: "not-a-uuid" }],
    ["malformed roadmap item ID", { roadmapItemId: "not-a-uuid" }],
    ["unknown input field", { extra: "untrusted" }],
    ["blank title", { title: " \t " }],
    ["title with a line break", { title: "two\nlines" }],
    ["title with NUL", { title: "bad\u0000title" }],
    ["title with DEL", { title: "bad\u007ftitle" }],
    ["blank body", { body: " \r\n\t " }],
    ["body with NUL", { body: "bad\u0000body" }],
    ["body with DEL", { body: "bad\u007fbody" }],
    ["body with forbidden C0 control", { body: "bad\u000bbody" }],
    ["forged marker prefix", { body: "<!-- lantern:forged -->" }],
    [
      "case-insensitive forged marker prefix",
      { body: "<!-- LANTERN:forged -->" },
    ],
    ["title over the limit", { title: "x".repeat(201) }],
    ["body over the limit", { body: "x".repeat(20_001) }],
  ])("rejects %s when all other fields are valid", (_label, override) => {
    expect(
      GitHubIssueContentInputSchema.safeParse({ ...valid, ...override })
        .success,
    ).toBe(false);
  });

  it("rejects an intent with unknown properties", () => {
    expect(
      GitHubIssueContentIntentSchema.safeParse({
        schemaVersion: "1.0.0",
        ...valid,
        marker: "marker",
        contentSha256: "a".repeat(64),
        body: "body",
        unexpected: true,
      }).success,
    ).toBe(false);
  });
});
