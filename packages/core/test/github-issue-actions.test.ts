import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildGitHubIssueContent,
  parseGitHubIssueContentIntent,
} from "../src/github-issue-actions.js";

const upperInput = {
  applicationId: "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA",
  bindingId: "BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB",
  roadmapItemId: "CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCCC",
  title: "  Ångström 🚀  ",
  body: "  First line\r\nSecond\tline e\u0301 ☃  ",
};

const lowerApplicationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const lowerBindingId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const lowerRoadmapItemId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const expectedMarker =
  "<!-- lantern:github-issue:v1:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb:cccccccc-cccc-4ccc-8ccc-cccccccccccc -->";
const expectedBody = `${upperInput.body}\n\n${expectedMarker}`;

describe("GitHub issue content intent", () => {
  it("builds exact scoped content with an independently expected digest", () => {
    const intent = buildGitHubIssueContent(upperInput);
    const canonicalInput = `{"body":${JSON.stringify(expectedBody)},"title":${JSON.stringify(upperInput.title)}}`;
    const independentDigest = createHash("sha256")
      .update(canonicalInput)
      .digest("hex");

    expect(intent).toEqual({
      schemaVersion: "1.0.0",
      applicationId: lowerApplicationId,
      bindingId: lowerBindingId,
      roadmapItemId: lowerRoadmapItemId,
      title: upperInput.title,
      body: expectedBody,
      marker: expectedMarker,
      contentSha256: independentDigest,
    });
    expect(independentDigest).toBe(
      "3e16fb90e4e77bdd3ff56e200381c26c1d3f722b0a90daa8cab6469c3c78ca93",
    );
  });

  it("canonicalizes builder IDs but refuses uppercase persisted IDs", () => {
    const intent = buildGitHubIssueContent(upperInput);
    expect(intent.applicationId).toBe(lowerApplicationId);
    expect(() =>
      parseGitHubIssueContentIntent({
        ...intent,
        applicationId: intent.applicationId.toUpperCase(),
      }),
    ).toThrow(/lowercase/);
  });

  it("preserves exact whitespace, CRLF, tabs, and Unicode", () => {
    const intent = buildGitHubIssueContent(upperInput);
    expect(intent.title).toBe("  Ångström 🚀  ");
    expect(intent.body).toBe(expectedBody);
    expect(intent.body.startsWith(upperInput.body)).toBe(true);
    expect(parseGitHubIssueContentIntent(intent)).toEqual(intent);
  });

  it("is deterministic and binds content changes into the digest", () => {
    const first = buildGitHubIssueContent(upperInput);
    const replay = buildGitHubIssueContent({ ...upperInput });
    const changedTitle = buildGitHubIssueContent({
      ...upperInput,
      title: "Different title",
    });
    const changedBody = buildGitHubIssueContent({
      ...upperInput,
      body: "Different body",
    });

    expect(replay).toEqual(first);
    expect(changedTitle.contentSha256).not.toBe(first.contentSha256);
    expect(changedBody.contentSha256).not.toBe(first.contentSha256);
    expect(changedTitle.marker).toBe(first.marker);
    expect(changedBody.marker).toBe(first.marker);
  });

  it("binds marker and digest to application, binding, and roadmap scope", () => {
    const first = buildGitHubIssueContent(upperInput);
    const changedScope = buildGitHubIssueContent({
      ...upperInput,
      roadmapItemId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    });

    expect(changedScope.marker).not.toBe(first.marker);
    expect(changedScope.body).not.toBe(first.body);
    expect(changedScope.contentSha256).not.toBe(first.contentSha256);
  });

  it.each([
    ["a forged marker", { body: "User text <!-- lantern:forged -->" }],
    ["a case-insensitive forged marker", { body: "<!-- LANTERN:forged -->" }],
    ["a blank body", { body: " \r\n\t " }],
    ["a control in the title", { title: "bad\n title" }],
    ["a forbidden control in the body", { body: "bad\u000bbody" }],
    ["an overlong title", { title: "x".repeat(201) }],
    ["an overlong body", { body: "x".repeat(20_001) }],
    ["an unknown property", { unknown: true }],
    ["a malformed scope ID", { applicationId: "bad-id" }],
  ])("rejects %s with all unrelated inputs valid", (_label, override) => {
    expect(() =>
      buildGitHubIssueContent({ ...upperInput, ...override }),
    ).toThrow();
  });

  it("rejects a whitespace-only title for blankness when other fields are valid", () => {
    expect(() =>
      buildGitHubIssueContent({ ...upperInput, title: "   " }),
    ).toThrow(/Title must not be blank/);
  });

  it("accepts one-character and maximum-length title/body values", () => {
    const shortest = buildGitHubIssueContent({
      ...upperInput,
      title: "x",
      body: "y",
    });
    const maximum = buildGitHubIssueContent({
      ...upperInput,
      title: "t".repeat(200),
      body: "b".repeat(20_000),
    });

    expect(shortest.title).toBe("x");
    expect(maximum.title).toHaveLength(200);
    expect(maximum.body).toHaveLength(20_000 + 2 + expectedMarker.length);
    expect(maximum.body.length).toBeLessThanOrEqual(20_400);
  });

  it("refuses tampered digest, scope, marker position, or duplicate marker", () => {
    const intent = buildGitHubIssueContent(upperInput);
    const wrongDigest = { ...intent, contentSha256: "f".repeat(64) };
    const wrongScope = {
      ...intent,
      roadmapItemId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    };
    const movedMarker = {
      ...intent,
      body: `${intent.body.replace(`\n\n${intent.marker}`, "")}\n${intent.marker}`,
    };
    const duplicateMarker = {
      ...intent,
      body: `${intent.body}\n${intent.marker}`,
    };

    expect(() => parseGitHubIssueContentIntent(wrongDigest)).toThrow(/digest/);
    expect(() => parseGitHubIssueContentIntent(wrongScope)).toThrow(/marker/);
    expect(() => parseGitHubIssueContentIntent(movedMarker)).toThrow(/suffix/);
    expect(() => parseGitHubIssueContentIntent(duplicateMarker)).toThrow(
      /exactly one/,
    );
  });

  it("refuses changed title or body even if scope and marker still match", () => {
    const intent = buildGitHubIssueContent(upperInput);
    expect(() =>
      parseGitHubIssueContentIntent({ ...intent, title: "Changed title" }),
    ).toThrow(/digest/);
    expect(() =>
      parseGitHubIssueContentIntent({ ...intent, body: `${intent.body}!` }),
    ).toThrow(/suffix/);
  });
});
