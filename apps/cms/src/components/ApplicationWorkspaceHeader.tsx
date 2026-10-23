"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { ApplicationCard, ApplicationOverview } from "@lantern/db";
import {
  IdempotencyKeySchema,
  type ApplicationId,
  type IdempotencyKey,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { submitLanternCommand } from "../lantern-command-endpoint";
import { messageFromResponseBody } from "../operator-ui/command-response";
import { formatMicrosAsUsd } from "../operator-ui/money";
import { onboardingStateDisplay } from "../operator-ui/onboarding-state";
import { StatusPill } from "../operator-ui/status-pill";

type CommandStatus =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "success"; message: string }
  | { kind: "error"; message: string }
  | { kind: "unknown"; message: string };

type Controls = ApplicationOverview["controls"];

type Outcome = "ok" | "rejected" | "unknown";

type Operation = {
  command: PayloadOperatorCommand;
  key: IdempotencyKey;
  onOutcome: ((outcome: Outcome) => void) | undefined;
};

// Ordered along the operator journey: configure, gather evidence, decide,
// act through channels, then check money, autonomy and reliability.
const workspaceTabGroups = [
  [
    ["Overview", ""],
    ["Setup", "setup"],
    ["Measurement", "measurement"],
    ["Learning", "learning"],
    ["Roadmap", "roadmap"],
  ],
  [
    ["Campaigns", "campaigns"],
    ["Content actions", "content-actions"],
    ["Listing", "listing"],
    ["Paid media", "paid-media"],
    ["Social listening", "social-listening"],
    ["Support signals", "support-signals"],
  ],
  [
    ["Economics", "economics"],
    ["Autonomy", "autonomy"],
    ["Reliability", "reliability"],
  ],
] as const;

const controlCopy: Record<
  keyof Controls,
  { slug: string; label: string; effect: string }
> = {
  modelActionsEnabled: {
    slug: "model",
    label: "Model actions",
    effect: "Admitted model calls can run and spend this application's budget.",
  },
  externalActionsEnabled: {
    slug: "external",
    label: "External actions",
    effect: "Admitted calls to external providers can run.",
  },
  publishingEnabled: {
    slug: "publishing",
    label: "Publishing",
    effect: "Approved content can be published.",
  },
};

const controlFields = Object.keys(controlCopy) as (keyof Controls)[];

export function ApplicationWorkspaceHeader({
  overview,
  applications,
}: {
  overview: ApplicationOverview;
  applications: readonly ApplicationCard[];
}) {
  const state = onboardingStateDisplay(overview.onboardingState);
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
            <StatusPill label={state.label} tone={state.tone} />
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
          <WorkspaceLifecycle key={overview.id} overview={overview} />
        </div>
      </div>
      {/* Keyed so a pending confirmation never carries over to another app. */}
      <KillSwitches key={overview.id} overview={overview} />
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
        {workspaceTabGroups.flatMap((group, groupIndex) => [
          ...(groupIndex > 0
            ? [
                <li
                  key={`separator-${String(groupIndex)}`}
                  aria-hidden
                  className="my-2 w-px shrink-0 bg-lantern-line-strong"
                />,
              ]
            : []),
          ...group.map(([label, segment]) => {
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
          }),
        ])}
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

/**
 * One logical operation per idempotency key. A definite response (2xx/4xx)
 * ends the operation; a transport failure or 5xx leaves its outcome unknown,
 * so the exact command and key are retained and only an explicit retry of
 * that same request (or a reload that discards it) is offered.
 */
function useWorkspaceCommand() {
  const router = useRouter();
  const [status, setStatus] = useState<CommandStatus>({ kind: "idle" });
  const [retained, setRetained] = useState<Operation | null>(null);

  async function submit(
    command: PayloadOperatorCommand,
    onOutcome?: (outcome: Outcome) => void,
    key: IdempotencyKey = IdempotencyKeySchema.parse(crypto.randomUUID()),
  ): Promise<void> {
    if (status.kind === "loading") return;
    setStatus({ kind: "loading" });
    let response: Response;
    try {
      response = await submitLanternCommand(command, key);
    } catch {
      setRetained({ command, key, onOutcome });
      setStatus({
        kind: "unknown",
        message:
          "No response from Lantern, so the outcome is unknown. Retry sends the same request; reload shows the current state.",
      });
      onOutcome?.("unknown");
      return;
    }
    if (response.status >= 500) {
      setRetained({ command, key, onOutcome });
      setStatus({
        kind: "unknown",
        message: `Lantern returned ${String(response.status)}, so the outcome is unknown. Retry sends the same request; reload shows the current state.`,
      });
      onOutcome?.("unknown");
      return;
    }
    setRetained(null);
    const text = await response.text().catch(() => "");
    const body = parseBody(text);
    if (!response.ok) {
      setStatus({
        kind: "error",
        message: messageFromResponseBody(response.status, body),
      });
      onOutcome?.("rejected");
      return;
    }
    setStatus({ kind: "success", message: successMessage(command) });
    onOutcome?.("ok");
    router.refresh();
  }

  return {
    status,
    busy: status.kind === "loading" || retained !== null,
    submit,
    retry: () =>
      retained
        ? submit(retained.command, retained.onOutcome, retained.key)
        : undefined,
    discard: () => {
      setRetained(null);
      setStatus({ kind: "idle" });
      router.refresh();
    },
  };
}

function successMessage(command: PayloadOperatorCommand): string {
  if (command.type === "application.lifecycle.transition")
    return command.input.action === "activate"
      ? "Application activated."
      : "Application paused.";
  return "Kill switches updated.";
}

// Keep non-JSON error bodies (proxy pages, plain-text limits) as the message.
function parseBody(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { message: text.slice(0, 300) };
  }
}

