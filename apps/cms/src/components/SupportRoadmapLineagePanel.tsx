import type { SupportRoadmapLineage } from "@lantern/contracts";
import { Card } from "../operator-ui/card";

export function SupportRoadmapLineagePanel({
  lineage,
}: {
  lineage: SupportRoadmapLineage | null;
}) {
  if (!lineage) return null;
  return (
    <Card>
      <h2 className="text-lg font-semibold text-lantern-ink">
        Recorded support lineage
      </h2>
      {lineage.status === "available" ? (
        <div className="mt-3 space-y-2 text-sm text-lantern-ink/75">
          <p>
            Validated materialization {lineage.materializationId} links feedback{" "}
            {lineage.feedbackId} to cluster {lineage.clusterId}.
          </p>
          <p>
            Cluster revision {lineage.recordedClusterVersion} was materialized;
            current validated revision is {lineage.currentClusterVersion}.
          </p>
          <p>Validated support signals ({lineage.signalIds.length})</p>
          <ul className="list-disc space-y-1 pl-5">
            {lineage.signalIds.map((id) => (
              <li key={id}>{id}</li>
            ))}
          </ul>
          <p>Available source evidence ({lineage.sourceEvidenceIds.length})</p>
          <ul className="list-disc space-y-1 pl-5">
            {lineage.sourceEvidenceIds.map((id) => (
              <li key={id}>{id}</li>
            ))}
          </ul>
          <p className="text-xs text-lantern-ink/55">
            This records provenance only; it does not establish release
            attribution or a causal outcome.
          </p>
        </div>
      ) : (
        <div className="mt-3 space-y-2 text-sm text-lantern-ink/75">
          <p>Current support sources are unavailable for this roadmap item.</p>
          <p>Reason: {lineage.reason.replaceAll("_", " ")}</p>
          {lineage.materializationId ? (
            <p>Recorded materialization: {lineage.materializationId}</p>
          ) : null}
          {lineage.recordedClusterVersion !== null ? (
            <p>Recorded cluster revision: {lineage.recordedClusterVersion}</p>
          ) : null}
          {lineage.currentClusterVersion !== null ? (
            <p>Current cluster revision: {lineage.currentClusterVersion}</p>
          ) : null}
        </div>
      )}
    </Card>
  );
}
