"use client";

import { useRef, useState, type SubmitEvent } from "react";
import { useRouter } from "next/navigation";
import {
  IdempotencyKeySchema,
  SupportProductSignalDispositionInputSchema,
  SupportProductSignalSchema,
  type ApplicationId,
  type PayloadOperatorCommand,
  type SupportProductSignal,
} from "@lantern/contracts";
import { submitLanternCommand } from "../lantern-command-endpoint";
import { Card } from "../operator-ui/card";
import { StatusPill } from "../operator-ui/status-pill";

type Intent = {
  signature: string;
  requestId: string;
  idempotencyKey: string;
};

export function OperatorSupportSignals({
  applicationId,
  signals,
}: {
  applicationId: ApplicationId;
  signals: readonly SupportProductSignal[];
}) {
  const router = useRouter();
  const activeIntent = useRef<Intent | null>(null);
  const inFlight = useRef(false);
  const [pending, setPending] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    id: string;
    message: string;
  } | null>(null);
  const [reReview, setReReview] = useState<{
    id: string;
    version: number;
  } | null>(null);

  async function submit(
    event: SubmitEvent<HTMLFormElement>,
    signal: SupportProductSignal,
  ) {
    event.preventDefault();
    if (inFlight.current) return;
    const form = new FormData(event.currentTarget);
    const statusValue = form.get("status");
    const status = typeof statusValue === "string" ? statusValue : null;
    const reasonValue = form.get("reason");
    const reason = typeof reasonValue === "string" ? reasonValue.trim() : "";
    const parsed = SupportProductSignalDispositionInputSchema.safeParse({
      requestId: crypto.randomUUID(),
      expectedVersion: signal.version,
      status,
      reason,
    });
    if (!parsed.success) {
      setFeedback({
        id: signal.id,
        message: "Enter a valid reason before submitting.",
      });
      return;
    }
    const signature = JSON.stringify([
      applicationId,
      signal.id,
      signal.version,
      parsed.data.status,
      parsed.data.reason,
    ]);
    if (activeIntent.current?.signature !== signature) {
      activeIntent.current = {
        signature,
        requestId: crypto.randomUUID(),
        idempotencyKey: IdempotencyKeySchema.parse(crypto.randomUUID()),
      };
    }
    const intent = activeIntent.current;
    const input = SupportProductSignalDispositionInputSchema.parse({
      ...parsed.data,
      requestId: intent.requestId,
    });
    const command: PayloadOperatorCommand = {
      type: "support_product_signal.disposition",
      applicationId,
      signalId: signal.id,
      input,
    };
    inFlight.current = true;
    setPending(signal.id);
    setFeedback(null);
    setReReview(null);
    try {
      const response = await submitLanternCommand(
        command,
        IdempotencyKeySchema.parse(intent.idempotencyKey),
      );
      const body: unknown = await response.json().catch(() => null);
      const result =
        body && typeof body === "object" && "result" in body
          ? SupportProductSignalSchema.safeParse(body.result)
          : null;
      const validResult =
        result?.success === true &&
        result.data.applicationId === applicationId &&
        result.data.id === signal.id &&
        result.data.version === signal.version + 1 &&
        result.data.status === input.status;
      if (!response.ok || !validResult) {
        const errorCode =
          body && typeof body === "object" && "error" in body
            ? String(body.error)
            : "";
        if (
          response.status === 409 ||
          errorCode.includes("version") ||
          errorCode.includes("stale")
        ) {
          setReReview({ id: signal.id, version: signal.version });
          setFeedback({
            id: signal.id,
            message:
              "This proposal changed. Review the latest version before deciding again.",
          });
        } else {
          setFeedback({
            id: signal.id,
            message:
              "The decision was not confirmed. Retry this same intent to reconcile it.",
          });
        }
        return;
      }
      activeIntent.current = null;
      router.refresh();
    } catch {
      setFeedback({
        id: signal.id,
        message:
          "The decision was not confirmed. Retry this same intent to reconcile it.",
      });
    } finally {
      inFlight.current = false;
      setPending(null);
    }
  }

  const visibleSignals = signals.filter(
    (signal) => signal.applicationId === applicationId,
  );
  return (
    <main className="space-y-6">
      <header>
        <h2 className="text-2xl font-semibold tracking-tight text-lantern-ink">
          Support product signals
        </h2>
        <p className="mt-2 text-sm text-lantern-muted">
          Extracted proposals for operator review. This view shows the newest
          200 records only.
        </p>
      </header>
      {visibleSignals.length === 0 ? (
        <Card>
          <p className="text-sm text-lantern-muted">
            No policy-authorized support proposals are available.
          </p>
        </Card>
      ) : (
        <div className="space-y-4">
          {visibleSignals.map((signal) => {
            const blocked = signal.recallBlocked || !signal.statement;
            const actionable =
              signal.status === "proposed" &&
              !blocked &&
              reReview?.id !== signal.id;
            return (
              <Card key={signal.id} className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-base font-semibold text-lantern-ink">
                    {blocked
                      ? "Statement withheld by policy"
                      : signal.statement}
                  </h3>
                  <StatusPill label={signal.status} />
                </div>
                <dl className="grid gap-2 text-sm text-lantern-muted sm:grid-cols-2">
                  <div>
                    <dt className="font-medium">Kind</dt>
                    <dd>{signal.signalKind}</dd>
                  </div>
                  <div>
                    <dt className="font-medium">Version</dt>
                    <dd>{signal.version}</dd>
                  </div>
                  <div>
                    <dt className="font-medium">Extractor</dt>
                    <dd>
                      {signal.extractor.kind}: {signal.extractor.id} (
                      {signal.extractor.revision})
                    </dd>
                  </div>
                  <div>
                    <dt className="font-medium">Occurred</dt>
                    <dd>
                      <time dateTime={signal.occurredAt.start}>
                        {signal.occurredAt.start}
                      </time>{" "}
                      –{" "}
                      <time dateTime={signal.occurredAt.end}>
                        {signal.occurredAt.end}
                      </time>
                    </dd>
                  </div>
                  <div>
                    <dt className="font-medium">Evidence</dt>
                    <dd>{signal.sourceEvidenceIds.length} identifiers</dd>
                  </div>
                </dl>
                {actionable ? (
                  <form
                    className="space-y-3 border-t border-lantern-line pt-4"
                    onSubmit={(event) => void submit(event, signal)}
                  >
                    <label className="block text-sm font-medium text-lantern-ink">
                      Decision
                      <select
                        name="status"
                        defaultValue="validated"
                        disabled={pending === signal.id}
                        className="mt-1 block w-full rounded-md border border-lantern-line-strong bg-white px-3 py-2"
                      >
                        <option value="validated">Validate</option>
                        <option value="rejected">Reject</option>
                      </select>
                    </label>
                    <label className="block text-sm font-medium text-lantern-ink">
                      Reason
                      <textarea
                        name="reason"
                        required
                        maxLength={500}
                        disabled={pending === signal.id}
                        className="mt-1 block w-full rounded-md border border-lantern-line-strong bg-white px-3 py-2"
                      />
                    </label>
                    <button
                      type="submit"
                      disabled={pending === signal.id}
                      className="rounded-md bg-lantern-moss px-3.5 py-2 text-sm font-semibold text-white disabled:opacity-60"
                    >
                      {pending === signal.id
                        ? "Submitting…"
                        : "Record decision"}
                    </button>
                  </form>
                ) : null}
                {feedback?.id === signal.id ? (
                  <p role="status" className="text-sm text-lantern-muted">
                    {feedback.message}
                  </p>
                ) : null}
                {reReview?.id === signal.id ? (
                  <div className="space-y-2 text-sm text-amber-800">
                    <p>
                      {signal.version === reReview.version
                        ? "Refresh and re-review this proposal before submitting another decision."
                        : `Review the updated version ${String(signal.version)} before submitting another decision.`}
                    </p>
                    {signal.version === reReview.version ? (
                      <button
                        type="button"
                        onClick={() => router.refresh()}
                        className="underline"
                      >
                        Refresh proposal
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setReReview(null)}
                        className="underline"
                      >
                        I reviewed version {String(signal.version)}
                      </button>
                    )}
                  </div>
                ) : null}
              </Card>
            );
          })}
        </div>
      )}
    </main>
  );
}
