import { describe, expect, it, vi } from "vitest";
import type { AdminViewServerProps } from "payload";
import { LanternDashboard } from "../src/components/LanternDashboard.js";

const { navigationRedirect } = vi.hoisted(() => ({
  navigationRedirect: vi.fn((path: string): never => {
    throw new Error(`redirect:${path}`);
  }),
}));

vi.mock("next/navigation", () => ({
  redirect: navigationRedirect,
}));

describe("LanternDashboard", () => {
  it("hands the Payload admin home off to the operator shell", () => {
    expect(() => LanternDashboard({} as AdminViewServerProps)).toThrow(
      "redirect:/",
    );
  });
});
