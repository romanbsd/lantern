import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({
  redirect: (path: string): never => {
    throw new Error(`redirect:${path}`);
  },
}));
import { OperatorLoginNotice } from "../src/components/OperatorLoginNotice.js";

describe("staff login notice", () => {
  it("explains missing or expired sign-in without claiming saved work failed or exposing query content", () => {
    const html = renderToStaticMarkup(
      <OperatorLoginNotice
        searchParams={{
          redirect: "/applications/app-1/learning?private=never-render-this",
        }}
      />,
    );
    expect(html).toContain('aria-label="Staff sign-in required"');
    expect(html).toContain("session may have expired");
    expect(html).toContain("return to your requested page");
    expect(html).toContain("No action will be retried automatically");
    expect(html).not.toContain("never-render-this");
  });
  it("also explains ordinary direct sign-in", () =>
    expect(renderToStaticMarkup(<OperatorLoginNotice />)).toContain(
      "Sign in to continue",
    ));
  it.each([
    "//external.example",
    "/admin/login?redirect=%2Fadmin%2Flogin",
    ["/agents", "/operations"],
  ])(
    "normalizes invalid or self-return parameters before login %j",
    (redirect) => {
      expect(() => OperatorLoginNotice({ searchParams: { redirect } })).toThrow(
        "redirect:/admin/login?redirect=%2F&reason=sign-in-required",
      );
    },
  );
});
