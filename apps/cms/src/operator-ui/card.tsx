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
      className={`rounded-2xl border border-lantern-line bg-lantern-surface p-5 shadow-sm ${className}`}
    >
      {children}
    </section>
  );
}
