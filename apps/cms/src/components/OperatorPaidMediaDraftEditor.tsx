"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  PaidMediaDraftSpecSchema,
  PAID_MEDIA_PROVIDER_PREVIEW_EVIDENCE_SOURCE,
  type ApplicationId,
  type PaidMediaDraftSpec,
  type PayloadOperatorCommand,
} from "@lantern/contracts";
import type {
  PaidMediaBinding,
  PaidMediaDraftCatalog,
  PaidMediaDraftSummary,
} from "@lantern/db";
import { submitLanternCommand } from "../lantern-command-endpoint";
import { Card } from "../operator-ui/card";
import { formatCurrencyMicros } from "../operator-ui/money";
import { OperatorPaidMediaDraftStarter } from "./OperatorPaidMediaDraftStarter";

type Preview = {
  spec: PaidMediaDraftSpec;
  previewSha256: string;
  simulation: {
    decision: "eligible" | "rejected";
    reasonCodes: string[];
    effectiveWorstCaseSpendMicros: string | null;
  };
  providerDraftReadiness: {
    provider: string;
    adapterVersion: string;
    completeDraftRepresentable: false;
    campaignShell: {
      tool: string;
      input: Record<string, string | number | string[]>;
      sha256: string;
    } | null;
    mappedFields: string[];
    unmappedFields: string[];
    blockers: string[];
  };
};

type ProviderShellPreview = {
  evidenceId?: string;
  draftId: string;
  revisionId: string;
  previewSha256: string;
  applied: false;
  completeDraftRepresentable: false;
  providerPreview: {
    summary: string;
    changes: string[];
    coercions: string[];
    serverValidated: boolean;
  };
  unmappedFields: string[];
};

type ProviderShellPreviewResponse = ProviderShellPreview & {
  evidenceId: string;
  draftStateAtResponse: {
    currentRevisionId: string | null;
    withdrawn: boolean;
    revisionStillCurrent: boolean;
  };
};

type ProviderPreviewEvidence = {
  id: string;
  applicationId: string;
  source: typeof PAID_MEDIA_PROVIDER_PREVIEW_EVIDENCE_SOURCE;
  createdAt: string;
  content: ProviderShellPreview;
};

type ProviderPreviewHistoryResponse = {
  currentRevisionId: string;
  withdrawn: boolean;
  evidence: ProviderPreviewEvidence[];
};

const buttonClass =
  "rounded-md bg-lantern-moss px-3.5 py-2 text-sm font-semibold text-white disabled:opacity-60";
const providerPreviewCommand = "paid_media.draft.provider_preview" as const;

