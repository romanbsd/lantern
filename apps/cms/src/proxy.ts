import { NextResponse, type NextRequest } from "next/server";
import {
  operatorReturnHeader,
  safeOperatorReturnPath,
} from "./operator-return-path";

export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  // Always overwrite client input. Forward to the render, not response headers.
  headers.set(
    operatorReturnHeader,
    safeOperatorReturnPath(
      `${request.nextUrl.pathname}${request.nextUrl.search}`,
    ) ?? "/",
  );
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: [
    "/",
    "/applications/:path*",
    "/approvals/:path*",
    "/agents/:path*",
    "/operations/:path*",
    "/admin/:path*",
  ],
};
