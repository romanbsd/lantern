import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { LoginForm } from "../src/components/LoginForm.js";

vi.mock("../src/auth", () => ({
  signInWithEmail: vi.fn(),
}));

import { signInWithEmail } from "../src/auth.js";

describe("LoginForm", () => {
  beforeEach(() => {
    vi.mocked(signInWithEmail).mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("submits email and password via better-auth client and reports errors", async () => {
    vi.mocked(signInWithEmail).mockResolvedValue(undefined);

    const onSignedIn = vi.fn();
    render(<LoginForm onSignedIn={onSignedIn} />);

    fireEvent.change(screen.getByLabelText(/email/i), {
      target: { value: "ops@company.test" },
    });
    fireEvent.change(screen.getByLabelText(/password/i), {
      target: { value: "correcthorsebatterystaple" },
    });
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    await waitFor(() => expect(signInWithEmail).toHaveBeenCalled());
    expect(signInWithEmail).toHaveBeenCalledWith(
      "ops@company.test",
      "correcthorsebatterystaple",
    );
    expect(onSignedIn).toHaveBeenCalled();
  });

  it("shows an error when sign in fails", async () => {
    vi.mocked(signInWithEmail).mockRejectedValue(
      new Error("invalid credentials"),
    );

    render(<LoginForm onSignedIn={() => {}} />);
    fireEvent.change(screen.getByLabelText(/email/i), {
      target: { value: "ops@company.test" },
    });
    fireEvent.change(screen.getByLabelText(/password/i), {
      target: { value: "bad-password" },
    });
    fireEvent.click(screen.getByRole("button", { name: /sign in/i }));

    expect((await screen.findByRole("alert")).textContent).toContain(
      "invalid credentials",
    );
    expect(
      screen.getByRole("button", { name: /sign in/i }).getAttribute("disabled"),
    ).toBeNull();
  });
});
