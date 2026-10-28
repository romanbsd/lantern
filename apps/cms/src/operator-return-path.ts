/** Request-only bridge set by Next proxy; never an authentication credential. */
export const operatorReturnHeader = "x-lantern-operator-return-path";

export function safeOperatorReturnPath(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    value.length > 4096 ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    /\\|%0[ad]|%5c/i.test(value) ||
    Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code <= 32 || code === 127;
    })
  )
    return null;
  try {
    const url = new URL(value, "https://lantern.invalid");
    if (url.origin !== "https://lantern.invalid") return null;
    // Reject routing aliases that could normalize into a login/self loop later.
    if (/%(?:2f|5c|25)/i.test(url.pathname) || url.pathname.includes("//"))
      return null;
    const pathname = decodeURIComponent(url.pathname);
    if (
      !/^\/(?:$|(?:applications|approvals|agents|operations|admin)(?:\/|$))/.test(
        pathname,
      )
    )
      return null;
    if (
      /^\/admin\/(?:login|logout|forgot|reset|create-first-user)(?:\/|$)/.test(
        pathname,
      )
    )
      return null;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}
