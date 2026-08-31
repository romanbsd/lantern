import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../src/App.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("App session loading", () => {
  it("shows login for an unauthenticated operator", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ error: "unauthorized" }, { status: 401 }),
    );
    render(<App />);
    expect(
      await screen.findByRole("heading", { name: /sign in/i }),
    ).toBeTruthy();
  });

  it("shows stable API and network session errors", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({ error: "service_unavailable" }, { status: 503 }),
    );
    const first = render(<App />);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "service_unavailable",
    );
    first.unmount();

    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("offline"));
    render(<App />);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Unable to verify session",
    );
  });
});
