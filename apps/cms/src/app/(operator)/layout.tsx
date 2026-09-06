import type { ReactNode } from "react";
import Link from "next/link";
import "./globals.css";
import "../../components/dashboard.scss";

const navigation = [
  ["Home", "/"],
  ["Approvals", "/approvals"],
  ["Applications", "/applications"],
  ["Agents", "/agents"],
  ["Content", "/admin"],
] as const;

export default function OperatorLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">
        <header className="border-b border-lantern-ink/15 bg-white/70 backdrop-blur">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-8 gap-y-3 px-5 py-4">
            <Link
              href="/"
              className="text-lg font-semibold tracking-tight text-lantern-moss"
            >
              Lantern
            </Link>
            <nav aria-label="Primary navigation">
              <ul className="flex flex-wrap gap-1">
                {navigation.map(([label, href]) => (
                  <li key={href}>
                    <Link
                      href={href}
                      className="block rounded-md px-3 py-2 text-sm font-medium text-lantern-ink/75 hover:bg-lantern-moss/10 hover:text-lantern-moss focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lantern-moss"
                    >
                      {label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          </div>
        </header>
        <div className="mx-auto max-w-7xl px-5 py-8">{children}</div>
      </body>
    </html>
  );
}
