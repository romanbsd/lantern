import type { GitHubIssueRoadmapReceipt } from "@lantern/db";

type Props = {
  readonly applicationId: string;
  readonly roadmapItemId: string;
  readonly receipts: readonly GitHubIssueRoadmapReceipt[];
};

export function OperatorRoadmapGitHubReceipts({
  applicationId,
  roadmapItemId,
  receipts,
}: Props) {
  if (
    receipts.length > 20 ||
    receipts.some(
      (receipt) =>
        receipt.applicationId !== applicationId ||
        receipt.roadmapItemId !== roadmapItemId,
    )
  ) {
    throw new Error("GitHub issue receipt history scope is invalid");
  }

  return (
    <section aria-labelledby="github-issue-receipts-heading">
      <h2 id="github-issue-receipts-heading">
        Confirmed GitHub issue receipts
      </h2>
      <p>
        Up to 20 retained confirmations, shown as historical records as of the
        confirmation time. This list is bounded and may not include every
        receipt; it does not show whether an issue exists on GitHub now.
      </p>
      {receipts.length === 0 ? (
        <p>
          No confirmed GitHub issue receipt is currently retained for this item.
        </p>
      ) : (
        <ol>
          {receipts.map((receipt) => {
            const href = githubIssueHref(receipt);
            const recordedAt = new Date(receipt.recordedAt);
            if (!Number.isFinite(recordedAt.getTime())) {
              throw new Error("GitHub issue receipt timestamp is invalid");
            }
            return (
              <li key={receipt.actionId}>
                <a href={href} target="_blank" rel="noopener noreferrer">
                  {receipt.repositoryOwner}/{receipt.repositoryName} #
                  {receipt.issueNumber}
                </a>
                <p>
                  Confirmed at {recordedAt.toISOString()} · action{" "}
                  {receipt.actionId} · evidence {receipt.evidenceId}
                </p>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

function githubIssueHref(receipt: GitHubIssueRoadmapReceipt): string {
  if (
    !/^[A-Za-z0-9_.-]{1,100}$/.test(receipt.repositoryOwner) ||
    !/^[A-Za-z0-9_.-]{1,100}$/.test(receipt.repositoryName) ||
    receipt.repositoryOwner === "." ||
    receipt.repositoryOwner === ".." ||
    receipt.repositoryName === "." ||
    receipt.repositoryName === ".." ||
    !Number.isSafeInteger(receipt.issueNumber) ||
    receipt.issueNumber <= 0
  ) {
    throw new Error("GitHub issue receipt link data is invalid");
  }
  return `https://github.com/${encodeURIComponent(receipt.repositoryOwner)}/${encodeURIComponent(receipt.repositoryName)}/issues/${receipt.issueNumber.toString()}`;
}
