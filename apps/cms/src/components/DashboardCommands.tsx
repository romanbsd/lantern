"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { DashboardSnapshot } from "@lantern/db";
import {
  ApplicationConfigurationSchema,
  type ApplicationId,
  type MoneyMicros,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { submitLanternCommand } from "../lantern-command-endpoint";
import { ApprovalDecisionCard } from "./OperatorApprovals";

type FormStatus =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "success"; message: string }
  | { kind: "error"; message: string };

function parseUsdToMicros(usdText: string): string | null {
  const value = usdText.trim();
  if (!/^(?:\d+)(?:\.\d+)?$/.test(value)) return null;
  if (value.startsWith("-")) return null;

  const [dollarsText = "0", fractionalText = ""] = value.split(".");
  const fractionalDigits = fractionalText ?? "";
  if (fractionalDigits.length > 6) return null;

  const dollars = BigInt(dollarsText);
  const fractional = BigInt(fractionalDigits.padEnd(6, "0"));
  return (dollars * 1_000_000n + fractional).toString();
}

function asMoneyMicros(value: string): MoneyMicros {
  return value as MoneyMicros;
}

function asApplicationId(value: string): ApplicationId {
  return value as ApplicationId;
}

function messageFromResponseBody(status: number, body: unknown): string {
  if (typeof body === "object" && body !== null) {
    const record = body as Record<string, unknown>;
    const readiness = record.readiness;
    if (typeof readiness === "object" && readiness !== null) {
      const issues = (readiness as { issues?: unknown }).issues;
      if (Array.isArray(issues)) {
        const details = issues
          .map((issue) =>
            typeof issue === "object" && issue !== null
              ? String((issue as { message?: unknown }).message ?? "")
              : "",
          )
          .filter(Boolean)
          .join("; ");
        if (details) return details;
      }
    }
    if (typeof record.message === "string") return record.message;
    if (typeof record.error === "string") return record.error;
  }
  return `Command failed with status ${status}`;
}

async function executeCommand(
  command: PayloadOperatorCommand,
  setStatus: (status: FormStatus) => void,
): Promise<boolean> {
  setStatus({ kind: "loading" });
  let response: Response;
  try {
    response = await submitLanternCommand(command);
  } catch (error) {
    setStatus({
      kind: "error",
      message:
        error instanceof Error
          ? error.message
          : "Failed to submit command. Try again.",
    });
    return false;
  }

  if (!response.ok) {
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    setStatus({
      kind: "error",
      message: messageFromResponseBody(response.status, body),
    });
    return false;
  }
  setStatus({ kind: "success", message: "Command submitted successfully." });
  return true;
}

function formLabel(label: string, controlName: string) {
  return (
    <label htmlFor={controlName} className="dashboard-snapshot__label">
      {label}
    </label>
  );
}

