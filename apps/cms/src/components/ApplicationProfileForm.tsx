"use client";

import { useRef, useState } from "react";
import type { SubmitEvent } from "react";
import { useRouter } from "next/navigation";
import type { ApplicationSetup } from "@lantern/db";
import {
  ApplicationConfigurationSchema,
  ApplicationIdSchema,
  IdempotencyKeySchema,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import { submitLanternCommand } from "../lantern-command-endpoint";
import {
  applicationProfileFields,
  applyApplicationProfileFields,
  parseApplicationProfileJson,
  type ApplicationProfileFields,
} from "../operator-ui/application-profile";
import {
  messageFromResponseBody,
  isOutcomeUnknown,
  type CommandStatus,
} from "../operator-ui/command-response";

const fieldClass =
  "w-full rounded-xl border border-lantern-line-strong bg-white px-3 py-2 text-sm focus:border-lantern-moss focus:outline-none disabled:opacity-60";
const buttonClass =
  "rounded-md bg-lantern-moss px-3.5 py-2 text-sm font-semibold text-white hover:bg-lantern-ink disabled:cursor-not-allowed disabled:opacity-60";

type RetainedSubmission = {
  fingerprint: string;
  idempotencyKey: ReturnType<typeof IdempotencyKeySchema.parse>;
  frozen: boolean;
};

export function ApplicationProfileForm({ setup }: { setup: ApplicationSetup }) {
  const router = useRouter();
  const initialConfiguration = ApplicationConfigurationSchema.parse(
    setup.configuration,
  );
  const [advancedJson, setAdvancedJson] = useState(() =>
    JSON.stringify(initialConfiguration, null, 2),
  );
  const [lastValidConfiguration, setLastValidConfiguration] =
    useState(initialConfiguration);
  const [guidedFields, setGuidedFields] = useState(() =>
    applicationProfileFields(initialConfiguration),
  );
  const [guidedDraft, setGuidedDraft] = useState(false);
  const [status, setStatus] = useState<CommandStatus>({ kind: "idle" });
  const submitting = useRef(false);
  const retained = useRef<RetainedSubmission | null>(null);

  const parsed = parseApplicationProfileJson(advancedJson);
  const fields = parsed.ok ? guidedFields : guidedDraft ? guidedFields : null;
  const frozen = retained.current?.frozen === true;
  const editingDisabled = status.kind === "loading" || frozen;

  function updateBasic(update: Partial<ApplicationProfileFields>): void {
    if ((!parsed.ok && !guidedDraft) || editingDisabled) return;
    try {
      const baseConfiguration = parsed.ok
        ? parsed.configuration
        : lastValidConfiguration;
      const next = applyApplicationProfileFields(baseConfiguration, {
        ...guidedFields,
        ...update,
      });
      const nextFields = { ...guidedFields, ...update };
      setAdvancedJson(JSON.stringify(next, null, 2));
      setGuidedFields(nextFields);
      const validated = parseApplicationProfileJson(JSON.stringify(next));
      if (validated.ok) {
        setLastValidConfiguration(validated.configuration);
        setGuidedDraft(false);
      } else {
        setGuidedDraft(true);
      }
      setStatus({ kind: "idle" });
    } catch (error) {
      setStatus({
        kind: "error",
        message:
          error instanceof Error
            ? error.message
            : "Invalid application profile",
      });
    }
  }

  function editAdvancedJson(value: string): void {
    if (editingDisabled) return;
    setAdvancedJson(value);
    const next = parseApplicationProfileJson(value);
    if (next.ok) {
      setLastValidConfiguration(next.configuration);
      setGuidedFields(applicationProfileFields(next.configuration));
      setGuidedDraft(false);
      setStatus({ kind: "idle" });
    } else {
      setGuidedDraft(false);
    }
  }

  async function submit(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submitting.current || status.kind === "loading") return;
    const validation = parseApplicationProfileJson(advancedJson);
    if (!validation.ok) {
      setStatus({ kind: "error", message: validation.message });
      return;
    }
    const canonical = ApplicationConfigurationSchema.safeParse(
      validation.configuration,
    );
    if (!canonical.success) {
      setStatus({ kind: "error", message: canonical.error.message });
      return;
    }

    const fingerprint = JSON.stringify(canonical.data);
    let attempt = retained.current;
    if (attempt?.frozen && attempt.fingerprint !== fingerprint) return;
    if (attempt?.fingerprint !== fingerprint) {
      attempt = {
        fingerprint,
        idempotencyKey: IdempotencyKeySchema.parse(crypto.randomUUID()),
        frozen: false,
      };
      retained.current = attempt;
    }

    const command: PayloadOperatorCommand = {
      type: "application.configuration.update",
      applicationId: ApplicationIdSchema.parse(setup.id),
      input: { configuration: canonical.data },
    };
    submitting.current = true;
    setStatus({ kind: "loading" });
    try {
      const response = await submitLanternCommand(
        command,
        attempt.idempotencyKey,
      );
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        if (isOutcomeUnknown({ ok: false, status: response.status })) {
          attempt.frozen = true;
          retained.current = attempt;
        } else {
          retained.current = null;
          if (response.status === 409) router.refresh();
        }
        setStatus({
          kind: "error",
          message: messageFromResponseBody(response.status, body),
        });
        return;
      }
      retained.current = null;
      setLastValidConfiguration(canonical.data);
      setStatus({ kind: "success", message: "Application profile saved." });
      router.refresh();
    } catch (error) {
      attempt.frozen = true;
      retained.current = attempt;
      setStatus({
        kind: "error",
        message:
          error instanceof Error
            ? `${error.message} The request is retained; retry with the same profile.`
            : "The outcome is unknown. The request is retained; retry with the same profile.",
      });
    } finally {
      submitting.current = false;
    }
  }

  return (
    <form
      className="space-y-5"
      onSubmit={(event) => void submit(event)}
      data-section={`command-configuration-${setup.id}`}
      data-application-id={setup.id}
    >
      <header className="space-y-1">
        <h3 className="font-semibold">Application profile · {setup.name}</h3>
        <p className="text-sm text-lantern-muted">
          Edit common product settings below, or use advanced JSON. Policy and
          role references name existing revisions; this form never creates or
          approves them.
        </p>
      </header>

      {fields ? (
        <fieldset disabled={editingDisabled} className="space-y-4">
          <legend className="font-medium">Product and lifecycle</legend>
          <label className="block space-y-1 text-sm">
            <span>Product summary</span>
            <textarea
              value={fields.productSummary}
              onChange={(event) =>
                updateBasic({ productSummary: event.target.value })
              }
              maxLength={2000}
              required
              rows={3}
              className={fieldClass}
              data-field="product-summary"
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span>GA4 property ID</span>
            <input
              value={fields.ga4PropertyId ?? ""}
              onChange={(event) =>
                updateBasic({ ga4PropertyId: event.target.value })
              }
              inputMode="numeric"
              pattern="[1-9][0-9]*"
              maxLength={30}
              className={fieldClass}
              data-field="ga4-property-id"
            />
            <span className="text-lantern-muted">
              Use the numeric property ID, not a measurement ID starting with
              G-. Keep the credential in its secret reference.
            </span>
          </label>
          <label className="block space-y-1 text-sm">
            <span>Verified product claims</span>
            <textarea
              value={fields.verifiedProductClaims ?? ""}
              onChange={(event) =>
                updateBasic({ verifiedProductClaims: event.target.value })
              }
              maxLength={9030}
              rows={4}
              className={fieldClass}
              data-field="verified-product-claims"
            />
            <span className="text-lantern-muted">
              One verified factual claim per line. Saving confirms these claims
              for marketing; do not copy unverified model suggestions.
            </span>
          </label>
          <label className="block space-y-1 text-sm">
            <span>Lifecycle stage</span>
            <select
              value={fields.lifecycleStage}
              onChange={(event) =>
                updateBasic({
                  lifecycleStage: event.target
                    .value as ApplicationProfileFields["lifecycleStage"],
                })
              }
              className={fieldClass}
              data-field="lifecycle-stage"
            >
              <option value="idea">Idea</option>
              <option value="prelaunch">Prelaunch</option>
              <option value="launched">Launched</option>
              <option value="growth">Growth</option>
              <option value="maintenance">Maintenance</option>
              <option value="sunset">Sunset</option>
            </select>
          </label>
          <div className="space-y-2 text-sm">
            <span className="font-medium">Platforms</span>
            {(["ios", "android", "web"] as const).map((platform) => (
              <label key={platform} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={fields.platforms.includes(platform)}
                  onChange={(event) =>
                    updateBasic({
                      platforms: event.target.checked
                        ? [...fields.platforms, platform]
                        : fields.platforms.filter((item) => item !== platform),
                    })
                  }
                  data-platform={platform}
                />
                {platform === "ios"
                  ? "iOS"
                  : platform === "android"
                    ? "Android"
                    : "Web"}
              </label>
            ))}
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <TextField
              label="iOS bundle identifier"
              value={fields.iosBundleId}
              onChange={(value) => updateBasic({ iosBundleId: value })}
            />
            <TextField
              label="Android package name"
              value={fields.androidPackageName}
              onChange={(value) => updateBasic({ androidPackageName: value })}
            />
          </div>

          <fieldset className="space-y-3 rounded-lg border border-lantern-line p-3">
            <legend className="px-1 font-medium">First product goal</legend>
            <p className="text-xs text-lantern-muted">
              The first goal is edited here; additional goals remain unchanged.
            </p>
            <div className="grid gap-3 md:grid-cols-2">
              <TextField
                label="Goal slug"
                value={fields.goalSlug}
                onChange={(value) => updateBasic({ goalSlug: value })}
              />
              <TextField
                label="Goal title"
                value={fields.goalTitle}
                onChange={(value) => updateBasic({ goalTitle: value })}
              />
              <TextField
                label="Target metric"
                value={fields.goalTargetMetric}
                onChange={(value) => updateBasic({ goalTargetMetric: value })}
              />
            </div>
            <TextField
              label="Goal description"
              value={fields.goalDescription}
              onChange={(value) => updateBasic({ goalDescription: value })}
              multiline
            />
          </fieldset>

          <fieldset className="grid gap-3 rounded-lg border border-lantern-line p-3 md:grid-cols-2">
            <legend className="px-1 font-medium">
              Policy and role references
            </legend>
            <TextField
              label="Product policy revision"
              value={fields.productPolicyRevision}
              onChange={(value) =>
                updateBasic({ productPolicyRevision: value })
              }
            />
            <TextField
              label="Marketing role-pack revision"
              value={fields.marketingRoleRevision}
              onChange={(value) =>
                updateBasic({ marketingRoleRevision: value })
              }
            />
            {!fields.productPolicyRevision ? (
              <p className="text-xs text-lantern-muted md:col-span-2">
                No product policy revision is configured. Enter an existing
                revision when one is available; saving will not invent one.
              </p>
            ) : null}
          </fieldset>
        </fieldset>
      ) : (
        <div className="space-y-2" role="alert">
          <p className="text-sm text-red-700">
            Advanced JSON is invalid. Fix it below or explicitly discard the
            invalid draft before editing the guided fields.
          </p>
          <button
            type="button"
            className="rounded-md border border-lantern-line-strong bg-white px-3.5 py-2 text-sm font-semibold"
            onClick={() => {
              setAdvancedJson(JSON.stringify(lastValidConfiguration, null, 2));
              setGuidedFields(applicationProfileFields(lastValidConfiguration));
              setGuidedDraft(false);
              setStatus({ kind: "idle" });
            }}
            disabled={editingDisabled}
            data-action="discard-invalid-profile-json"
          >
            Discard invalid JSON draft
          </button>
        </div>
      )}

      <details>
        <summary className="cursor-pointer text-sm font-medium">
          Advanced profile JSON
        </summary>
        <label className="block space-y-1 text-sm">
          <span>Application profile (JSON)</span>
          <textarea
            id={`command-configuration-${setup.id}`}
            name={`command-configuration-${setup.id}`}
            value={advancedJson}
            onChange={(event) => editAdvancedJson(event.target.value)}
            rows={14}
            spellCheck={false}
            disabled={editingDisabled}
            className={fieldClass}
            data-field="advanced-json"
          />
        </label>
      </details>
      {frozen ? (
        <p className="text-sm text-red-700" role="alert">
          The previous outcome is unknown. This profile is frozen so a retry
          sends the same request and idempotency key.
        </p>
      ) : null}
      <button
        type="submit"
        className={buttonClass}
        data-command={`update-configuration-${setup.id}`}
        disabled={status.kind === "loading" || !parsed.ok}
      >
        {status.kind === "loading"
          ? "Saving…"
          : frozen
            ? "Retry retained save"
            : "Validate and save profile"}
      </button>
      {status.kind === "success" || status.kind === "error" ? (
        <p
          aria-live="polite"
          className={
            status.kind === "error"
              ? "text-sm text-red-700"
              : "text-sm text-lantern-muted"
          }
        >
          {status.message}
        </p>
      ) : null}
    </form>
  );
}

function TextField({
  label,
  value,
  onChange,
  multiline = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  multiline?: boolean;
}) {
  return (
    <label className="block space-y-1 text-sm">
      <span>{label}</span>
      {multiline ? (
        <textarea
          value={value}
          onChange={(event) => onChange(event.target.value)}
          maxLength={2000}
          rows={3}
          className={fieldClass}
        />
      ) : (
        <input
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className={fieldClass}
        />
      )}
    </label>
  );
}