function CommandStatusLine({
  command,
}: {
  command: ReturnType<typeof useWorkspaceCommand>;
}) {
  const { status } = command;
  const tone = {
    idle: "",
    loading: "text-lantern-muted",
    success: "text-lantern-muted",
    error: "text-red-800",
    unknown: "text-amber-800",
  }[status.kind];
  // Only text sits in the live region; recovery buttons are siblings so a
  // status change does not re-announce them.
  return (
    <div className="text-sm">
      <p role="status" aria-live="polite" className={tone}>
        {status.kind === "loading" ? "Sending…" : null}
        {status.kind === "success" ||
        status.kind === "error" ||
        status.kind === "unknown"
          ? status.message
          : null}
      </p>
      {status.kind === "unknown" ? (
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void command.retry()}
            className="rounded-md border border-lantern-line-strong bg-white px-2.5 py-1 text-xs font-semibold text-lantern-ink hover:bg-lantern-moss/10"
          >
            Retry same request
          </button>
          <button
            type="button"
            onClick={command.discard}
            className="rounded-md px-2.5 py-1 text-xs font-semibold text-lantern-moss underline"
          >
            Reload state
          </button>
        </div>
      ) : null}
    </div>
  );
}

function ConfirmPanel({
  question,
  detail,
  confirmLabel,
  disabled,
  onConfirm,
  onCancel,
}: {
  question: string;
  detail: string;
  confirmLabel: string;
  disabled: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      role="group"
      aria-label={question}
      className="mt-3 rounded-xl border border-amber-700/25 bg-amber-50 px-4 py-3 text-sm"
    >
      <p className="font-semibold text-lantern-ink">{question}</p>
      <p className="mt-1 text-lantern-muted">{detail}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={disabled}
          onClick={onConfirm}
          className="rounded-md bg-lantern-moss px-3.5 py-2 text-sm font-semibold text-white hover:bg-lantern-ink disabled:cursor-not-allowed disabled:opacity-60"
        >
          {confirmLabel}
        </button>
        <button
          type="button"
          autoFocus
          onClick={onCancel}
          className="rounded-md border border-lantern-line-strong bg-white px-3.5 py-2 text-sm font-semibold text-lantern-ink hover:bg-lantern-moss/10"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

function WorkspaceLifecycle({ overview }: { overview: ApplicationOverview }) {
  const command = useWorkspaceCommand();
  const [confirming, setConfirming] = useState(false);
  const canActivate = overview.onboardingState === "valid";
  const canPause = overview.onboardingState === "active";

  function transition(action: "activate" | "pause") {
    setConfirming(false);
    void command.submit({
      type: "application.lifecycle.transition",
      applicationId: overview.id as ApplicationId,
      input: { action },
    });
  }

  return (
    <div className="flex flex-col gap-2 sm:items-end">
      <div className="flex flex-wrap items-center gap-2">
        {canActivate && !confirming ? (
          <button
            type="button"
            data-command={`activate-${overview.id}`}
            disabled={command.busy}
            onClick={() => setConfirming(true)}
            className="rounded-md bg-lantern-moss px-3.5 py-2 text-sm font-semibold text-white hover:bg-lantern-ink disabled:cursor-not-allowed disabled:opacity-60"
          >
            Activate…
          </button>
        ) : null}
        {canPause ? (
          <button
            type="button"
            data-command={`pause-${overview.id}`}
            disabled={command.busy}
            onClick={() => transition("pause")}
            className="rounded-md border border-lantern-line-strong bg-white px-3.5 py-2 text-sm font-semibold text-lantern-ink hover:bg-lantern-moss/10 disabled:cursor-not-allowed disabled:opacity-60"
          >
            Pause
          </button>
        ) : null}
      </div>
      {canActivate && confirming ? (
        <ConfirmPanel
          question={`Activate ${overview.name}?`}
          detail="Kill switches, budgets and approvals still apply after activation. While it is active, Pause stays available here."
          confirmLabel="Confirm activation"
          disabled={command.busy}
          onConfirm={() => transition("activate")}
          onCancel={() => setConfirming(false)}
        />
      ) : null}
      <CommandStatusLine command={command} />
    </div>
  );
}

function KillSwitches({ overview }: { overview: ApplicationOverview }) {
  const command = useWorkspaceCommand();
  // Switches show server-confirmed state only, never an optimistic guess.
  // `undetermined` holds fields an unconfirmed update may have changed; they
  // stay so across further unknown outcomes until a confirmed write or fresh
  // server state. Both live in one state so updates compare current values.
  const [view, setView] = useState<{
    controls: Controls;
    undetermined: ReadonlySet<keyof Controls>;
  }>({
    controls: overview.controls,
    undetermined: new Set<keyof Controls>(),
  });
  const [synced, setSynced] = useState(overview.controls);
  const [pendingEnable, setPendingEnable] = useState<keyof Controls | null>(
    null,
  );
  if (synced !== overview.controls) {
    setSynced(overview.controls);
    setView({ controls: overview.controls, undetermined: new Set() });
  }
  const { controls, undetermined } = view;

  async function update(next: Controls) {
    setPendingEnable(null);
    await command.submit(
      {
        type: "application.controls.update",
        applicationId: overview.id as ApplicationId,
        input: next,
      },
      (outcome) => {
        if (outcome === "ok") {
          // A full controls write: every field is now confirmed.
          setView({ controls: next, undetermined: new Set() });
        } else if (outcome === "unknown") {
          setView((current) => ({
            controls: current.controls,
            undetermined: new Set([
              ...current.undetermined,
              ...controlFields.filter(
                (field) => next[field] !== current.controls[field],
              ),
            ]),
          }));
        }
      },
    );
  }

  // Show an undetermined field as possibly on, so it can still be turned
  // off, and send it as off in any further update, so nothing re-enables.
  const unknown = (field: keyof Controls) => undetermined.has(field);
  const mayBeOn = (field: keyof Controls) => controls[field] || unknown(field);
  const offBase = () =>
    Object.fromEntries(
      controlFields.map((field) => [field, controls[field] && !unknown(field)]),
    ) as Controls;
  const allOff = controlFields.every((field) => !mayBeOn(field));
  function controlState(field: keyof Controls): "On" | "Off" | "Unknown" {
    if (unknown(field)) return "Unknown";
    return controls[field] ? "On" : "Off";
  }

  return (
    <fieldset className="rounded-2xl border border-lantern-line bg-lantern-surface px-4 py-3">
      <legend className="px-1 text-xs font-semibold uppercase tracking-[0.14em] text-lantern-muted">
        Kill switches
      </legend>
      <p className="text-sm text-lantern-muted">
        {allOff
          ? "All off: no model, external or publishing work can run for this application."
          : "Turning a switch off takes effect immediately. Turning one on asks for confirmation."}
      </p>
      <div className="flex flex-wrap gap-x-6 gap-y-2 pt-2 text-sm">
        {controlFields.map((field) => (
          <KillSwitch
            key={field}
            label={controlCopy[field].label}
            name={`command-control-${controlCopy[field].slug}-${overview.id}`}
            checked={mayBeOn(field)}
            state={controlState(field)}
            // Off is the safe direction, so it stays usable even while an
            // earlier outcome is unknown; enabling waits for that to resolve.
            disabled={
              command.status.kind === "loading" ||
              (!mayBeOn(field) && command.busy)
            }
            onChange={(checked) => {
              if (checked) setPendingEnable(field);
              else void update({ ...offBase(), [field]: false });
            }}
          />
        ))}
      </div>
      {pendingEnable ? (
        <ConfirmPanel
          question={`Turn on ${controlCopy[pendingEnable].label.toLowerCase()} for ${overview.name}?`}
          detail={`${controlCopy[pendingEnable].effect} Budgets and approvals still apply.`}
          confirmLabel={`Turn on ${controlCopy[pendingEnable].label.toLowerCase()}`}
          disabled={command.busy}
          onConfirm={() => void update({ ...offBase(), [pendingEnable]: true })}
          onCancel={() => setPendingEnable(null)}
        />
      ) : null}
      <div className="mt-2">
        <CommandStatusLine command={command} />
      </div>
    </fieldset>
  );
}

function KillSwitch({
  label,
  name,
  checked,
  state,
  disabled,
  onChange,
}: {
  label: string;
  name: string;
  checked: boolean;
  state: "On" | "Off" | "Unknown";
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
      <span
        className={`text-xs font-semibold ${state === "Unknown" ? "text-amber-800" : "text-lantern-muted"}`}
      >
        {state}
      </span>
    </label>
  );
}
