"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { ApplicationCard, ApplicationOverview } from "@lantern/db";
import {
  IdempotencyKeySchema,
  type ApplicationId,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { submitLanternCommand } from "../lantern-command-endpoint";
import { formatMicrosAsUsd } from "../operator-ui/money";
import { StatusPill, type StatusTone } from "../operator-ui/status-pill";

type CommandStatus =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "success"; message: string }
  | { kind: "error"; message: string };

const workspaceTabs = [
  ["Overview", ""],
  ["Learning", "learning"],
  ["Roadmap", "roadmap"],
  ["Campaigns", "campaigns"],
  ["Social listening", "social-listening"],
  ["Support signals", "support-signals"],
  ["Content actions", "content-actions"],
  ["Paid media", "paid-media"],
  ["Reliability", "reliability"],
  ["Autonomy", "autonomy"],
  ["Listing", "listing"],
  ["Measurement", "measurement"],
  ["Economics", "economics"],
  ["Setup", "setup"],
] as const;

export function ApplicationWorkspaceHeader({
  overview,
  applications,
}: {
  overview: ApplicationOverview;
  applications: readonly ApplicationCard[];
}) {
  return (
    <header className="space-y-5">
      <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-start">
        <div className="min-w-0">
          <p className="mb-2 text-xs font-semibold uppercase tracking-[0.16em] text-lantern-moss">
            Application
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-3xl font-semibold tracking-tight text-lantern-ink sm:text-4xl">
              {overview.name}
            </h1>
            <StatusPill
              label={overview.onboardingState}
              tone={onboardingTone(overview.onboardingState)}
            />
          </div>
          <p className="mt-2 text-sm text-lantern-muted">{overview.slug}</p>
          <p className="mt-3 text-sm tabular-nums text-lantern-muted">
            {formatMicrosAsUsd(overview.spentMicros)} spent of{" "}
            {formatMicrosAsUsd(overview.monthlyLimitMicros)} this month
            {overview.reservedMicros !== "0"
              ? ` · ${formatMicrosAsUsd(overview.reservedMicros)} reserved`
              : ""}
          </p>
        </div>
        <div className="flex min-w-0 flex-col gap-3 sm:items-end">
          <ApplicationSwitcher
            currentId={overview.id}
            applications={applications}
          />
          <WorkspaceLifecycle overview={overview} />
        </div>
      </div>
      <KillSwitches overview={overview} />
    </header>
  );
}

