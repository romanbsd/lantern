"use client";

import { useId, useState, type SubmitEvent } from "react";
import Link from "next/link";
import {
  ApplicationIdSchema,
  SupportProductSignalExtractLabelsInputSchema,
  type IntegrationConnectionEndpointView,
} from "@lantern/contracts";
import { useCollectionSubmission } from "../operator-ui/use-collection-submission";

type Status =
  { kind: "idle" | "loading" } | { kind: "success" | "error"; message: string };

export function SupportLabelExtractionControls({
  applicationId,
  endpoints,
}: {
  applicationId: string;
  endpoints: readonly IntegrationConnectionEndpointView[];
}) {
  const id = useId();
  const [endpointId, setEndpointId] = useState(endpoints[0]?.id ?? "");
  const [limit, setLimit] = useState("10");
  const [locked, setLocked] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const send = useCollectionSubmission(setStatus);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const app = ApplicationIdSchema.safeParse(applicationId);
    const input = SupportProductSignalExtractLabelsInputSchema.safeParse({
      endpointId,
      limit: Number(limit),
    });
    if (!app.success || !input.success) {
      setStatus({
        kind: "error",
        message: "Choose an eligible inbox and a limit from 1 to 25.",
      });
      return;
    }
    setLocked(true);
    if (
      await send({
        type: "support_product_signal.extraction.queue",
        applicationId: app.data,
        input: input.data,
      })
    )
      setConfirmed(true);
  }

  return (
    <section
      className="space-y-3 rounded-xl border border-lantern-line-strong p-5"
      aria-labelledby={`${id}-heading`}
    >
      <h2 id={`${id}-heading`} className="text-xl font-semibold">
        Extract support product labels
      </h2>
      <p className="text-sm text-lantern-muted">
        Queue the deterministic support label extractor for eligible Chatwoot
        conversation evidence. Queuing is not completed extraction or signal
        validation.
      </p>
      {endpoints.length === 0 && !locked ? (
        <p role="status">
          No eligible Chatwoot inbox is available. Check its enabled binding,
          healthy connection, and webhook receive grant.
        </p>
      ) : (
        <form onSubmit={(event) => void submit(event)} className="space-y-3">
          <fieldset
            disabled={locked || status.kind === "loading" || confirmed}
            className="space-y-3"
          >
            <label className="block" htmlFor={`${id}-endpoint`}>
              Chatwoot inbox
            </label>
            <select
              id={`${id}-endpoint`}
              value={endpointId}
              onChange={(event) => setEndpointId(event.currentTarget.value)}
              className="block w-full rounded border p-2"
            >
              {!endpoints.some((endpoint) => endpoint.id === endpointId) ? (
                <option value={endpointId}>
                  Previously selected inbox {endpointId} (currently unavailable)
                </option>
              ) : null}
              {endpoints.map((endpoint) => (
                <option key={endpoint.id} value={endpoint.id}>
                  Account {endpoint.externalAccountId} · inbox{" "}
                  {endpoint.externalEndpointId}
                </option>
              ))}
            </select>
            <label className="block" htmlFor={`${id}-limit`}>
              Maximum label candidates (1–25)
            </label>
            <input
              id={`${id}-limit`}
              type="number"
              min={1}
              max={25}
              step={1}
              value={limit}
              onChange={(event) => setLimit(event.currentTarget.value)}
              className="block w-32 rounded border p-2"
            />
          </fieldset>
          <button
            type="submit"
            disabled={status.kind === "loading" || confirmed}
            className="rounded bg-lantern-ink px-4 py-2 text-white"
          >
            {status.kind === "loading"
              ? "Queueing…"
              : locked
                ? "Retry same request"
                : "Queue extraction"}
          </button>
        </form>
      )}
      {status.kind === "success" || status.kind === "error" ? (
        <p role="status">{status.message}</p>
      ) : null}
      {locked ? (
        <p className="text-sm">
          Retry only with the original inbox and limit to recover the same
          request. Check{" "}
          <Link
            href={`/applications/${applicationId}/runs`}
            className="underline"
          >
            Runs
          </Link>{" "}
          for its current state.
        </p>
      ) : null}
    </section>
  );
}
