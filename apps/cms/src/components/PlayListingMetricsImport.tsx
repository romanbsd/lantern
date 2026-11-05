"use client";

import { useEffect, useRef, useState } from "react";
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
  isOutcomeUnknown,
  type CommandOutcome,
  type CommandStatus,
} from "../operator-ui/command-response";

const buttonClass =
  "rounded-md bg-lantern-moss px-3.5 py-2 text-sm font-semibold text-white hover:bg-lantern-ink disabled:cursor-not-allowed disabled:opacity-60";
const maxBatchFiles = 3;

type ReportStatus =
  | "selected"
  | "previewing"
  | "previewFailed"
  | "previewed"
  | "importing"
  | "ambiguous"
  | "failed"
  | "imported";

type ReportFile = {
  key: string;
  name: string;
  csv: string | null;
  requestId: string;
  status: ReportStatus;
  preview?: PlayListingCsvPreview;
  receipt?: PlayListingCsvReceipt;
  error?: string | undefined;
};

function resultFrom(body: unknown): unknown {
  return typeof body === "object" && body !== null && "result" in body
    ? body.result
    : null;
}

function statusMessage(status: CommandStatus, fallback: string): string {
  return status.kind === "error" ? status.message : fallback;
}

function outcomeStatus(outcome: CommandOutcome): ReportStatus {
  return isOutcomeUnknown(outcome) ? "ambiguous" : "failed";
}

const reportStatusLabels: Record<ReportStatus, string> = {
  selected: "Waiting for preview",
  previewing: "Previewing",
  previewFailed: "Preview failed",
  previewed: "Preview ready",
  importing: "Importing",
  ambiguous: "Outcome unknown — retry with the same request ID",
  failed: "Import failed — retry this item",
  imported: "Imported",
};

