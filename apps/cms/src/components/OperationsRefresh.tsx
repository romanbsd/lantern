"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export function OperationsRefresh() {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, 15_000);
    return () => clearInterval(timer);
  }, [router]);
  return (
    <button type="button" onClick={() => router.refresh()} className="nav-link">
      Refresh now
    </button>
  );
}
