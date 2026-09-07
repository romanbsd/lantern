const toneClasses = {
  critical: "bg-red-100 text-red-800 ring-red-700/15",
  error: "bg-orange-100 text-orange-800 ring-orange-700/15",
  warning: "bg-amber-100 text-amber-800 ring-amber-700/15",
  info: "bg-sky-100 text-sky-800 ring-sky-700/15",
  success: "bg-emerald-100 text-emerald-800 ring-emerald-700/15",
  neutral: "bg-stone-100 text-stone-700 ring-stone-700/15",
} as const;

export type StatusTone = keyof typeof toneClasses;

export function StatusPill({
  label,
  tone = "neutral",
}: {
  label: string;
  tone?: StatusTone;
}) {
  return (
    <span
      className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${toneClasses[tone]}`}
    >
      {label}
    </span>
  );
}
