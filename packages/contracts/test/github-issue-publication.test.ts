import { describe, expect, it } from "vitest";
import {
  GitHubIssueConfirmedEffectSchema,
  GitHubIssueCreateActionRequestSchema,
  GitHubIssueCreateProposalInputSchema,
  githubIssueCreateActionKind,
  githubIssueCreateAdapterRevision,
  githubIssueWriteConnectionManifestRevision,
  githubIssueWriteConnectionProvider,
  GitHubCanonicalPositiveIdSchema,
} from "../src/github-issue-publication.js";

const ids = {
  application: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  binding: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  roadmapItem: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  readConnection: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  writeConnection: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
  decision: "ffffffff-ffff-4fff-8fff-ffffffffffff",
  evidence: "11111111-1111-4111-8111-111111111111",
};

const proposal = {
  requestId: "issue-create-request-001",
  bindingId: ids.binding,
  roadmapItemId: ids.roadmapItem,
  writeConnectionId: ids.writeConnection,
  baseBranch: "release/next",
  title: "  Exact title 🚀  ",
  body: "  First line\r\nSecond\tline e\u0301  ",
};

const marker = `<!-- lantern:github-issue:v1:${ids.application}:${ids.binding}:${ids.roadmapItem} -->`;

const actionRequest = {
  schemaVersion: "1.0.0",
  kind: githubIssueCreateActionKind,
  provider: "github",
  adapterRevision: githubIssueCreateAdapterRevision,
  applicationId: ids.application,
  content: {
    schemaVersion: "1.0.0",
    applicationId: ids.application,
    bindingId: ids.binding,
    roadmapItemId: ids.roadmapItem,
    title: proposal.title,
    body: `${proposal.body}\n\n${marker}`,
    marker,
    contentSha256: "a".repeat(64),
  },
  repository: {
    bindingId: ids.binding,
    version: 3,
    readConnectionId: ids.readConnection,
    repositoryIdentity: "github://installations/12/repositories/34",
    owner: "Example-Org",
    name: "Lantern_repo",
    baseBranch: "release/next",
  },
  decision: {
    id: ids.decision,
    requestSha256: "b".repeat(64),
    citedEvidenceId: ids.evidence,
    policyVersion: "github-issue-policy-v2",
  },
  writeConnection: {
    id: ids.writeConnection,
    version: 8,
    manifestRevision: githubIssueWriteConnectionManifestRevision,
    accountIdentity: "github://installations/12/repositories/34",
  },
  previewDiff: [
    { type: "CREATE", path: ["title"], value: proposal.title },
    { type: "CREATE", path: ["body"], value: `${proposal.body}\n\n${marker}` },
    { type: "CREATE", path: ["repository"], value: "Example-Org/Lantern_repo" },
    { type: "CREATE", path: ["baseBranch"], value: "release/next" },
    { type: "CREATE", path: ["roadmapItemId"], value: ids.roadmapItem },
    { type: "CREATE", path: ["decisionId"], value: ids.decision },
    { type: "CREATE", path: ["citedEvidenceId"], value: ids.evidence },
    { type: "CREATE", path: ["writeConnectionId"], value: ids.writeConnection },
  ],
};