function PlayListingMetricsImportForApplication({
  applicationId,
  applicationName,
  latestReceipt,
}: {
  applicationId: ApplicationId;
  applicationName: string;
  latestReceipt?: PlayListingCsvReceipt | null;
}) {
  const router = useRouter();
  const [files, setFiles] = useState<ReportFile[]>([]);
  const [scopeConfirmed, setScopeConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const active = useRef(true);
  const receipt =
    latestReceipt?.applicationId === applicationId ? latestReceipt : null;
  const updateFile = (key: string, changes: Partial<ReportFile>) =>
    setFiles((current) =>
      current.map((item) =>
        item.key === key ? { ...item, ...changes } : item,
      ),
    );

  useEffect(() => {
    active.current = true;
    return () => {
      // A keyed application child is discarded on scope change. Its current
      // request may settle, but it must not dispatch the next file in the queue.
      active.current = false;
    };
  }, []);

  function isActive() {
    return active.current;
  }

  const hasImported = files.some((file) => file.status === "imported");
  const needsRecovery = files.some(
    (file) => file.status === "ambiguous" || file.status === "failed",
  );
  const allPreviewed =
    files.length > 0 &&
    files.every(
      (file) =>
        file.status === "previewed" ||
        file.status === "imported" ||
        file.status === "failed" ||
        file.status === "ambiguous",
    ) &&
    files.every((file) => file.preview !== undefined);
  const canImport =
    allPreviewed && !batchError && !needsRecovery && scopeConfirmed;

  async function choose(selected: FileList | File[]) {
    if (
      inFlight.current ||
      needsRecovery ||
      (hasImported && !files.every((file) => file.status === "imported"))
    )
      return;
    const chosen = Array.from(selected);
    if (chosen.length === 0) return;
    if (chosen.length > maxBatchFiles) {
      setBatchError(
        `Choose no more than ${maxBatchFiles.toString()} CSV files at once.`,
      );
      return;
    }

    inFlight.current = true;
    setBusy(true);
    setBatchError(null);
    setScopeConfirmed(false);
    const next: ReportFile[] = [];
    try {
      for (const file of chosen) {
        const entry: ReportFile = {
          key: crypto.randomUUID(),
          name: file.name,
          csv: null,
          requestId: crypto.randomUUID(),
          status: "selected",
        };
        try {
          if (file.size > playListingCsvByteLimit)
            throw new Error(
              "Choose a UTF-8 CSV within the byte limit shown above.",
            );
          entry.csv = new TextDecoder("utf-8", {
            fatal: true,
            ignoreBOM: true,
          }).decode(await file.arrayBuffer());
        } catch {
          entry.status = "previewFailed";
          entry.error =
            "Cannot read this file. Choose a UTF-8 CSV within the byte limit shown above.";
        }
        if (!isActive()) return;
        next.push(entry);
      }
      if (!isActive()) return;
      setFiles(next);
      if (next.some((file) => file.status === "previewFailed"))
        setBatchError(
          "Every selected file must be a readable UTF-8 CSV before preview.",
        );
    } finally {
      inFlight.current = false;
      if (isActive()) setBusy(false);
    }
  }

  async function previewAll() {
    if (
      inFlight.current ||
      files.length === 0 ||
      needsRecovery ||
      hasImported ||
      files.some((file) => file.csv === null)
    )
      return;

    inFlight.current = true;
    setBusy(true);
    setScopeConfirmed(false);
    setBatchError(null);
    let previewFailed = false;
    const previews: PlayListingCsvPreview[] = [];

    try {
      for (const file of files) {
        if (file.csv === null) return;
        if (!isActive()) return;
        updateFile(file.key, { status: "previewing", error: undefined });
        let commandStatus: CommandStatus = { kind: "idle" };
        const outcome = await executeOperatorCommand(
          {
            type: "play_listing_csv.preview",
            applicationId,
            input: { csv: file.csv },
          },
          (next) => {
            commandStatus = next;
          },
        );
        if (!isActive()) return;
        if (!outcome.ok) {
          previewFailed = true;
          updateFile(file.key, {
            status: "previewFailed",
            error: statusMessage(commandStatus, "Preview failed."),
          });
          continue;
        }

        const parsed = PlayListingCsvPreviewSchema.safeParse(
          resultFrom(outcome.body),
        );
        if (!parsed.success || parsed.data.applicationId !== applicationId) {
          previewFailed = true;
          updateFile(file.key, {
            status: "previewFailed",
            error:
              "Preview response was incomplete or belonged to another application.",
          });
          continue;
        }
        previews.push(parsed.data);
        updateFile(file.key, { status: "previewed", preview: parsed.data });
      }

      if (!isActive()) return;
      if (previewFailed) {
        setBatchError(
          "All selected files need valid previews before any import can begin.",
        );
        return;
      }

      const packages = new Set(previews.map((item) => item.packageName));
      if (packages.size !== 1) {
        setBatchError(
          "The previews returned different package names. Choose reports for one application and preview them again.",
        );
        return;
      }
      const ownerByMetric = new Map<string, string>();
      for (const [index, item] of previews.entries()) {
        const name = files[index]?.name ?? "Selected report";
        for (const metric of item.metrics) {
          const previous = ownerByMetric.get(metric);
          if (previous) {
            setBatchError(
              `${playListingMetrics[metric].label} appears in both ${previous} and ${name}. Reports with overlapping metrics cannot be imported together.`,
            );
            return;
          }
          ownerByMetric.set(metric, name);
        }
      }
    } finally {
      inFlight.current = false;
      if (isActive()) setBusy(false);
    }
  }

  async function importRemaining() {
    if (
      inFlight.current ||
      !allPreviewed ||
      !scopeConfirmed ||
      (batchError !== null && !needsRecovery)
    )
      return;

    inFlight.current = true;
    setBusy(true);
    setBatchError(null);
    try {
      for (const file of files) {
        if (file.status === "imported") continue;
        if (!isActive()) return;
        if (!file.preview || file.csv === null) return;
        updateFile(file.key, { status: "importing", error: undefined });

        let commandStatus: CommandStatus = { kind: "idle" };
        const outcome = await executeOperatorCommand(
          {
            type: "play_listing_csv.import",
            applicationId,
            input: {
              csv: file.csv,
              requestId: file.requestId,
              expectedPackageName: file.preview.packageName,
              previewSha256: file.preview.previewSha256,
              scopeConfirmed: true,
            },
          },
          (next) => {
            commandStatus = next;
          },
        );
        if (!isActive()) return;

        if (!outcome.ok) {
          const status = outcomeStatus(outcome);
          const message = statusMessage(
            commandStatus,
            status === "ambiguous"
              ? "Import outcome is unknown. Retry with the same request ID to recover its receipt."
              : "Import failed. Retry this item to continue the batch.",
          );
          updateFile(file.key, { status, error: message });
          setBatchError(`Stopped at ${file.name}: ${message}`);
          return;
        }

        const parsed = PlayListingCsvReceiptSchema.safeParse(
          resultFrom(outcome.body),
        );
        if (
          !parsed.success ||
          parsed.data.applicationId !== applicationId ||
          parsed.data.requestId !== file.requestId ||
          parsed.data.packageName !== file.preview.packageName ||
          parsed.data.previewSha256 !== file.preview.previewSha256 ||
          parsed.data.csvSha256 !== file.preview.csvSha256
        ) {
          const message =
            "Import response was incomplete or mismatched. Retry with the same request ID to recover its receipt.";
          updateFile(file.key, { status: "ambiguous", error: message });
          setBatchError(`Stopped at ${file.name}: ${message}`);
          return;
        }
        updateFile(file.key, { status: "imported", receipt: parsed.data });
      }
    } finally {
      inFlight.current = false;
      if (isActive()) setBusy(false);
    }
  }

  const mayChooseFiles =
    !busy &&
    !needsRecovery &&
    (!hasImported || files.every((file) => file.status === "imported"));

  return (
    <section className="space-y-4" aria-labelledby="play-csv-heading">
      <h2
        id="play-csv-heading"
        className="text-xl font-semibold tracking-tight"
      >
        Google Play listing intent
      </h2>
      <p className="max-w-prose text-sm">
        In Play Console, select {applicationName}, open Statistics, select up to
        three daily listing-intent metrics, clear audience filters, and choose
        Export → Export time series (CSV). Each file remains a separate report.
        This import makes no external calls.
      </p>
      <label className="block space-y-2 text-sm font-medium">
        Daily time-series CSVs (1–{maxBatchFiles} files, up to{" "}
        {playListingCsvByteLimit / 1024} KiB each)
        <input
          type="file"
          multiple
          accept=".csv,text/csv"
          disabled={!mayChooseFiles}
          onChange={(event) => {
            const selected = Array.from(event.target.files ?? []);
            event.target.value = "";
            void choose(selected);
          }}
          className="block w-full text-sm"
        />
      </label>
      {files.length > 0 && (
        <ul className="space-y-3" aria-label="Selected listing reports">
          {files.map((file, index) => (
            <li
              key={file.key}
              className="space-y-2 rounded-xl border border-lantern-line-strong p-4 text-sm"
              aria-label={`Report ${(index + 1).toString()}: ${file.name}`}
            >
              <p className="font-semibold">{file.name}</p>
              <p aria-label={`Status for ${file.name}`}>
                Status: {reportStatusLabels[file.status]}
              </p>
              {file.error && <p role="alert">{file.error}</p>}
              {file.preview && (
                <>
                  <p>
                    {file.preview.applicationName} · {file.preview.packageName}
                  </p>
                  <p>
                    {file.preview.firstDay} – {file.preview.lastDay} ·{" "}
                    {file.preview.observationCount} observations ·{" "}
                    {file.preview.timezone} reporting days
                  </p>
                  <ul className="list-disc space-y-1 pl-5">
                    {file.preview.metrics.map((metric) => (
                      <li key={metric}>{playListingMetrics[metric].label}</li>
                    ))}
                  </ul>
                  {file.preview.warnings.map((warning) => (
                    <p key={warning} className="max-w-prose">
                      {warning}
                    </p>
                  ))}
                </>
              )}
              {file.receipt && (
                <>
                  <p>
                    Imported {file.receipt.firstDay} – {file.receipt.lastDay} ·{" "}
                    {file.receipt.observationCount} observations. Application
                    and unfiltered scope were declared by the operator.
                  </p>
                  <p className="break-all">
                    Evidence artifact: {file.receipt.artifactId}
                  </p>
                  <button
                    type="button"
                    className="underline underline-offset-4"
                    onClick={() => router.refresh()}
                  >
                    Reload measurements
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {files.length > 0 && !allPreviewed && (
        <button
          className={buttonClass}
          type="button"
          disabled={
            busy ||
            needsRecovery ||
            hasImported ||
            files.some((file) => file.csv === null)
          }
          onClick={() => void previewAll()}
        >
          Preview all CSVs
        </button>
      )}
      {allPreviewed && !batchError && !needsRecovery && (
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={scopeConfirmed}
            disabled={busy}
            onChange={(event) => setScopeConfirmed(event.target.checked)}
          />
          <span>
            I confirm all files are unfiltered reports for {applicationName} ({" "}
            {files[0]?.preview?.packageName}). The files themselves cannot
            verify application identity or common population.
          </span>
        </label>
      )}
      {canImport && (
        <button
          className={buttonClass}
          type="button"
          disabled={busy}
          onClick={() => void importRemaining()}
        >
          Import confirmed reports
        </button>
      )}
      {needsRecovery && (
        <>
          <p role="status" className="text-sm">
            This batch has an unresolved import. Keep its files and scope in
            place; recovery reuses the same request ID and skips confirmed
            successes.
          </p>
          <button
            className={buttonClass}
            type="button"
            disabled={busy || !scopeConfirmed}
            onClick={() => void importRemaining()}
          >
            Retry remaining imports
          </button>
        </>
      )}
      {batchError && (
        <p role="alert" className="text-sm text-lantern-rust">
          {batchError}
        </p>
      )}
      {busy && (
        <p role="status" className="text-sm">
          Processing listing reports…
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

export function PlayListingMetricsImport(props: {
  applicationId: ApplicationId;
  applicationName: string;
  latestReceipt?: PlayListingCsvReceipt | null;
}) {
  return (
    <PlayListingMetricsImportForApplication
      key={props.applicationId}
      {...props}
    />
  );
}
