// Inline confirmation for consequential actions. Cancel takes focus so the
// safe choice is the default; avoids blocking browser dialogs.
export function ConfirmPanel({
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
      className="mt-3 w-full rounded-xl border border-amber-700/25 bg-amber-50 px-4 py-3 text-sm"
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