describe("GitHub issue publication contracts", () => {
  it("shares one canonical positive safe GitHub provider ID rule", () => {
    expect(GitHubCanonicalPositiveIdSchema.parse("9007199254740991")).toBe(
      "9007199254740991",
    );
    for (const value of ["0", "01", "-1", "9007199254740992"]) {
      expect(GitHubCanonicalPositiveIdSchema.safeParse(value).success).toBe(
        false,
      );
    }
  });

  it("accepts only a scope-bound normalized confirmed effect with safe IDs", () => {
    const effect = {
      schemaVersion: "1.0.0",
      applicationId: ids.application,
      bindingId: ids.binding,
      roadmapItemId: ids.roadmapItem,
      repositoryIdentity: "github://installations/12/repositories/34",
      requestSha256: "a".repeat(64),
      contentSha256: "b".repeat(64),
      issueId: "9007199254740991",
      issueNumber: Number.MAX_SAFE_INTEGER,
    };
    expect(GitHubIssueConfirmedEffectSchema.parse(effect)).toEqual(effect);
    for (const override of [
      { issueId: "0" },
      { issueId: "01" },
      { issueId: "-1" },
      { issueId: "9007199254740992" },
      { issueNumber: 0 },
      { issueNumber: Number.MAX_SAFE_INTEGER + 1 },
      { extra: "raw provider payload" },
      { applicationId: ids.application.toUpperCase() },
      { bindingId: ids.binding.toUpperCase() },
      { roadmapItemId: ids.roadmapItem.toUpperCase() },
      { repositoryIdentity: "github://installations/0/repositories/34" },
      { repositoryIdentity: "github://installations/012/repositories/34" },
      {
        repositoryIdentity:
          "github://installations/12/repositories/9007199254740992",
      },
      { repositoryIdentity: "github://invalid" },
    ]) {
      expect(
        GitHubIssueConfirmedEffectSchema.safeParse({ ...effect, ...override })
          .success,
      ).toBe(false);
    }
  });

  it("preserves proposal text exactly and reuses complete issue text validation", () => {
    expect(GitHubIssueCreateProposalInputSchema.parse(proposal)).toEqual(
      proposal,
    );
    for (const override of [
      { title: " \u200b " },
      { title: "bad\n title" },
      { body: "  \r\n\t " },
      { body: "<!-- lantern:forged -->" },
      { body: "bad\u000bbody" },
      { title: "x".repeat(201) },
      { body: "x".repeat(20_001) },
      { baseBranch: " \t " },
      { baseBranch: "release/next\u0000" },
      { baseBranch: "feature branch" },
      { baseBranch: "a..b" },
      { baseBranch: "x.lock" },
      { extra: "untrusted" },
    ]) {
      const result = GitHubIssueCreateProposalInputSchema.safeParse({
        ...proposal,
        ...override,
      });
      expect(result.success).toBe(false);
      if (!result.success && "baseBranch" in override)
        expect(result.error.issues.map((issue) => issue.path)).toContainEqual([
          "baseBranch",
        ]);
    }
  });

  it("defines the versioned action envelope with snapshots and strict keys", () => {
    expect(githubIssueWriteConnectionProvider).toBe("github_issue_write");
    expect(githubIssueWriteConnectionManifestRevision).toBe(
      "github-issue-write.v1",
    );
    expect(GitHubIssueCreateActionRequestSchema.parse(actionRequest)).toEqual(
      actionRequest,
    );
    expect(
      GitHubIssueCreateActionRequestSchema.safeParse({
        ...actionRequest,
        secret: "must-not-cross-the-contract",
      }).success,
    ).toBe(false);
    expect(
      GitHubIssueCreateActionRequestSchema.safeParse({
        ...actionRequest,
        applicationId: ids.evidence,
      }).success,
    ).toBe(false);
    expect(
      GitHubIssueCreateActionRequestSchema.safeParse({
        ...actionRequest,
        writeConnection: {
          ...actionRequest.writeConnection,
          id: ids.readConnection,
        },
      }).success,
    ).toBe(false);
  });

  it.each(["bad-manifest.v2", "github-issue-write.v1\n"])(
    "rejects unsupported write manifest revision %j",
    (manifestRevision) => {
      const result = GitHubIssueCreateActionRequestSchema.safeParse({
        ...actionRequest,
        writeConnection: { ...actionRequest.writeConnection, manifestRevision },
      });
      expect(result.success).toBe(false);
      if (!result.success)
        expect(result.error.issues.map((issue) => issue.path)).toContainEqual([
          "writeConnection",
          "manifestRevision",
        ]);
    },
  );

  it.each(["policy-v2\r", "policy-v2\n", "policy-v2\u000b"])(
    "rejects control characters in policy version %j",
    (policyVersion) => {
      const result = GitHubIssueCreateActionRequestSchema.safeParse({
        ...actionRequest,
        decision: { ...actionRequest.decision, policyVersion },
      });
      expect(result.success).toBe(false);
      if (!result.success)
        expect(result.error.issues.map((issue) => issue.path)).toContainEqual([
          "decision",
          "policyVersion",
        ]);
    },
  );

  it.each([
    ["owner", { owner: "bad owner" }],
    ["name", { name: "bad name" }],
  ])(
    "reports an invalid %s without a misleading base-branch issue",
    (_label, override) => {
      const result = GitHubIssueCreateActionRequestSchema.safeParse({
        ...actionRequest,
        repository: { ...actionRequest.repository, ...override },
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        const paths = result.error.issues.map((issue) => issue.path);
        expect(paths).toContainEqual(["repository", _label]);
        expect(paths).not.toContainEqual(["repository", "baseBranch"]);
      }
    },
  );
});
