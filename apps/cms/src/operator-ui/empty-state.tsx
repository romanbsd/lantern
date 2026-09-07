export function EmptyState({ children }: { children: string }) {
  return (
    <p className="rounded-xl border border-dashed border-lantern-moss/30 bg-lantern-moss/5 px-5 py-8 text-center text-sm text-lantern-ink/65">
      {children}
    </p>
  );
}