/** JSON is deliberate here: the versioned spec has nested targeting and measurement fields. */
export function OperatorPaidMediaDraftEditor({
  applicationId,
  drafts,
  bindings,
  catalog,
}: {
  applicationId: string;
  drafts: readonly PaidMediaDraftSummary[];
  bindings: readonly PaidMediaBinding[];
  catalog: PaidMediaDraftCatalog;
}) {
  const router = useRouter();
  const [rawSpec, setRawSpec] = useState("");
  const [targetDraftId, setTargetDraftId] = useState("");
  const [withdrawReason, setWithdrawReason] = useState("");
  const [preview, setPreview] = useState<{
    rawSpec: string;
    value: Preview;
  } | null>(null);
  const [providerShellPreview, setProviderShellPreview] =
    useState<ProviderShellPreviewResponse | null>(null);
  const [providerPreviewHistory, setProviderPreviewHistory] = useState<{
    draftId: string;
    pageRevisionId: string;
    pageWithdrawn: boolean;
    result: ProviderPreviewHistoryResponse;
  } | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const retryIds = useRef(new Map<string, string>());
  const selectedDraft = drafts.find((draft) => draft.draftId === targetDraftId);
  const target =
    selectedDraft?.state === "withdrawn" ? undefined : selectedDraft;
  const selectedDraftUnavailable = targetDraftId !== "" && !target;
  const currentPreview =
    !selectedDraftUnavailable && preview?.rawSpec === rawSpec
      ? preview.value
      : null;
  const currentProviderShellPreview =
    target &&
    providerShellPreview?.draftId === target.draftId &&
    providerShellPreview.revisionId === target.revisionId &&
    providerShellPreview.draftStateAtResponse.revisionStillCurrent &&
    (providerPreviewHistory?.result.currentRevisionId ?? target.revisionId) ===
      target.revisionId
      ? providerShellPreview
      : null;
  const currentProviderPreviewHistory =
    selectedDraft &&
    providerPreviewHistory?.draftId === selectedDraft.draftId &&
    providerPreviewHistory.pageRevisionId === selectedDraft.revisionId &&
    providerPreviewHistory.pageWithdrawn ===
      (selectedDraft.state === "withdrawn")
      ? providerPreviewHistory.result
      : null;

  function requestIdFor(retryKey: string): string {
    const requestId = retryIds.current.get(retryKey) ?? crypto.randomUUID();
    retryIds.current.set(retryKey, requestId);
    return requestId;
  }

  async function submit(command: PayloadOperatorCommand, retryKey?: string) {
    setBusy(true);
    setMessage("");
    try {
      const response = await submitLanternCommand(command);
      const body = (await response.json().catch(() => null)) as {
        result?: unknown;
        error?: string;
        message?: string;
        reason?: string;
        kind?: string;
        reasonCodes?: string[];
        issues?: { message: string }[];
      } | null;
      if (!response.ok) {
        if (retryKey && response.status < 500)
          retryIds.current.delete(retryKey);
        setMessage(
          body?.reasonCodes?.join(", ") ??
            body?.issues?.map((issue) => issue.message).join("; ") ??
            body?.message ??
            body?.reason ??
            body?.kind ??
            body?.error ??
            `Command failed (${String(response.status)})`,
        );
        return null;
      }
      if (body?.result === null || body?.result === undefined) {
        setMessage(
          "Command returned no result; outcome uncertain. Retry the same operation.",
        );
        return null;
      }
      if (retryKey) retryIds.current.delete(retryKey);
      return body.result;
    } catch (error) {
      if (command.type === providerPreviewCommand) {
        setMessage(
          "Provider preview did not return a result. No campaign was created; you may retry.",
        );
      } else {
        setMessage(
          error instanceof Error
            ? `${error.message} — result uncertain; retry the same operation.`
            : "Result uncertain; retry the same operation.",
        );
      }
      return null;
    } finally {
      setBusy(false);
    }
  }

  function parseSpec(): PaidMediaDraftSpec | null {
    if (selectedDraftUnavailable) {
      setMessage(
        "The selected draft is no longer current. Choose an operation again.",
      );
      return null;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(rawSpec) as unknown;
    } catch {
      setMessage("Enter a valid JSON draft specification.");
      return null;
    }
    const parsed = PaidMediaDraftSpecSchema.safeParse(raw);
    if (!parsed.success) {
      setMessage(
        parsed.error.issues
          .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
          .join("; "),
      );
      return null;
    }
    if (
      target &&
      (parsed.data.bindingId !== target.bindingId ||
        parsed.data.campaignId !== target.campaignId)
    ) {
      setMessage("A revision must retain the draft's binding and campaign.");
      return null;
    }
    return parsed.data;
  }

  async function previewDraft() {
    const spec = parseSpec();
    if (!spec) return;
    setPreview(null);
    const result = (await submit({
      type: "paid_media.draft.preview",
      applicationId: applicationId as ApplicationId,
      input: { spec },
    })) as Preview | null;
    if (!result) return;
    if (!isPreview(result)) {
      setMessage("Preview response was incomplete; do not save this draft.");
      return;
    }
    setPreview({ rawSpec, value: result });
    setMessage(
      result.simulation.decision === "eligible"
        ? "Eligible local preview. Saving still rechecks current authority and spend."
        : `Rejected: ${result.simulation.reasonCodes.join(", ")}`,
    );
  }

  async function saveDraft() {
    if (currentPreview?.simulation.decision !== "eligible") return;
    const spec = parseSpec();
    if (!spec) return;
    const retryKey = `${target?.draftId ?? "new"}:${String(target?.revision ?? 0)}:${JSON.stringify(spec)}`;
    const requestId = requestIdFor(retryKey);
    const command: PayloadOperatorCommand = target
      ? {
          type: "paid_media.draft.revise",
          applicationId: applicationId as ApplicationId,
          draftId: target.draftId,
          input: { requestId, expectedCurrentRevision: target.revision, spec },
        }
      : {
          type: "paid_media.draft.create",
          applicationId: applicationId as ApplicationId,
          input: { requestId, spec },
        };
    if (await submit(command, retryKey)) {
      setPreview(null);
      setProviderShellPreview(null);
      setProviderPreviewHistory(null);
      setMessage("Local draft saved. It cannot deliver ads or reserve spend.");
      router.refresh();
    }
  }

  async function withdrawDraft() {
    if (!target || !withdrawReason.trim()) return;
    const retryKey = `withdraw:${target.draftId}:${String(target.revision)}:${withdrawReason.trim()}`;
    const requestId = requestIdFor(retryKey);
    if (
      await submit(
        {
          type: "paid_media.draft.withdraw",
          applicationId: applicationId as ApplicationId,
          draftId: target.draftId,
          input: {
            requestId,
            expectedCurrentRevision: target.revision,
            reason: withdrawReason.trim(),
          },
        },
        retryKey,
      )
    ) {
      setTargetDraftId("");
      setWithdrawReason("");
      setPreview(null);
      setProviderShellPreview(null);
      setProviderPreviewHistory(null);
      setMessage("Local draft withdrawn; the history remains available.");
      router.refresh();
    }
  }

  async function previewSavedShell() {
    if (!target) return;
    setProviderShellPreview(null);
    const result = await submit({
      type: providerPreviewCommand,
      applicationId: applicationId as ApplicationId,
      draftId: target.draftId,
      input: { expectedRevisionId: target.revisionId },
    });
    if (!result) return;
    if (!isProviderShellPreview(result, target)) {
      setMessage(
        "Provider preview response was incomplete; no campaign was created.",
      );
      return;
    }
    setProviderShellPreview(result);
    setProviderPreviewHistory(null);
    setMessage(
      result.draftStateAtResponse.revisionStillCurrent
        ? "Paused-shell preview recorded. Check whether validation reached the provider below; no campaign was created. Reload history to inspect the evidence."
        : "Paused-shell preview recorded, but the draft changed or was withdrawn during validation. This result is historical only. Refresh before another preview; no campaign was created.",
    );
  }

  async function loadProviderPreviewHistory() {
    if (!selectedDraft) return;
    setProviderPreviewHistory(null);
    const result = await submit({
      type: "paid_media.draft.provider_preview_history",
      applicationId: applicationId as ApplicationId,
      draftId: selectedDraft.draftId,
    });
    if (result === null) return;
    if (
      !isProviderPreviewHistory(result, applicationId, selectedDraft.draftId)
    ) {
      setMessage(
        "Saved preview history was incomplete; nothing was displayed.",
      );
      return;
    }
    setProviderPreviewHistory({
      draftId: selectedDraft.draftId,
      pageRevisionId: selectedDraft.revisionId,
      pageWithdrawn: selectedDraft.state === "withdrawn",
      result,
    });
    if (
      result.currentRevisionId !== selectedDraft.revisionId ||
      result.withdrawn !== (selectedDraft.state === "withdrawn")
    ) {
      setMessage(
        "Draft authority changed since this page loaded. Refresh before another preview; saved evidence remains historical.",
      );
    } else if (result.evidence.length === 0) {
      setMessage(
        "No saved provider previews for this draft. This is not a validation result.",
      );
    } else {
      setMessage(
        `Loaded ${String(result.evidence.length)} saved provider preview${result.evidence.length === 1 ? "" : "s"}. Historical records do not approve a current draft.`,
      );
    }
  }

  return (
    <Card>
      <div className="space-y-3">
        {!selectedDraftUnavailable ? (
          <OperatorPaidMediaDraftStarter
            bindings={bindings}
            catalog={catalog}
            onSpec={(spec) => {
              setRawSpec(JSON.stringify(spec, null, 2));
              setPreview(null);
              setMessage(
                "Draft specification prepared. Preview before saving.",
              );
            }}
          />
        ) : null}
        <p className="text-sm text-lantern-muted">
          Paste a complete, versioned draft spec as JSON. Only aggregate
          targeting criteria are allowed. Preview checks approved creative,
          tracking, measurement, reconciliation, and worst-case spend. Nothing
          here contacts an ad provider.
        </p>
        <label className="block text-sm">
          Operation
          <select
            className="mt-1 w-full rounded-xl border border-lantern-line-strong bg-white px-3 py-2"
            value={targetDraftId}
            onChange={(event) => {
              setTargetDraftId(event.target.value);
              setPreview(null);
              setProviderShellPreview(null);
              setProviderPreviewHistory(null);
            }}
          >
            <option value="">Create a new local draft</option>
            {drafts.map((draft) => (
              <option key={draft.draftId} value={draft.draftId}>
                {draft.state === "withdrawn" ? "Inspect withdrawn" : "Revise"}{" "}
                campaign {draft.campaignId} · revision {draft.revision}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm">
          Draft specification (JSON)
          <textarea
            className="mt-1 min-h-56 w-full rounded-xl border border-lantern-line-strong bg-white px-3 py-2 font-mono text-xs"
            value={rawSpec}
            disabled={selectedDraftUnavailable}
            onChange={(event) => {
              setRawSpec(event.target.value);
              setPreview(null);
            }}
            spellCheck={false}
            placeholder='{"bindingId":"…","campaignId":"…","objective":"app_install",…}'
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <button
            className={buttonClass}
            type="button"
            onClick={() => void previewDraft()}
            disabled={busy || !rawSpec.trim() || selectedDraftUnavailable}
          >
            Preview locally
          </button>
          <button
            className={buttonClass}
            type="button"
            onClick={() => void saveDraft()}
            disabled={
              busy ||
              selectedDraftUnavailable ||
              currentPreview?.simulation.decision !== "eligible"
            }
          >
            Save eligible draft
          </button>
        </div>
        {selectedDraftUnavailable ? (
          <p className="text-sm text-orange-800" role="status">
            {selectedDraft?.state === "withdrawn"
              ? "This draft is withdrawn. Editing and validation are disabled; saved preview history remains available."
              : "The selected draft is no longer current. Choose an operation again."}
          </p>
        ) : null}
        {currentPreview ? (
          <div
            className="rounded-xl border border-lantern-line p-3 text-sm"
            role="status"
          >
            <p className="font-medium">
              {currentPreview.simulation.decision === "eligible"
                ? "Eligible"
                : "Rejected"}{" "}
              · preview {currentPreview.previewSha256.slice(0, 12)}
            </p>
            <p>
              Worst-case spend:{" "}
              {currentPreview.simulation.effectiveWorstCaseSpendMicros === null
                ? "unknown"
                : formatCurrencyMicros(
                    currentPreview.simulation.effectiveWorstCaseSpendMicros,
                    currentPreview.spec.currency,
                  )}
            </p>
            {currentPreview.simulation.reasonCodes.length > 0 ? (
              <p>Reasons: {currentPreview.simulation.reasonCodes.join(", ")}</p>
            ) : null}
            <div className="mt-3 border-t border-lantern-line pt-3">
              <p className="font-medium">Remote draft handoff: blocked</p>
              <p>
                {currentPreview.providerDraftReadiness.adapterVersion} can only
                describe a partial campaign shell. Nothing was sent to the ad
                provider.
              </p>
              {currentPreview.providerDraftReadiness.campaignShell ? (
                <details className="mt-2">
                  <summary className="cursor-pointer">
                    Inspect partial campaign-shell mapping
                  </summary>
                  <p>
                    Tool:{" "}
                    {currentPreview.providerDraftReadiness.campaignShell.tool}
                    {" · "}mapping{" "}
                    {currentPreview.providerDraftReadiness.campaignShell.sha256.slice(
                      0,
                      12,
                    )}
                  </p>
                  <p>
                    Mapped:{" "}
                    {currentPreview.providerDraftReadiness.mappedFields.join(
                      ", ",
                    )}
                  </p>
                  <pre className="mt-2 overflow-x-auto whitespace-pre-wrap text-xs">
                    {JSON.stringify(
                      currentPreview.providerDraftReadiness.campaignShell.input,
                      null,
                      2,
                    )}
                  </pre>
                </details>
              ) : (
                <p>No safe campaign-shell mapping for this specification.</p>
              )}
              <p>
                Missing from provider create:{" "}
                {currentPreview.providerDraftReadiness.unmappedFields.join(
                  ", ",
                )}
              </p>
              <p>
                Blockers:{" "}
                {currentPreview.providerDraftReadiness.blockers.join(", ")}
              </p>
            </div>
          </div>
        ) : null}
        {target ? (
          <div className="border-t border-lantern-line pt-3">
            <p className="text-sm font-medium">
              Validate saved revision with adport
            </p>
            <p className="mt-1 text-sm text-lantern-muted">
              This asks adport to validate a paused campaign-shell preview of
              revision {target.revision}. Adport may validate with the provider
              server or return a client-side preview; the result says which.
              Unsaved JSON above is ignored. It does not create an ad or
              authorize delivery.
            </p>
            <button
              className={`${buttonClass} mt-2`}
              type="button"
              onClick={() => void previewSavedShell()}
              disabled={busy}
            >
              Preview saved shell with adport
            </button>
            {currentProviderShellPreview ? (
              <div
                className="mt-3 rounded-xl border border-lantern-line p-3 text-sm"
                role="status"
              >
                <p className="font-medium">
                  {currentProviderShellPreview.providerPreview.serverValidated
                    ? "Provider-server validated"
                    : "Client-side preview only — not provider-validated"}
                  {" · "}preview{" "}
                  {currentProviderShellPreview.previewSha256.slice(0, 12)}
                </p>
                <p>{currentProviderShellPreview.providerPreview.summary}</p>
                <ProviderPreviewChanges preview={currentProviderShellPreview} />
                <p className="font-medium">
                  Full remote draft handoff remains blocked.
                </p>
              </div>
            ) : null}
            <label className="block text-sm">
              Withdrawal reason
              <input
                className="mt-1 w-full rounded-xl border border-lantern-line-strong bg-white px-3 py-2"
                value={withdrawReason}
                onChange={(event) => setWithdrawReason(event.target.value)}
                maxLength={1000}
              />
            </label>
            <button
              className="mt-2 rounded-md border border-lantern-line-strong px-3.5 py-2 text-sm disabled:opacity-60"
              type="button"
              onClick={() => void withdrawDraft()}
              disabled={busy || !withdrawReason.trim()}
            >
              Withdraw selected local draft
            </button>
          </div>
        ) : null}
        {selectedDraft ? (
          <div className="border-t border-lantern-line pt-3">
            <button
              className="rounded-md border border-lantern-line-strong px-3.5 py-2 text-sm disabled:opacity-60"
              type="button"
              onClick={() => void loadProviderPreviewHistory()}
              disabled={busy}
            >
              Load saved preview history
            </button>
            {currentProviderPreviewHistory !== null ? (
              <ProviderPreviewHistoryList
                result={currentProviderPreviewHistory}
                pageRevisionId={selectedDraft.revisionId}
                pageWithdrawn={selectedDraft.state === "withdrawn"}
              />
            ) : null}
          </div>
        ) : null}
        {message ? (
          <p className="text-sm" role="status">
            {message}
          </p>
        ) : null}
      </div>
    </Card>
  );
}

function ProviderPreviewChanges({
  preview,
}: {
  preview: ProviderShellPreview;
}) {
  return (
    <>
      <ul className="mt-2 list-inside list-disc">
        {preview.providerPreview.changes.map((change, index) => (
          <li key={`${String(index)}:${change}`}>{change}</li>
        ))}
      </ul>
      {preview.providerPreview.coercions.length > 0 ? (
        <p>
          Provider coercions: {preview.providerPreview.coercions.join(", ")}
        </p>
      ) : null}
      {preview.unmappedFields.length > 0 ? (
        <p className="mt-2">
          Not represented in this shell: {preview.unmappedFields.join(", ")}
        </p>
      ) : null}
    </>
  );
}

function ProviderPreviewHistoryList({
  result,
  pageRevisionId,
  pageWithdrawn,
}: {
  result: ProviderPreviewHistoryResponse;
  pageRevisionId: string;
  pageWithdrawn: boolean;
}) {
  if (result.evidence.length === 0) {
    return (
      <p className="mt-2 text-sm text-lantern-muted">
        No preview evidence recorded for this draft. Validation is unknown.
      </p>
    );
  }
  return (
    <>
      <p className="mt-2 text-xs text-lantern-muted">
        Past validation observations are not a current readiness verdict or
        permission to apply a remote change.
      </p>
      {result.withdrawn !== pageWithdrawn ||
      result.currentRevisionId !== pageRevisionId ? (
        <p className="mt-2 text-sm text-orange-800">
          This draft changed since the page loaded or was withdrawn. Refresh
          before another preview.
        </p>
      ) : null}
      <ol className="mt-3 space-y-3">
        {result.evidence.map((record) => (
          <li
            key={record.id}
            className="rounded-xl border border-lantern-line p-3 text-sm"
          >
            <p className="font-medium">
              {result.withdrawn
                ? "Withdrawn draft — historical only"
                : pageWithdrawn
                  ? "Draft state changed — historical only"
                  : record.content.revisionId === result.currentRevisionId
                    ? "Current saved revision"
                    : "Earlier revision — historical only"}
              {" · "}
              {record.content.providerPreview.serverValidated
                ? "provider-server validated"
                : "client-side preview only"}
            </p>
            <p className="mt-1">{record.content.providerPreview.summary}</p>
            <p className="mt-1 text-xs text-lantern-muted">
              Recorded{" "}
              {new Date(record.createdAt)
                .toISOString()
                .slice(0, 16)
                .replace("T", " ")}{" "}
              UTC
              {" · "}revision {record.content.revisionId}
              {" · "}evidence {record.id}
              {" · "}preview {record.content.previewSha256.slice(0, 12)}
            </p>
            <details className="mt-2">
              <summary className="cursor-pointer">
                Inspect validation diff
              </summary>
              <ProviderPreviewChanges preview={record.content} />
            </details>
            <p className="mt-1 text-xs font-medium">
              No approval, remote draft creation, or delivery.
            </p>
          </li>
        ))}
      </ol>
    </>
  );
}

function isProviderShellPreview(
  value: unknown,
  target: PaidMediaDraftSummary,
): value is ProviderShellPreviewResponse {
  if (!isPreviewForDraft(value, target.draftId)) return false;
  const state = (value as Partial<ProviderShellPreviewResponse>)
    .draftStateAtResponse as Record<string, unknown> | null | undefined;
  return (
    value.revisionId === target.revisionId &&
    typeof value.evidenceId === "string" &&
    isUuid(value.evidenceId) &&
    typeof state === "object" &&
    state !== null &&
    (state.currentRevisionId === null ||
      (typeof state.currentRevisionId === "string" &&
        isUuid(state.currentRevisionId))) &&
    typeof state.withdrawn === "boolean" &&
    typeof state.revisionStillCurrent === "boolean" &&
    state.revisionStillCurrent ===
      (!state.withdrawn && state.currentRevisionId === target.revisionId)
  );
}

function isProviderPreviewHistory(
  value: unknown,
  applicationId: string,
  draftId: string,
): value is ProviderPreviewHistoryResponse {
  if (typeof value !== "object" || value === null) return false;
  const history = value as Partial<ProviderPreviewHistoryResponse>;
  return (
    typeof history.currentRevisionId === "string" &&
    isUuid(history.currentRevisionId) &&
    typeof history.withdrawn === "boolean" &&
    Array.isArray(history.evidence) &&
    history.evidence.every((record: unknown) => {
      if (typeof record !== "object" || record === null) return false;
      const candidate = record as Partial<ProviderPreviewEvidence>;
      return (
        typeof candidate.id === "string" &&
        isUuid(candidate.id) &&
        candidate.applicationId === applicationId &&
        candidate.source === PAID_MEDIA_PROVIDER_PREVIEW_EVIDENCE_SOURCE &&
        typeof candidate.createdAt === "string" &&
        Number.isFinite(Date.parse(candidate.createdAt)) &&
        isPreviewForDraft(candidate.content, draftId)
      );
    })
  );
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function isPreviewForDraft(
  value: unknown,
  draftId: string,
): value is ProviderShellPreview {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<ProviderShellPreview>;
  return (
    candidate.draftId === draftId &&
    typeof candidate.revisionId === "string" &&
    isUuid(candidate.revisionId) &&
    candidate.applied === false &&
    candidate.completeDraftRepresentable === false &&
    typeof candidate.previewSha256 === "string" &&
    /^[a-f0-9]{64}$/.test(candidate.previewSha256) &&
    typeof candidate.providerPreview?.summary === "string" &&
    typeof candidate.providerPreview.serverValidated === "boolean" &&
    Array.isArray(candidate.providerPreview.changes) &&
    candidate.providerPreview.changes.every(
      (item) => typeof item === "string",
    ) &&
    Array.isArray(candidate.providerPreview.coercions) &&
    candidate.providerPreview.coercions.every(
      (item) => typeof item === "string",
    ) &&
    Array.isArray(candidate.unmappedFields) &&
    candidate.unmappedFields.every((item) => typeof item === "string")
  );
}

function isPreview(value: unknown): value is Preview {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<Preview>;
  const shell: unknown = candidate.providerDraftReadiness?.campaignShell;
  return (
    PaidMediaDraftSpecSchema.safeParse(candidate.spec).success &&
    typeof candidate.previewSha256 === "string" &&
    /^[a-f0-9]{64}$/.test(candidate.previewSha256) &&
    (candidate.simulation?.decision === "eligible" ||
      candidate.simulation?.decision === "rejected") &&
    Array.isArray(candidate.simulation.reasonCodes) &&
    candidate.simulation.reasonCodes.every(
      (code) => typeof code === "string",
    ) &&
    (candidate.simulation.effectiveWorstCaseSpendMicros === null ||
      typeof candidate.simulation.effectiveWorstCaseSpendMicros === "string") &&
    candidate.providerDraftReadiness?.completeDraftRepresentable === false &&
    typeof candidate.providerDraftReadiness.provider === "string" &&
    typeof candidate.providerDraftReadiness.adapterVersion === "string" &&
    (shell === null ||
      (typeof shell === "object" &&
        "tool" in shell &&
        typeof shell.tool === "string" &&
        "sha256" in shell &&
        typeof shell.sha256 === "string" &&
        "input" in shell &&
        typeof shell.input === "object")) &&
    Array.isArray(candidate.providerDraftReadiness.mappedFields) &&
    Array.isArray(candidate.providerDraftReadiness.unmappedFields) &&
    Array.isArray(candidate.providerDraftReadiness.blockers)
  );
}
