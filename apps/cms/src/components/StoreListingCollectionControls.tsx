"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ApplicationIdSchema,
  GooglePlayListingCollectionInputSchema,
} from "@lantern/contracts";
import type { ListingCollectionConnection } from "../listing-collection-options";
import { useCollectionSubmission } from "../operator-ui/use-collection-submission";

type Status =
  { kind: "idle" | "loading" } | { kind: "success" | "error"; message: string };

export function StoreListingCollectionControls({
  applicationId,
  connections,
}: {
  applicationId: string;
  connections: readonly ListingCollectionConnection[];
}) {
  const router = useRouter();
  const id = useId();
  const [connection, setConnection] =
    useState<ListingCollectionConnection | null>(null);
  const [includeScreenshots, setIncludeScreenshots] = useState(false);
  const [locked, setLocked] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const send = useCollectionSubmission(setStatus);
  const bindingAvailable = connections.some(
    (item) => item.id === connection?.id,
  );
  const connectionUsable = locked || bindingAvailable;
  useEffect(() => {
    // Clear discovery choices only; submitted intent must survive binding changes.
    if (!locked && !bindingAvailable) setConnection(null);
  }, [locked, bindingAvailable]);
  let submitLabel = "Queue listing read";
  if (status.kind === "loading") submitLabel = "Queuing…";
  else if (locked && !confirmed) submitLabel = "Retry same request";
  let feedback = "";
  if (status.kind === "loading") feedback = "Submitting request…";
  else if (status.kind === "error" || status.kind === "success")
    feedback = status.message;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!connection || confirmed) return;
    if (!connectionUsable) {
      setStatus({
        kind: "error",
        message: "Choose a currently available connection; no request sent.",
      });
      return;
    }
    const app = ApplicationIdSchema.safeParse(applicationId);
    if (!app.success) {
      setStatus({
        kind: "error",
        message: "Invalid application; no request sent.",
      });
      return;
    }
    const input = GooglePlayListingCollectionInputSchema.safeParse({
      connectionId: connection.id,
      expectedAccountIdentity: connection.accountIdentity,
      includeScreenshots,
    });
    if (!input.success) {
      setStatus({
        kind: "error",
        message: "Invalid connection settings; no request sent.",
      });
      return;
    }
    setLocked(true);
    if (
      await send({
        type: "google_play_listing_collection.queue",
        applicationId: app.data,
        input: input.data,
      })
    ) {
      setConfirmed(true);
      router.refresh();
    }
  }

  return (
    <section
      className="space-y-3 rounded-xl border border-lantern-ink/15 p-5"
      aria-labelledby={`${id}-heading`}
    >
      <h2 id={`${id}-heading`} className="text-xl font-semibold">
        Collect Google Play listing
      </h2>
      <p className="text-sm text-lantern-ink/65">
        Queue a read of the configured app. This does not publish or change its
        listing.
      </p>
      {connections.length === 0 && !locked ? (
        <p>
          No healthy application-scoped Google Play MCP connection matches the
          configured package. Check application setup.
        </p>
      ) : (
        <form onSubmit={(event) => void submit(event)} className="space-y-3">
          <fieldset disabled={locked} className="space-y-3">
            <label className="block" htmlFor={`${id}-connection`}>
              Connection
            </label>
            <select
              id={`${id}-connection`}
              required
              value={locked || bindingAvailable ? (connection?.id ?? "") : ""}
              onChange={(event) =>
                setConnection(
                  connections.find((item) => item.id === event.target.value) ??
                    null,
                )
              }
              className="rounded-md border p-2"
            >
              <option value="">Choose a connection</option>
              {locked && connection && !bindingAvailable ? (
                <option value={connection.id}>
                  {connection.displayName} — original request binding
                </option>
              ) : null}
              {connections.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.displayName} — {item.accountIdentity}
                </option>
              ))}
            </select>
            <label className="block">
              <input
                type="checkbox"
                checked={includeScreenshots}
                onChange={(event) =>
                  setIncludeScreenshots(event.target.checked)
                }
              />{" "}
              Include verified screenshot bytes
            </label>
          </fieldset>
          {locked && !confirmed && !bindingAvailable ? (
            <p>
              This request's original connection is no longer offered. A retry
              retains that exact binding; Lantern rechecks current
              authorization.
            </p>
          ) : null}
          <p className="text-sm text-lantern-ink/65">
            Metadata-only by default. Screenshots require the worker's
            configured object storage; invalid or incomplete image reads refuse
            the capture.
          </p>
          <button
            type="submit"
            disabled={
              !connection ||
              !connectionUsable ||
              status.kind === "loading" ||
              confirmed
            }
            className="rounded-md bg-lantern-moss px-3.5 py-2 text-sm font-semibold text-white disabled:opacity-60"
          >
            {submitLabel}
          </button>
          <p role="status" aria-live="polite">
            {feedback}
          </p>
          {locked && !confirmed ? (
            <p className="text-sm">
              Keep this form open. Do not reload or queue a replacement while
              the outcome is unconfirmed.
            </p>
          ) : null}
          {confirmed ? (
            <button
              type="button"
              className="underline"
              onClick={() => {
                setConfirmed(false);
                setLocked(false);
                setConnection(null);
                setIncludeScreenshots(false);
                setStatus({ kind: "idle" });
              }}
            >
              Start another collection
            </button>
          ) : null}
        </form>
      )}
      <Link
        href={`/applications/${applicationId}/runs`}
        className="text-sm underline"
      >
        Inspect collection runs
      </Link>
    </section>
  );
}
