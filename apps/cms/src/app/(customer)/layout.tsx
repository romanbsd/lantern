import type { ReactNode } from "react";
import "../(operator)/globals.css";
import "../../components/dashboard.scss";
import { BrandMark } from "../../components/PrimaryNav";

export default function CustomerLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">
        <header className="sticky top-0 z-20 border-b border-lantern-line bg-lantern-surface/85 backdrop-blur">
          <div className="mx-auto flex min-h-14 max-w-5xl items-center px-5 py-2">
            <BrandMark href="/account" suffix="Account" />
          </div>
        </header>
        <main className="mx-auto max-w-5xl px-5 py-10">{children}</main>
      </body>
    </html>
  );
}
