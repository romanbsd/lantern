import type { ApplicationMeasurement } from "@lantern/db";
import type { StatusTone } from "./status-pill";

type Collection = ApplicationMeasurement["collections"][number];
type CollectionStatus = Collection["status"];

const display: Record<CollectionStatus, { label: string; tone: StatusTone }> = {
  healthy: { label: "Fresh", tone: "success" },
  stale: { label: "Stale", tone: "warning" },
  failed: { label: "Failed", tone: "error" },
  never: { label: "Never collected", tone: "neutral" },
};

export function collectionStatusDisplay(
  collection: Pick<Collection, "status" | "lastSuccessAt" | "freshUntil">,
  now: Date = new Date(),
) {
  if (collection.status !== "healthy") return display[collection.status];

  if (collection.lastSuccessAt === null || collection.freshUntil === null) {
    return { label: "Unknown freshness", tone: "neutral" } as const;
  }

  const lastSuccessAt = Date.parse(collection.lastSuccessAt);
  const freshUntil = Date.parse(collection.freshUntil);
  if (
    Number.isNaN(lastSuccessAt) ||
    Number.isNaN(freshUntil) ||
    lastSuccessAt > now.getTime() ||
    freshUntil < lastSuccessAt
  ) {
    return { label: "Unknown freshness", tone: "neutral" } as const;
  }

  return freshUntil <= now.getTime() ? display.stale : display.healthy;
}
