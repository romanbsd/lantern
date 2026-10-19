import { describe, expect, it } from "vitest";
import {
  GitHubIssueContentInputSchema,
  GitHubIssueContentIntentSchema,
  githubIssueCreateCapability,
  githubIssueContentBodyMaxLength,
  githubIssueContentBodyLimit,
  githubIssueContentBodySeparator,
  githubIssueContentTitleLimit,
  githubIssueMarkerLength,
  githubIssueMarkerPrefix,
  githubIssueMarkerSuffix,
  githubIssueScopeUuidLength,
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

  it("accepts visible text with joiners and preserves format characters outside titles", () => {
    const input = {
      ...valid,
      title: "👩‍💻 नमस्ते",
      body: "Visible\u200btext with a bidi mark: \u202e stays exact",
    };
    expect(GitHubIssueContentInputSchema.parse(input)).toEqual(input);
  });

  it("preserves Arabic text, ZWNJ, and emoji ZWJ in titles", () => {
    const input = {
      ...valid,
      title: "👩‍💻 فارسی می\u200cخواهم العربية",
    };
    expect(GitHubIssueContentInputSchema.parse(input)).toEqual(input);
  });

  it("derives the persisted marker and body bounds from the marker format", () => {
    expect(githubIssueMarkerLength).toBe(
      githubIssueMarkerPrefix.length +
        3 * 36 +
        2 +
        githubIssueMarkerSuffix.length,
    );
    expect(githubIssueScopeUuidLength).toBe(36);
    expect(githubIssueContentBodyMaxLength).toBe(
      githubIssueContentBodyLimit +
        githubIssueContentBodySeparator.length +
        githubIssueMarkerLength,
    );
    expect(githubIssueContentTitleLimit).toBe(200);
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
    ["blank title", { title: "   " }],
    ["title with a line break", { title: "two\nlines" }],
    ["title with NUL", { title: "bad\u0000title" }],
    ["title with DEL", { title: "bad\u007ftitle" }],
    ["blank body", { body: " \r\n\t " }],
    ["body with NUL", { body: "bad\u0000body" }],
    ["body with DEL", { body: "bad\u007fbody" }],
    ["body with forbidden C0 control", { body: "bad\u000bbody" }],
    ["title over the limit", { title: "x".repeat(201) }],
    ["body over the limit", { body: "x".repeat(20_001) }],
  ])("rejects %s when all other fields are valid", (_label, override) => {
    expect(
      GitHubIssueContentInputSchema.safeParse({ ...valid, ...override })
        .success,
    ).toBe(false);
  });

  it.each([
    ["exact marker-like comment", "<!-- lantern:forged -->"],
    ["case and whitespace variants", "<!--   LANTERN   : forged -->"],
    ["tabs around marker label", "<!--\tlantern\t: forged -->"],
    [
      "default-ignorable characters in label",
      "<!-- lan\u200btern\u2060: forged -->",
    ],
    [
      "default-ignorable character before label",
      "<!--\u200blantern: forged -->",
    ],
  ])("rejects %s at the body path", (_label, body) => {
    const result = GitHubIssueContentInputSchema.safeParse({ ...valid, body });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toContainEqual(
        expect.objectContaining({
          path: ["body"],
          message: "Body must not contain a Lantern marker-like comment",
        }),
      );
    }
  });

  it.each(["\u200b", "\u2060", " \u200b\u2060 "])(
    "rejects title containing no meaningful text (%j) at the title path",
    (title) => {
      const result = GitHubIssueContentInputSchema.safeParse({
        ...valid,
        title,
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues).toContainEqual(
          expect.objectContaining({
            path: ["title"],
            message: "Title must contain non-whitespace, non-format text",
          }),
        );
      }
    },
  );

  it.each(["\u200b", "\u2060", " \u200b\u2060 "])(
    "rejects body containing no meaningful text (%j) at the body path",
    (body) => {
      const result = GitHubIssueContentInputSchema.safeParse({
        ...valid,
        body,
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues).toContainEqual(
          expect.objectContaining({
            path: ["body"],
            message: "Body must contain non-whitespace, non-format text",
          }),
        );
      }
    },
  );

  it.each([
    "bad\u0000title",
    "visible\u202e text",
    "visible\u2069text",
    "visible\u061ctext",
  ])(
    "rejects title control or bidi formatting (%j) at the title path",
    (title) => {
      const result = GitHubIssueContentInputSchema.safeParse({
        ...valid,
        title,
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues).toContainEqual(
          expect.objectContaining({
            path: ["title"],
            message:
              "Title must not contain control or bidirectional formatting characters",
          }),
        );
      }
    },
  );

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
