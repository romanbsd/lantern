"use client";
import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import {
  ExternalActionAutonomyPreviewResultSchema,
  PayloadOperatorCommandSchema,
  type ExternalActionAutonomyPreviewResult,
  type ExternalActionAutonomyCandidate,
} from "@lantern/contracts";
import { sendLanternCommand } from "../operator-ui/command-response";

export function OperatorActionAutonomyPreview({
  applicationId,
  candidates,
}: {
  applicationId: string;
  candidates: readonly ExternalActionAutonomyCandidate[];
}) {
  const [selected, setSelected] = useState("");
  const [result, setResult] =
    useState<ExternalActionAutonomyPreviewResult | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const scope = useRef(applicationId);
  useEffect(() => {
    scope.current = applicationId;
  }, [applicationId]);
  const candidate = candidates.find((item) => item.id === selected);
  const current =
    result?.applicationId === applicationId &&
    result.action.id === selected &&
    result.action.requestSha256 === candidate?.requestSha256;
  async function preview(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || !candidate) return;
    const boundApplication = applicationId;
    const bound = { ...candidate };
    inFlight.current = true;
    setBusy(true);
    setMessage("");
    setResult(null);
    try {
      const response = await sendLanternCommand(
        PayloadOperatorCommandSchema.parse({
          type: "capability_autonomy.external_action.preview",
          applicationId: boundApplication,
          actionId: bound.id,
          input: { expectedRequestSha256: bound.requestSha256 },
        }),
      );
      if (!response.ok)
        throw new Error(
          `Preview rejected (${String(response.status)}). Refresh the action before retrying.`,
        );
      const body = response.body;
      const parsed = ExternalActionAutonomyPreviewResultSchema.parse(
        body && typeof body === "object" && "result" in body
          ? body.result
          : null,
      );
      if (
        parsed.applicationId !== boundApplication ||
        parsed.action.id !== bound.id ||
        parsed.action.requestSha256 !== bound.requestSha256
      )
        throw new Error("Preview identity mismatch");
      if (scope.current === boundApplication) setResult(parsed);
    } catch (error) {
      if (scope.current === boundApplication)
        setMessage(error instanceof Error ? error.message : "Preview failed");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return (
    <section
      aria-label="Action-bound policy preview"
      className="rounded-xl border bg-white p-4 space-y-3"
    >
      <h3>Preview a persisted Mastodon action</h3>
      <p>
        Advisory policy preview only — not approval, publication readiness or
        permission to execute. The server derives a conservative public,
        irreversible, risk-class-4 profile from an immutable export revision. No
        ad-spend instruction is included; execution can still incur costs.
      </p>
      <form onSubmit={(event) => void preview(event)}>
        <fieldset disabled={busy}>
          <label>
            Recorded action
            <select
              aria-label="Recorded action"
              value={selected}
              onChange={(event) => {
                setSelected(event.target.value);
                setResult(null);
                setMessage("");
              }}
            >
              <option value="">Select an action</option>
              {candidates.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.id} — {item.requestSha256.slice(0, 12)}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" disabled={!candidate}>
            Evaluate recorded action policy
          </button>
        </fieldset>
      </form>
      {!candidates.length ? (
        <p>No Mastodon actions in this application snapshot.</p>
      ) : (
        <p>
          Latest {candidates.length} candidates in this bounded snapshot. Older
          actions remain available through the scoped API.
        </p>
      )}
      {message ? <p role="alert">{message}</p> : null}
      {result && current ? (
        <div role="status">
          <p>
            {result.profile}: {result.evaluation.disposition}; reasons:{" "}
            {result.evaluation.reasons.join(", ")}
          </p>
          <p>
            Historical policy snapshot only. Approval and all publisher
            readiness checks remain separate.
          </p>
          <details>
            <summary>Canonical action, package and policy identities</summary>
            <pre>{JSON.stringify(result, null, 2)}</pre>
          </details>
        </div>
      ) : null}
    </section>
  );
}
