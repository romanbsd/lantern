import type { ReactNode } from "react";
import "./globals.css";
import "../../components/dashboard.scss";
import { BrandMark, PrimaryNav } from "../../components/PrimaryNav";

const navigation = [
  ["Home", "/"],
  ["Approvals", "/approvals"],
  ["Applications", "/applications"],
  ["Agents", "/agents"],
  ["Operations", "/operations"],
  ["Content", "/admin"],
] as const;

export default function OperatorLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">
        <header className="sticky top-0 z-20 border-b border-lantern-line bg-lantern-surface/85 backdrop-blur">
          <div className="mx-auto flex min-h-14 max-w-7xl flex-wrap items-center gap-x-8 gap-y-2 px-5 py-2">
            <BrandMark href="/" />
            <PrimaryNav items={navigation} />
          </div>
        </header>
        <div className="mx-auto max-w-7xl px-5 py-8">{children}</div>
      </body>
    </html>
  );
}
