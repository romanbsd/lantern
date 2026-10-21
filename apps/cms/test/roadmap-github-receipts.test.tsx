import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OperatorRoadmapGitHubReceipts } from "../src/components/OperatorRoadmapGitHubReceipts.js";

const applicationId = "11111111-1111-4111-8111-111111111111";
const roadmapItemId = "22222222-2222-4222-8222-222222222222";
const receipt = {
  applicationId,
  roadmapItemId,
  actionId: "33333333-3333-4333-8333-333333333333",
  evidenceId: "44444444-4444-4444-8444-444444444444",
  issueNumber: 23,
  repositoryOwner: "frozen-owner",
  repositoryName: "frozen-repository",
  recordedAt: "2026-10-21T12:34:56.000Z",
};

describe("OperatorRoadmapGitHubReceipts", () => {
  it("renders a bounded historical confirmation with a fixed GitHub origin", () => {
    const markup = renderToStaticMarkup(
      <OperatorRoadmapGitHubReceipts
        applicationId={applicationId}
        roadmapItemId={roadmapItemId}
        receipts={[receipt]}
      />,
    );
    expect(markup).toContain("Up to 20 retained confirmations");
    expect(markup).toContain("historical records as of the confirmation time");
    expect(markup).toContain(
      "does not show whether an issue exists on GitHub now",
    );
    expect(markup).toContain(
      'href="https://github.com/frozen-owner/frozen-repository/issues/23"',
    );
    expect(markup).toContain('target="_blank" rel="noopener noreferrer"');
    expect(markup).toContain("Confirmed at 2026-10-21T12:34:56.000Z");
    expect(markup).toContain(receipt.actionId);
    expect(markup).toContain(receipt.evidenceId);
    expect(markup).not.toContain("external_actions");
  });

  it("describes an empty receipt list without claiming that no issue exists", () => {
    const markup = renderToStaticMarkup(
      <OperatorRoadmapGitHubReceipts
        applicationId={applicationId}
        roadmapItemId={roadmapItemId}
        receipts={[]}
      />,
    );
    expect(markup).toContain(
      "No confirmed GitHub issue receipt is currently retained",
    );
    expect(markup).not.toContain("no issue exists");
  });

  it("rejects foreign scope and unsafe frozen repository link data", () => {
    expect(() =>
      renderToStaticMarkup(
        <OperatorRoadmapGitHubReceipts
          applicationId={applicationId}
          roadmapItemId={roadmapItemId}
          receipts={[{ ...receipt, roadmapItemId: applicationId }]}
        />,
      ),
    ).toThrow("history scope is invalid");
    expect(() =>
      renderToStaticMarkup(
        <OperatorRoadmapGitHubReceipts
          applicationId={applicationId}
          roadmapItemId={roadmapItemId}
          receipts={[{ ...receipt, repositoryOwner: "attacker.example/path" }]}
        />,
      ),
    ).toThrow("link data is invalid");
    for (const segment of [".", ".."]) {
      expect(() =>
        renderToStaticMarkup(
          <OperatorRoadmapGitHubReceipts
            applicationId={applicationId}
            roadmapItemId={roadmapItemId}
            receipts={[{ ...receipt, repositoryName: segment }]}
          />,
        ),
      ).toThrow("link data is invalid");
    }
  });
});
