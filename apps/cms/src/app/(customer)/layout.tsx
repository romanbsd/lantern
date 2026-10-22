import type { ReactNode } from "react";
import Link from "next/link";
import "../(operator)/globals.css";
import "../../components/dashboard.scss";

export default function CustomerLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">
        <header className="border-b border-lantern-ink/15 bg-white/70 backdrop-blur">
          <div className="mx-auto max-w-5xl px-5 py-4">
            <Link
              href="/account"
              className="text-lg font-semibold text-lantern-moss"
            >
              Lantern account
            </Link>
          </div>
        </header>
        <main className="mx-auto max-w-5xl px-5 py-8">{children}</main>
      </body>
    </html>
  );
}
