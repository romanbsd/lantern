import type { JsonDiffEntry } from "@lantern/contracts";

export function FieldDiff({ entries }: { entries: readonly JsonDiffEntry[] }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-lantern-ink/10">
      <table className="w-full min-w-[36rem] border-collapse text-left text-sm">
        <thead className="bg-lantern-ink/[0.04] text-xs uppercase tracking-[0.12em] text-lantern-ink/55">
          <tr>
            <th className="px-3 py-2 font-semibold">Field</th>
            <th className="px-3 py-2 font-semibold">Type</th>
            <th className="px-3 py-2 font-semibold">Before</th>
            <th className="px-3 py-2 font-semibold">After</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry, index) => (
            <tr
              key={`${entry.path.join(".")}:${entry.type}:${String(index)}`}
              className="border-t border-lantern-ink/10 align-top"
            >
              <th className="px-3 py-3 font-mono text-xs font-semibold text-lantern-ink">
                {entry.path.join(".") || "(root)"}
              </th>
              <td className="px-3 py-3 text-xs font-semibold text-lantern-moss">
                {entry.type.toLowerCase()}
              </td>
              <td className="max-w-72 px-3 py-3 text-lantern-ink/65">
                <DiffValue value={entry.oldValue} />
              </td>
              <td className="max-w-72 px-3 py-3 text-lantern-ink">
                <DiffValue value={entry.value} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DiffValue({ value }: { value: unknown }) {
  if (value === undefined) return <span className="italic">not present</span>;
  if (value === null) return <span className="italic">null</span>;
  if (Array.isArray(value)) {
    const items: readonly unknown[] = value;
    return value.length === 0 ? (
      <span>[]</span>
    ) : (
      <ol className="list-decimal space-y-1 pl-4">
        {items.map((item, index) => (
          <li key={index}>
            <DiffValue value={item} />
          </li>
        ))}
      </ol>
    );
  }
  if (typeof value === "object") {
    return (
      <dl className="space-y-1">
        {Object.entries(value as Record<string, unknown>).map(([key, item]) => (
          <div key={key} className="grid grid-cols-[auto_1fr] gap-2">
            <dt className="font-mono text-xs text-lantern-ink/50">{key}</dt>
            <dd>
              <DiffValue value={item} />
            </dd>
          </div>
        ))}
      </dl>
    );
  }
  return (
    <span className="whitespace-pre-wrap break-words">
      {typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean" ||
      typeof value === "bigint"
        ? String(value)
        : "unsupported value"}
    </span>
  );
}
