import Link from "next/link";
import type { RunFailureHistory } from "@lantern/db";
import { Card } from "../operator-ui/card";

export function RunFailureHistoryPanel({
  records,
}: {
  records: readonly RunFailureHistory[];
}) {
  if (records.length === 0) return null;
  return (
    <Card>
      <details>
        <summary className="cursor-pointer font-semibold">
          Recorded run failures (
          {records.reduce((sum, row) => sum + row.count, 0)})
        </summary>
        <p className="mt-2 text-sm text-lantern-muted">
          Terminal audit history, not the current mission status. These records
          have not been deleted or marked resolved. Check current work above.
        </p>
        <ul className="mt-3 space-y-2 text-sm">
          {records.map((row) => (
            <li key={row.applicationId}>
              {row.applicationName}: {row.count} failed runs
              {row.lastFailedRunId ? (
                <>
                  {" "}
                  —{" "}
                  <Link
                    className="underline"
                    href={`/applications/${row.applicationId}/runs/${row.lastFailedRunId}`}
                  >
                    Inspect latest failure
                  </Link>
                </>
              ) : null}
              <p className="text-lantern-muted">
                Last failure:{" "}
                {row.lastFailedAt ? (
                  <time dateTime={row.lastFailedAt}>
                    {row.lastFailedAt} (UTC)
                  </time>
                ) : (
                  "timestamp unavailable"
                )}
              </p>
            </li>
          ))}
        </ul>
      </details>
    </Card>
  );
}
