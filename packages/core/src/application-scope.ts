import type { ApplicationContext, ApplicationId } from "@lantern/contracts";
import { ApplicationScopeError } from "./errors.js";

export type ApplicationScoped = { applicationId: ApplicationId };

export function assertApplicationScope(
  context: ApplicationContext,
  ...records: readonly ApplicationScoped[]
): void {
  for (const record of records) {
    if (record.applicationId !== context.applicationId) {
      throw new ApplicationScopeError(
        context.applicationId,
        record.applicationId,
      );
    }
  }
}

export function applicationScopedKey(
  applicationId: ApplicationId,
  localKey: string,
): string {
  const normalized = localKey.trim();
  if (normalized.length === 0)
    throw new Error("An application-scoped key requires a non-empty local key");
  return `${applicationId}:${normalized}`;
}
