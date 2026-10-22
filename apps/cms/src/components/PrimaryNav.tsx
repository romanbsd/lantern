"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export function PrimaryNav({
  items,
}: {
  items: readonly (readonly [label: string, href: string])[];
}) {
  const pathname = usePathname();
  return (
    <nav aria-label="Primary navigation">
      <ul className="flex flex-wrap gap-1">
        {items.map(([label, href]) => {
          const current =
            href === "/" ? pathname === "/" : pathname.startsWith(href);
          return (
            <li key={href}>
              <Link
                href={href}
                className="nav-link"
                aria-current={current ? "page" : undefined}
              >
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export function BrandMark({ href, suffix }: { href: string; suffix?: string }) {
  return (
    <Link
      href={href}
      className="flex items-center gap-2.5 text-base font-semibold tracking-tight text-lantern-ink no-underline"
    >
      <span
        aria-hidden
        className="grid size-7 place-items-center rounded-lg bg-lantern-moss shadow-sm"
      >
        <span className="size-2.5 rounded-full bg-lantern-gold shadow-[0_0_8px_2px_rgb(214_168_75/0.6)]" />
      </span>
      Lantern
      {suffix ? (
        <span className="font-normal text-lantern-muted">{suffix}</span>
      ) : null}
    </Link>
  );
}
