import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildGitHubIssueContent } from "../src/github-issue-actions.js";
import {
  buildGitHubIssueCreateActionRequest,
  gitHubIssueCreateRequestSha256,
  parseGitHubIssueCreateActionRequest,
} from "../src/github-issue-publication.js";
import { canonicalSha256 } from "../src/canonical-json.js";

const ids = {
  application: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  binding: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  roadmapItem: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  readConnection: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  writeConnection: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
  decision: "ffffffff-ffff-4fff-8fff-ffffffffffff",
  evidence: "11111111-1111-4111-8111-111111111111",
};

const content = buildGitHubIssueContent({
  applicationId: ids.application,
  bindingId: ids.binding,
  roadmapItemId: ids.roadmapItem,
  title: "  Ångström 🚀  ",
  body: "  First line\r\nSecond\tline e\u0301 ☃  ",
});

const input = {
  schemaVersion: "1.0.0",
  kind: "github_issue_create",
  provider: "github",
  adapterRevision: "github-issue-create.v1",
  applicationId: ids.application,
  content,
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
    manifestRevision: "github-issue-write.v1",
    accountIdentity: "github://installations/12/repositories/34",
  },
} as const;

function independentCanonicalJson(value: unknown): string {
  if (Array.isArray(value))
    return `[${value.map(independentCanonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    return `{${entries
      .map(
        ([key, nested]) =>
          `${JSON.stringify(key)}:${independentCanonicalJson(nested)}`,
      )
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

describe("GitHub issue publication request", () => {
  it.each([
    "github://installations/0/repositories/34",
    "github://installations/012/repositories/34",
    "github://installations/9007199254740992/repositories/34",
    "github://installations/12/repositories/9007199254740992",
  ])("rejects noncanonical repository identity %s", (identity) => {
    expect(() =>
      buildGitHubIssueCreateActionRequest({
        ...input,
        repository: { ...input.repository, repositoryIdentity: identity },
        writeConnection: {
          ...input.writeConnection,
          accountIdentity: identity,
        },
      }),
    ).toThrow("GitHub repository identity contains an unsafe numeric ID");
  });

  it("builds the exact eight-entry preview without changing approved text", () => {
    const request = buildGitHubIssueCreateActionRequest(input);
    expect(request.previewDiff).toEqual([
      { type: "CREATE", path: ["title"], value: content.title },
      { type: "CREATE", path: ["body"], value: content.body },
      {
        type: "CREATE",
        path: ["repository"],
        value: "Example-Org/Lantern_repo",
      },
      { type: "CREATE", path: ["baseBranch"], value: "release/next" },
      { type: "CREATE", path: ["roadmapItemId"], value: ids.roadmapItem },
      { type: "CREATE", path: ["decisionId"], value: ids.decision },
      { type: "CREATE", path: ["citedEvidenceId"], value: ids.evidence },
      {
        type: "CREATE",
        path: ["writeConnectionId"],
        value: ids.writeConnection,
      },
    ]);
    expect(request.content.title).toBe("  Ångström 🚀  ");
    expect(request.content.body).toBe(
      "  First line\r\nSecond\tline e\u0301 ☃  \n\n" +
        `<!-- lantern:github-issue:v1:${ids.application}:${ids.binding}:${ids.roadmapItem} -->`,
    );
    expect(parseGitHubIssueCreateActionRequest(request)).toEqual(request);
  });

  it("matches an independently pinned full-request digest", () => {
    const request = buildGitHubIssueCreateActionRequest(input);
    const actual = gitHubIssueCreateRequestSha256(request);
    const independent = createHash("sha256")
      .update(independentCanonicalJson(request))
      .digest("hex");
    expect(actual).toBe(independent);
    expect(actual).toBe(
      "ced3884be0f1e006abd6b06b5ba265bf2626371c4cdb17a59c0f4128b422a763",
    );
  });

  it.each([
    [
      "changed title preview",
      (request: ReturnType<typeof buildGitHubIssueCreateActionRequest>) => {
        request.previewDiff[0]!.value = "forged";
      },
    ],
    [
      "reordered preview",
      (request: ReturnType<typeof buildGitHubIssueCreateActionRequest>) => {
        request.previewDiff.reverse();
      },
    ],
    [
      "missing preview entry",
      (request: ReturnType<typeof buildGitHubIssueCreateActionRequest>) => {
        request.previewDiff.pop();
      },
    ],
    [
      "duplicate preview entry",
      (request: ReturnType<typeof buildGitHubIssueCreateActionRequest>) => {
        request.previewDiff[7] = structuredClone(request.previewDiff[6]!);
      },
    ],
  ])("refuses a %s when every other field is valid", (_label, mutate) => {
    const valid = buildGitHubIssueCreateActionRequest(input);
    const tampered = structuredClone(valid);
    mutate(tampered);
    expect(() => parseGitHubIssueCreateActionRequest(tampered)).toThrow(
      /preview/,
    );
  });

  it.each([
    [
      "content digest",
      (request: ReturnType<typeof buildGitHubIssueCreateActionRequest>) => {
        request.content.contentSha256 = "c".repeat(64);
      },
    ],
    [
      "marker",
      (request: ReturnType<typeof buildGitHubIssueCreateActionRequest>) => {
        request.content.marker = "<!-- lantern:forged -->";
      },
    ],
  ])(
    "refuses tampered %s when every other field remains present",
    (_label, mutate) => {
      const tampered = structuredClone(
        buildGitHubIssueCreateActionRequest(input),
      );
      mutate(tampered);
      expect(() => parseGitHubIssueCreateActionRequest(tampered)).toThrow();
    },
  );

  it("rejects a scope-forged marker even when its body digest and preview agree", () => {
    const tampered = structuredClone(
      buildGitHubIssueCreateActionRequest(input),
    );
    const forgedMarker = tampered.content.marker.replace(
      ids.binding,
      ids.evidence,
    );
    tampered.content.body = tampered.content.body.replace(
      tampered.content.marker,
      forgedMarker,
    );
    tampered.content.marker = forgedMarker;
    tampered.content.contentSha256 = canonicalSha256({
      title: tampered.content.title,
      body: tampered.content.body,
    });
    tampered.previewDiff[1]!.value = tampered.content.body;

    expect(() => parseGitHubIssueCreateActionRequest(tampered)).toThrow(
      /marker/,
    );
  });

  it.each([
    ["foreign application scope", { applicationId: ids.evidence }],
    [
      "foreign content binding",
      {
        content: buildGitHubIssueContent({
          applicationId: ids.application,
          bindingId: ids.evidence,
          roadmapItemId: ids.roadmapItem,
          title: "  Ångström 🚀  ",
          body: "  First line\r\nSecond\tline e\u0301 ☃  ",
        }),
      },
    ],
    [
      "uppercase persisted application ID",
      {
        applicationId: ids.application.toUpperCase(),
        content: {
          ...content,
          applicationId: ids.application.toUpperCase(),
        },
      },
    ],
    [
      "same read and write connection",
      { writeConnection: { ...input.writeConnection, id: ids.readConnection } },
    ],
    [
      "mismatched write repository",
      {
        writeConnection: {
          ...input.writeConnection,
          accountIdentity: "github://installations/12/repositories/35",
        },
      },
    ],
    [
      "unsafe installation ID",
      {
        repository: {
          ...input.repository,
          repositoryIdentity:
            "github://installations/9007199254740992/repositories/34",
        },
        writeConnection: {
          ...input.writeConnection,
          accountIdentity:
            "github://installations/9007199254740992/repositories/34",
        },
      },
    ],
    [
      "noncanonical provider ID",
      {
        repository: {
          ...input.repository,
          repositoryIdentity: "github://installations/012/repositories/34",
        },
        writeConnection: {
          ...input.writeConnection,
          accountIdentity: "github://installations/012/repositories/34",
        },
      },
    ],
    [
      "invalid snapshot version",
      {
        repository: {
          ...input.repository,
          version: Number.MAX_SAFE_INTEGER + 1,
        },
      },
    ],
    ["unknown secret field", { secret: "forbidden" }],
  ])("refuses %s with unrelated request data valid", (_label, override) => {
    expect(() =>
      buildGitHubIssueCreateActionRequest({ ...input, ...override } as never),
    ).toThrow();
  });

  it("changes the full approval digest when any valid snapshot changes", () => {
    const request = buildGitHubIssueCreateActionRequest(input);
    const original = gitHubIssueCreateRequestSha256(request);
    const changed = buildGitHubIssueCreateActionRequest({
      ...input,
      repository: { ...input.repository, version: 4 },
    });
    expect(gitHubIssueCreateRequestSha256(changed)).not.toBe(original);
  });
});
