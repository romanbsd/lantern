import type { ReactNode } from "react";

export function Stat({
  label,
  value,
  detail,
}: {
  label: string;
  value: ReactNode;
  detail?: ReactNode;
}) {
  return (
    <div className="min-w-0 rounded-xl border border-lantern-ink/10 bg-white/75 px-4 py-3 shadow-sm">
      <dt className="text-xs font-semibold uppercase tracking-[0.14em] text-lantern-ink/55">
        {label}
      </dt>
      <dd className="mt-1 text-2xl font-semibold tracking-tight text-lantern-ink">
        {value}
      </dd>
      {detail ? (
        <dd className="mt-1 text-xs text-lantern-ink/60">{detail}</dd>
      ) : null}
    </div>
  );
}
