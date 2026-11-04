"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  PlayListingCsvPreviewSchema,
  PlayListingCsvReceiptSchema,
  playListingCsvByteLimit,
  playListingMetrics,
  type ApplicationId,
  type PlayListingCsvPreview,
  type PlayListingCsvReceipt,
} from "@lantern/contracts";
import {
  executeOperatorCommand,
  type CommandStatus,
} from "../operator-ui/command-response";

const buttonClass =
  "rounded-md bg-lantern-moss px-3.5 py-2 text-sm font-semibold text-white hover:bg-lantern-ink disabled:cursor-not-allowed disabled:opacity-60";
function resultFrom(body: unknown): unknown {
  return typeof body === "object" && body !== null && "result" in body
    ? body.result
    : null;
}

export function PlayListingMetricsImport({
  applicationId,
  applicationName,
  latestReceipt,
}: {
  applicationId: ApplicationId;
  applicationName: string;
  latestReceipt?: PlayListingCsvReceipt | null;
}) {
  const router = useRouter();
  const [csv, setCsv] = useState<string | null>(null);
  const [preview, setPreview] = useState<PlayListingCsvPreview | null>(null);
  const [savedReceipt, setReceipt] = useState<PlayListingCsvReceipt | null>(
    null,
  );
  const receipt = [latestReceipt, savedReceipt]
    .filter(
      (item): item is PlayListingCsvReceipt =>
        item != null && item.applicationId === applicationId,
    )
    .sort((left, right) => right.importedAt.localeCompare(left.importedAt))[0];
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<CommandStatus>({ kind: "idle" });
  const requestId = useRef<string | null>(null);
  // The ref closes the same-render double-submit window as well as React's disabled state.
  const inFlight = useRef(false);
  async function choose(file?: File) {
    if (!file || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setCsv(null);
    setPreview(null);
    setConfirmed(false);
    requestId.current = null;
    setStatus({ kind: "idle" });
    try {
      if (file.size > playListingCsvByteLimit)
        throw new Error(
          "Choose a UTF-8 CSV within the byte limit shown above.",
        );
      const content = new TextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: true,
      }).decode(await file.arrayBuffer());
      setCsv(content);
    } catch {
      setStatus({
        kind: "error",
        message:
          "Cannot read this file. Choose a UTF-8 CSV within the byte limit shown above.",
      });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  async function submit(importing: boolean) {
    if (!csv || inFlight.current || (importing && (!preview || !confirmed)))
      return;
    inFlight.current = true;
    setBusy(true);
    try {
      if (importing && preview) {
        requestId.current ??= crypto.randomUUID();
        const outcome = await executeOperatorCommand(
          {
            type: "play_listing_csv.import",
            applicationId,
            input: {
              csv,
              requestId: requestId.current,
              expectedPackageName: preview.packageName,
              previewSha256: preview.previewSha256,
              scopeConfirmed: true,
            },
          },
          setStatus,
        );
        if (outcome.ok) {
          const parsed = PlayListingCsvReceiptSchema.safeParse(
            resultFrom(outcome.body),
          );
          if (
            !parsed.success ||
            parsed.data.applicationId !== applicationId ||
            parsed.data.requestId !== requestId.current ||
            parsed.data.previewSha256 !== preview.previewSha256 ||
            parsed.data.csvSha256 !== preview.csvSha256
          )
            throw new Error(
              "Import response was incomplete. Retry the same import to recover its receipt.",
            );
          setReceipt(parsed.data);
          setStatus({
            kind: "success",
            message:
              "Import saved. Reload the measurements to show its charts.",
          });
        }
      } else {
        requestId.current = null;
        setPreview(null);
        setConfirmed(false);
        const outcome = await executeOperatorCommand(
          { type: "play_listing_csv.preview", applicationId, input: { csv } },
          setStatus,
        );
        if (outcome.ok) {
          const parsed = PlayListingCsvPreviewSchema.safeParse(
            resultFrom(outcome.body),
          );
          if (!parsed.success || parsed.data.applicationId !== applicationId)
            throw new Error("Preview response was incomplete. Preview again.");
          setPreview(parsed.data);
          setStatus({ kind: "idle" });
        }
      }
    } catch (error) {
      setStatus({
        kind: "error",
        message:
          error instanceof Error
            ? error.message
            : "Request failed. Retry the same import.",
      });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return (
    <section className="space-y-4" aria-labelledby="play-csv-heading">
      <h2
        id="play-csv-heading"
        className="text-xl font-semibold tracking-tight"
      >
        Google Play listing intent
      </h2>
      <p className="max-w-prose text-sm">
        In Play Console, select {applicationName}, open Statistics, select a
        daily listing-intent metric, clear audience filters, and choose Export →
        Export time series (CSV). This import makes no external calls.
      </p>
      <label className="block space-y-2 text-sm font-medium">
        Daily time-series CSV (up to {playListingCsvByteLimit / 1024} KiB)
        <input
          type="file"
          accept=".csv,text/csv"
          disabled={busy}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            void choose(file);
          }}
          className="block w-full text-sm"
        />
      </label>
      <button
        className={buttonClass}
        type="button"
        disabled={!csv || busy}
        onClick={() => {
          void submit(false);
        }}
      >
        Preview CSV
      </button>
      {preview && (
        <div className="space-y-3 rounded-xl border border-lantern-line-strong p-4 text-sm">
          <p>
            <strong>{preview.applicationName}</strong> · {preview.packageName}
          </p>
          <p>
            {preview.firstDay} – {preview.lastDay} · {preview.observationCount}{" "}
            observations · {preview.timezone} reporting days
          </p>
          <ul className="list-disc space-y-1 pl-5">
            {preview.metrics.map((metric) => (
              <li key={metric}>{playListingMetrics[metric].label}</li>
            ))}
          </ul>
          {preview.warnings.map((warning) => (
            <p key={warning} className="max-w-prose">
              {warning}
            </p>
          ))}
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={confirmed}
              disabled={busy}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            <span>
              I confirm this is the unfiltered application report for{" "}
              {preview.applicationName} ({preview.packageName}). The file itself
              cannot verify this.
            </span>
          </label>
          <button
            className={buttonClass}
            type="button"
            disabled={busy || !confirmed}
            onClick={() => {
              void submit(true);
            }}
          >
            Import confirmed CSV
          </button>
        </div>
      )}
      {status.kind === "error" && (
        <p role="alert" className="text-sm text-lantern-rust">
          {status.message}
        </p>
      )}
      {status.kind === "success" && (
        <p role="status" className="text-sm">
          {status.message}
        </p>
      )}
      {busy && (
        <p role="status" className="text-sm">
          Processing CSV…
        </p>
      )}
      {receipt && (
        <div
          className="space-y-1 text-sm"
          aria-label="Last listing-intent import"
        >
          <p>
            Last import: {receipt.firstDay} – {receipt.lastDay} ·{" "}
            {receipt.observationCount} observations
          </p>
          <p>
            Saved {receipt.importedAt}. Application and unfiltered scope were
            declared by the operator.
          </p>
          <p className="break-all">Evidence artifact: {receipt.artifactId}</p>
          <button
            type="button"
            className="underline underline-offset-4"
            onClick={() => router.refresh()}
          >
            Reload measurements
          </button>
        </div>
      )}
    </section>
  );
}