export function ApplicationWorkspaceNav({
  applicationId,
}: {
  applicationId: string;
}) {
  const pathname = usePathname();
  const base = `/applications/${encodeURIComponent(applicationId)}`;

  return (
    <nav aria-label="Application workspace">
      <ul className="-mx-5 flex gap-1 overflow-x-auto border-b border-lantern-line px-5 [scrollbar-width:thin]">
        {workspaceTabs.map(([label, segment]) => {
          const href = segment ? `${base}/${segment}` : base;
          const active =
            segment === ""
              ? pathname === base || pathname === `${base}/`
              : pathname === href || pathname.startsWith(`${href}/`);
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                className={`block rounded-t-md px-3 py-2.5 text-sm font-medium whitespace-nowrap ${
                  active
                    ? "bg-white text-lantern-moss shadow-[inset_0_-2px_0_0_currentColor]"
                    : "text-lantern-muted hover:bg-lantern-moss/10 hover:text-lantern-moss"
                }`}
              >
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function ApplicationSwitcher({
  currentId,
  applications,
}: {
  currentId: string;
  applications: readonly ApplicationCard[];
}) {
  const router = useRouter();

  return (
    <label className="block text-sm">
      <span className="sr-only">Application switcher</span>
      <select
        aria-label="Application switcher"
        value={currentId}
        onChange={(event) => {
          router.push(
            `/applications/${encodeURIComponent(event.target.value)}`,
          );
        }}
        className="w-full min-w-56 rounded-md border border-lantern-line-strong bg-white px-3 py-2 text-sm font-medium text-lantern-ink focus:border-lantern-moss focus:outline-none"
      >
        {applications.map((application) => (
          <option key={application.id} value={application.id}>
            {application.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function WorkspaceLifecycle({ overview }: { overview: ApplicationOverview }) {
  const router = useRouter();
  const [status, setStatus] = useState<CommandStatus>({ kind: "idle" });
  const [idempotencyKey] = useState(() =>
    IdempotencyKeySchema.parse(crypto.randomUUID()),
  );
  const canActivate = overview.onboardingState === "valid";
  const canPause = overview.onboardingState === "active";

  async function transition(action: "activate" | "pause") {
    if (status.kind === "loading") return;
    const ok = await runCommand(
      {
        type: "application.lifecycle.transition",
        applicationId: overview.id as ApplicationId,
        input: { action },
      },
      setStatus,
      idempotencyKey,
    );
    if (ok) router.refresh();
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {canActivate ? (
        <button
          type="button"
          data-command={`activate-${overview.id}`}
          disabled={status.kind === "loading"}
          onClick={() => void transition("activate")}
          className="rounded-md bg-lantern-moss px-3.5 py-2 text-sm font-semibold text-white hover:bg-lantern-ink disabled:cursor-not-allowed disabled:opacity-60"
        >
          Activate
        </button>
      ) : null}
      {canPause ? (
        <button
          type="button"
          data-command={`pause-${overview.id}`}
          disabled={status.kind === "loading"}
          onClick={() => void transition("pause")}
          className="rounded-md border border-lantern-line-strong bg-white px-3.5 py-2 text-sm font-semibold text-lantern-ink hover:bg-lantern-moss/10 disabled:cursor-not-allowed disabled:opacity-60"
        >
          Pause
        </button>
      ) : null}
      <p
        role="status"
        aria-live="polite"
        className="text-sm text-lantern-muted"
      >
        {status.kind === "success" || status.kind === "error"
          ? status.message
          : ""}
      </p>
    </div>
  );
}

function KillSwitches({ overview }: { overview: ApplicationOverview }) {
  const router = useRouter();
  const [status, setStatus] = useState<CommandStatus>({ kind: "idle" });
  const [controls, setControls] = useState(overview.controls);

  async function update(next: ApplicationOverview["controls"]): Promise<void> {
    if (status.kind === "loading") return;
    const previous = controls;
    setControls(next);
    const ok = await runCommand(
      {
        type: "application.controls.update",
        applicationId: overview.id as ApplicationId,
        input: next,
      },
      setStatus,
      IdempotencyKeySchema.parse(crypto.randomUUID()),
    );
    if (ok) router.refresh();
    else setControls(previous);
  }

  return (
    <fieldset className="rounded-2xl border border-lantern-line bg-lantern-surface px-4 py-3">
      <legend className="px-1 text-xs font-semibold uppercase tracking-[0.14em] text-lantern-muted">
        Kill switches
      </legend>
      <div className="flex flex-wrap gap-x-6 gap-y-2 pt-1 text-sm">
        <KillSwitch
          label="Model actions"
          name={`command-control-model-${overview.id}`}
          checked={controls.modelActionsEnabled}
          disabled={status.kind === "loading"}
          onChange={(checked) =>
            void update({ ...controls, modelActionsEnabled: checked })
          }
        />
        <KillSwitch
          label="External actions"
          name={`command-control-external-${overview.id}`}
          checked={controls.externalActionsEnabled}
          disabled={status.kind === "loading"}
          onChange={(checked) =>
            void update({ ...controls, externalActionsEnabled: checked })
          }
        />
        <KillSwitch
          label="Publishing"
          name={`command-control-publishing-${overview.id}`}
          checked={controls.publishingEnabled}
          disabled={status.kind === "loading"}
          onChange={(checked) =>
            void update({ ...controls, publishingEnabled: checked })
          }
        />
      </div>
      <p
        role="status"
        aria-live="polite"
        className="mt-2 text-sm text-lantern-muted"
      >
        {status.kind === "success" || status.kind === "error"
          ? status.message
          : ""}
      </p>
    </fieldset>
  );
}

function KillSwitch({
  label,
  name,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  name: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="inline-flex items-center gap-2">
      <input
        type="checkbox"
        role="switch"
        name={name}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      {label}
    </label>
  );
}

async function runCommand(
  command: PayloadOperatorCommand,
  setStatus: (status: CommandStatus) => void,
  idempotencyKey: ReturnType<typeof IdempotencyKeySchema.parse>,
): Promise<boolean> {
  setStatus({ kind: "loading" });
  try {
    const response = await submitLanternCommand(command, idempotencyKey);
    if (!response.ok) {
      const text = await response.text();
      setStatus({
        kind: "error",
        message: messageFromBody(response.status, text),
      });
      return false;
    }
    setStatus({ kind: "success", message: "Command submitted successfully." });
    return true;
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
}

function messageFromBody(status: number, text: string): string {
  if (!text) return `Command failed with status ${String(status)}`;
  try {
    const body = JSON.parse(text) as { message?: unknown; error?: unknown };
    if (typeof body.message === "string") return body.message;
    if (typeof body.error === "string") return body.error;
  } catch {
    return text;
  }
  return `Command failed with status ${String(status)}`;
}

function onboardingTone(
  state: ApplicationOverview["onboardingState"],
): StatusTone {
  const tones: Record<ApplicationOverview["onboardingState"], StatusTone> = {
    active: "success",
    valid: "info",
    draft: "warning",
    paused: "warning",
    archived: "neutral",
  };
  return tones[state];
}
