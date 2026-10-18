export function readinessIssueMessage(issue: unknown): string {
  if (typeof issue !== "object" || issue === null) return "";
  const message = (issue as { message?: unknown }).message;
  return typeof message === "string" ? message : "";
}
