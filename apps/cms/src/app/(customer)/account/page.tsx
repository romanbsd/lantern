import { AccountWorkspace } from "../../../components/AccountWorkspace";
import type { Metadata } from "next";

export const metadata: Metadata = {
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default function AccountPage() {
  return <AccountWorkspace />;
}
