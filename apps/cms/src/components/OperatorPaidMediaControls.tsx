"use client";

import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { useRouter } from "next/navigation";
import {
  PaidMediaBindingInputSchema,
  PaidMediaCollectionQueueRequestSchema,
  parsePaidMediaAccountIdentity,
  type ApplicationId,
  type IntegrationConnectionId,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import type { PaidMediaBinding } from "@lantern/db";
import { submitLanternCommand } from "../lantern-command-endpoint";
import { Card } from "../operator-ui/card";

export type ConnectionOption = {
  id: string;
  displayName: string;
  accountIdentity: string;
};
function retryKeyFor(bindingId: string, lookbackDays: number): string {
  return `${bindingId}:${lookbackDays}`;
}
const fieldClass =
  "w-full rounded-xl border border-lantern-ink/15 bg-white px-3 py-2 text-sm";
const buttonClass =
  "rounded-md bg-lantern-moss px-3.5 py-2 text-sm font-semibold text-white disabled:opacity-60";

/** Convert a decimal major-currency amount to integer micros without floating-point drift. */
export function amountToMicros(value: string): number | null {
  const match = /^(\d{1,10})(?:\.(\d{1,6}))?$/.exec(value.trim());
  if (!match) return null;
  const micros =
    BigInt(match[1]!) * 1_000_000n + BigInt((match[2] ?? "").padEnd(6, "0"));
  return micros > 0n && micros <= BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(micros)
    : null;
}

export function OperatorPaidMediaControls({
  applicationId,
  connections,
  bindings,
}: {
  applicationId: string;
  connections: readonly ConnectionOption[];
  bindings: readonly PaidMediaBinding[];
}) {
  const router = useRouter();
  const [connectionId, setConnectionId] = useState(connections[0]?.id ?? "");
  const [currency, setCurrency] = useState("USD");
  const [timezone, setTimezone] = useState("UTC");
  const [attributionModel, setAttributionModel] = useState("provider-reported");
  const [attributionWindow, setAttributionWindow] = useState("30d_click");
  const [campaignIds, setCampaignIds] = useState("");
  const [monthlyCeiling, setMonthlyCeiling] = useState("");
  const [warningPercent, setWarningPercent] = useState("80");
  const [lookbackDays, setLookbackDays] = useState("3");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const retryIds = useRef(new Map<string, string>());
  const selected = connections.find(
    (connection) => connection.id === connectionId,
  );
  const identity = selected
    ? parsePaidMediaAccountIdentity(selected.accountIdentity)
    : null;

  async function submit(command: PayloadOperatorCommand): Promise<boolean> {
    setBusy(true);
    setMessage("");
    try {
      const response = await submitLanternCommand(command);
      if (!response.ok) {
        // A definite policy/validation refusal is not an ambiguous enqueue.
        if (
          response.status < 500 &&
          command.type === "paid_media.collection.queue"
        )
          retryIds.current.delete(
            retryKeyFor(command.input.bindingId, command.input.lookbackDays),
          );
        const body = (await response.json().catch(() => null)) as {
          message?: string;
          error?: string;
        } | null;
        setMessage(
          body?.message ?? body?.error ?? `Command failed (${response.status})`,
        );
        return false;
      }
      router.refresh();
      return true;
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Command result is uncertain; retry the same operation.",
      );
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function createBinding(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const micros = amountToMicros(monthlyCeiling);
    if (!selected || !identity || micros === null) {
      setMessage(
        "Choose an adport account and enter a positive, exact monthly ceiling.",
      );
      return;
    }
    const input = PaidMediaBindingInputSchema.safeParse({
      connectionId: selected.id,
      upstreamProvider: identity.provider,
      providerAccountId: identity.accountId,
      currency: currency.trim().toUpperCase(),
      reportingTimezone: timezone.trim(),
      attributionModel: attributionModel.trim(),
      attributionWindow: attributionWindow.trim(),
      allowedCampaignIds: campaignIds
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
      monthlySpendCeilingMicros: micros,
      ceilingWarningPercent: Number(warningPercent),
      enabled: true,
    });
    if (!input.success) {
      setMessage(input.error.issues.map((issue) => issue.message).join("; "));
      return;
    }
    if (
      await submit({
        type: "paid_media.binding.create",
        applicationId: applicationId as ApplicationId,
        input: {
          ...input.data,
          connectionId: input.data.connectionId as IntegrationConnectionId,
        },
      })
    )
      setMessage("Account binding saved. Collection remains read-only.");
  }

  async function queue(binding: PaidMediaBinding) {
    const days = Number(lookbackDays);
    if (!Number.isInteger(days) || days < 1 || days > 14) {
      setMessage("Lookback must be 1–14 days.");
      return;
    }
    const retryKey = retryKeyFor(binding.id, days);
    const requestId = retryIds.current.get(retryKey) ?? crypto.randomUUID();
    retryIds.current.set(retryKey, requestId);
    if (
      await submit({
        type: "paid_media.collection.queue",
        applicationId: applicationId as ApplicationId,
        input: PaidMediaCollectionQueueRequestSchema.parse({
          requestId,
          bindingId: binding.id,
          lookbackDays: days,
        }),
      })
    ) {
      retryIds.current.delete(retryKey);
      setMessage(
        "Read-only reconciliation queued. Refresh later for the report and findings.",
      );
    }
  }

  return (
    <section
      className="space-y-4"
      aria-labelledby="paid-media-controls-heading"
    >
      <h3 id="paid-media-controls-heading" className="text-lg font-semibold">
        Account setup and collection
      </h3>
      <Card>
        <p className="text-sm text-lantern-ink/70">
          Bindings only authorize reading reports. They do not spend money or
          create ads. Set up an application-scoped adport connection in{" "}
          <a
            className="underline"
            href={`/applications/${applicationId}/setup?section=connections`}
          >
            Connections
          </a>{" "}
          first.
        </p>
        <form
          onSubmit={(event) => void createBinding(event)}
          className="mt-4 grid gap-3 sm:grid-cols-2"
        >
          <label className="text-sm">
            Adport connection
            <select
              className={fieldClass}
              value={connectionId}
              onChange={(event) => setConnectionId(event.target.value)}
              required
            >
              <option value="">Choose an account</option>
              {connections.map((connection) => (
                <option key={connection.id} value={connection.id}>
                  {connection.displayName} · {connection.accountIdentity}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            Monthly warning ceiling (currency units)
            <input
              className={fieldClass}
              value={monthlyCeiling}
              onChange={(event) => setMonthlyCeiling(event.target.value)}
              placeholder="100.00"
              required
              inputMode="decimal"
            />
          </label>
          <label className="text-sm">
            Currency
            <input
              className={fieldClass}
              value={currency}
              onChange={(event) => setCurrency(event.target.value)}
              required
              maxLength={3}
            />
          </label>
          <label className="text-sm">
            Reporting timezone
            <input
              className={fieldClass}
              value={timezone}
              onChange={(event) => setTimezone(event.target.value)}
              required
            />
          </label>
          <label className="text-sm sm:col-span-2">
            Allowed campaign IDs (comma-separated)
            <input
              className={fieldClass}
              value={campaignIds}
              onChange={(event) => setCampaignIds(event.target.value)}
              required
            />
          </label>
          <label className="text-sm">
            Attribution model
            <input
              className={fieldClass}
              value={attributionModel}
              onChange={(event) => setAttributionModel(event.target.value)}
              required
            />
          </label>
          <label className="text-sm">
            Attribution window
            <input
              className={fieldClass}
              value={attributionWindow}
              onChange={(event) => setAttributionWindow(event.target.value)}
              required
            />
          </label>
          <label className="text-sm">
            Warning at % of ceiling
            <input
              className={fieldClass}
              type="number"
              min={1}
              max={100}
              value={warningPercent}
              onChange={(event) => setWarningPercent(event.target.value)}
              required
            />
          </label>
          <div className="self-end">
            <button
              className={buttonClass}
              type="submit"
              disabled={busy || !selected}
            >
              Create binding
            </button>
          </div>
        </form>
      </Card>
      {bindings.length > 0 ? (
        <Card>
          <label className="block max-w-40 text-sm">
            Lookback days
            <input
              className={fieldClass}
              type="number"
              min={1}
              max={14}
              value={lookbackDays}
              onChange={(event) => setLookbackDays(event.target.value)}
            />
          </label>
          <ul className="mt-3 space-y-2">
            {bindings.map((binding) => {
              const canCollect =
                binding.enabled &&
                connections.some(
                  (connection) =>
                    connection.id === binding.connectionId &&
                    connection.accountIdentity === binding.accountIdentity,
                );
              return (
                <li
                  key={binding.id}
                  className="flex items-center justify-between gap-3 text-sm"
                >
                  <span>
                    {binding.upstreamProvider} · {binding.providerAccountId}
                    {!canCollect ? (
                      <small className="block text-orange-800">
                        Collection unavailable. Check binding and connection in
                        Setup.
                      </small>
                    ) : null}
                  </span>
                  <button
                    className={buttonClass}
                    type="button"
                    disabled={busy || !canCollect}
                    onClick={() => void queue(binding)}
                  >
                    Queue read-only reconciliation
                  </button>
                </li>
              );
            })}
          </ul>
        </Card>
      ) : null}
      <p
        role="status"
        aria-live="polite"
        className="text-sm text-lantern-ink/70"
      >
        {message}
      </p>
    </section>
  );
}