export function CreateApplicationControls() {
  const router = useRouter();
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [monthlyLimitUsd, setMonthlyLimitUsd] = useState("");
  const [timezone, setTimezone] = useState("UTC");
  const [publicHost, setPublicHost] = useState("");
  const [locale, setLocale] = useState("en");
  const [productSummary, setProductSummary] = useState("");
  const [status, setStatus] = useState<FormStatus>({ kind: "idle" });

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (status.kind === "loading") return;

    const monthlyLimitMicros = parseUsdToMicros(monthlyLimitUsd);
    if (monthlyLimitMicros === null) {
      setStatus({
        kind: "error",
        message:
          "Monthly ceiling must be a non-negative USD amount with at most six decimal places.",
      });
      return;
    }
    if (!slug.trim() || !name.trim() || !productSummary.trim()) {
      setStatus({
        kind: "error",
        message: "Slug, name, and summary are required.",
      });
      return;
    }

    const ok = await executeCommand(
      {
        type: "application.create",
        input: {
          slug: slug.trim(),
          name: name.trim(),
          monthlyLimitMicros: asMoneyMicros(monthlyLimitMicros),
          timezone: timezone.trim() || "UTC",
          configuration: ApplicationConfigurationSchema.parse({
            publicHost: publicHost.trim() || null,
            locale: locale.trim() || "en",
            productSummary: productSummary.trim(),
            analytics: {
              ga4PropertyId: null,
              searchConsoleSiteUrl: null,
              firstPartyAnalyticsId: null,
            },
            contentPolicy: {
              allowedTopics: [],
              forbiddenTopics: [],
            },
          }),
        },
      },
      setStatus,
    );
    if (ok) {
      router.refresh();
    }
  }

  return (
    <section
      aria-labelledby="command-create-application"
      className="dashboard-snapshot__command-card"
    >
      <h3 id="command-create-application">Create application</h3>
      <form
        className="dashboard-snapshot__command-form"
        data-section="command-create-application"
        onSubmit={onSubmit}
      >
        <div className="dashboard-snapshot__field-grid">
          {formLabel("Slug", "command-create-slug")}
          <input
            id="command-create-slug"
            name="create-slug"
            value={slug}
            onChange={(event) => setSlug(event.target.value)}
            aria-label="Slug"
            disabled={status.kind === "loading"}
            required
          />
          {formLabel("Name", "command-create-name")}
          <input
            id="command-create-name"
            name="create-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-label="Name"
            disabled={status.kind === "loading"}
            required
          />
          {formLabel("Monthly ceiling (USD)", "command-create-monthly-limit")}
          <input
            id="command-create-monthly-limit"
            name="create-monthly-limit"
            value={monthlyLimitUsd}
            onChange={(event) => setMonthlyLimitUsd(event.target.value)}
            inputMode="decimal"
            aria-label="Monthly ceiling (USD)"
            disabled={status.kind === "loading"}
            required
          />
          {formLabel("Timezone", "command-create-timezone")}
          <input
            id="command-create-timezone"
            name="create-timezone"
            value={timezone}
            onChange={(event) => setTimezone(event.target.value)}
            aria-label="Timezone"
            disabled={status.kind === "loading"}
          />
          {formLabel("Public host (optional)", "command-create-public-host")}
          <input
            id="command-create-public-host"
            name="create-public-host"
            value={publicHost}
            onChange={(event) => setPublicHost(event.target.value)}
            aria-label="Public host"
            disabled={status.kind === "loading"}
          />
          {formLabel("Locale", "command-create-locale")}
          <input
            id="command-create-locale"
            name="create-locale"
            value={locale}
            onChange={(event) => setLocale(event.target.value)}
            aria-label="Locale"
            disabled={status.kind === "loading"}
          />
          {formLabel("Product summary", "command-create-product-summary")}
          <textarea
            id="command-create-product-summary"
            name="create-product-summary"
            value={productSummary}
            onChange={(event) => setProductSummary(event.target.value)}
            rows={3}
            aria-label="Product summary"
            disabled={status.kind === "loading"}
            required
          />
        </div>
        <button
          type="submit"
          className="dashboard-snapshot__button"
          data-command="create-application"
          disabled={status.kind === "loading"}
        >
          Create application
        </button>
        <p
          role="status"
          aria-live="polite"
          className="dashboard-snapshot__status"
        >
          {status.kind === "success" || status.kind === "error"
            ? status.message
            : ""}
        </p>
      </form>
    </section>
  );
}

export function DashboardCommands({
  snapshot,
}: {
  snapshot: DashboardSnapshot;
}) {
  return (
    <section className="dashboard-snapshot__commands">
      <CreateApplicationControls />

      <section className="dashboard-snapshot__card">
        <h3 id="dashboard-pending-approvals">Pending approvals</h3>
        {snapshot.pendingApprovals.length === 0 ? (
          <p role="status">No pending approvals currently.</p>
        ) : (
          <div className="dashboard-snapshot__pending-list">
            {snapshot.pendingApprovals.map((approval) => (
              <ApprovalDecisionCard
                key={`${approval.kind}-${approval.approvalId}-${approval.actionId ?? ""}`}
                approval={approval}
              />
            ))}
          </div>
        )}
      </section>
    </section>
  );
}
