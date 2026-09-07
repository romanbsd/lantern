import type { ReactNode } from "react";

export function Card({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={`rounded-2xl border border-lantern-ink/10 bg-white/75 p-5 shadow-sm ${className}`}
    >
      {children}
    </section>
  );
}
