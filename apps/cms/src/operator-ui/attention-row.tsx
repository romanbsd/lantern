import Link from "next/link";
import type { AttentionItem } from "@lantern/db";
import { StatusPill } from "./status-pill";

export function AttentionRow({ item }: { item: AttentionItem }) {
  return (
    <li>
      <Link
        href={item.href}
        className="group flex flex-col justify-between gap-3 rounded-xl border border-lantern-ink/10 bg-white/65 px-4 py-3 transition hover:border-lantern-moss/35 hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lantern-moss sm:flex-row sm:items-center"
      >
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-2">
            <StatusPill label={humanize(item.kind)} tone={item.severity} />
            <span className="text-sm font-semibold text-lantern-ink group-hover:text-lantern-moss">
              {item.title}
            </span>
          </span>
          <span className="mt-1 block text-xs text-lantern-ink/55">
            {item.applicationName}
          </span>
        </span>
        <time
          dateTime={item.occurredAt}
          className="shrink-0 text-xs text-lantern-ink/45"
        >
          {formatDateTime(item.occurredAt)}
        </time>
      </Link>
    </li>
  );
}

function humanize(value: string): string {
  return value.replaceAll("_", " ");
}

function formatDateTime(value: string): string {
  return new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(new Date(value));
}
