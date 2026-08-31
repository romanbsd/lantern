import type { ProjectContext, ProjectId } from "@lantern/contracts";
import { ProjectScopeError } from "./errors.js";

export type ProjectScoped = { projectId: ProjectId };

export function assertProjectScope(
  context: ProjectContext,
  ...records: readonly ProjectScoped[]
): void {
  for (const record of records) {
    if (record.projectId !== context.projectId) {
      throw new ProjectScopeError(context.projectId, record.projectId);
    }
  }
}

export function projectScopedKey(
  projectId: ProjectId,
  localKey: string,
): string {
  const normalized = localKey.trim();
  if (normalized.length === 0)
    throw new Error("A project-scoped key requires a non-empty local key");
  return `${projectId}:${normalized}`;
}
