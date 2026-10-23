import type { ApplicationMeasurement } from "@lantern/db";
import type { StatusTone } from "./status-pill";

type CollectionStatus = ApplicationMeasurement["collections"][number]["status"];

const display: Record<CollectionStatus, { label: string; tone: StatusTone }> = {
  healthy: { label: "Fresh", tone: "success" },
  stale: { label: "Stale", tone: "warning" },
  failed: { label: "Failed", tone: "error" },
  never: { label: "Never collected", tone: "neutral" },
};

export function collectionStatusDisplay(status: CollectionStatus) {
  return display[status];
}
