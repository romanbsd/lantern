import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NewApplicationForm } from "../src/components/NewApplicationForm.js";

afterEach(cleanup);

function openForm(onCreate = vi.fn()) {
  render(<NewApplicationForm onCreate={onCreate} />);
  fireEvent.click(screen.getByRole("button", { name: /add application/i }));
  return onCreate;
}

function fillRequiredFields() {
  fireEvent.change(screen.getByLabelText(/^name$/i), {
    target: { value: "Third App" },
  });
  fireEvent.change(screen.getByLabelText(/^slug$/i), {
    target: { value: "third-app" },
  });
  fireEvent.change(screen.getByLabelText(/product summary/i), {
    target: { value: "A third application." },
  });
}

describe("NewApplicationForm", () => {
  it("rejects invalid money and schema input before calling the API", async () => {
    const onCreate = openForm();
    fillRequiredFields();
    fireEvent.change(screen.getByLabelText(/monthly ceiling/i), {
      target: { value: "1.0000001" },
    });
    fireEvent.click(screen.getByRole("button", { name: /create draft/i }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "non-negative USD amount",
    );

    fireEvent.change(screen.getByLabelText(/monthly ceiling/i), {
      target: { value: "1" },
    });
    fireEvent.change(screen.getByLabelText(/^slug$/i), {
      target: { value: "Invalid Slug" },
    });
    fireEvent.click(screen.getByRole("button", { name: /create draft/i }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("shows creation failures and allows cancellation", async () => {
    const onCreate = vi
      .fn()
      .mockRejectedValue(new Error("slug already exists"));
    openForm(onCreate);
    fillRequiredFields();
    fireEvent.click(screen.getByRole("button", { name: /create draft/i }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "slug already exists",
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: /create draft/i })
          .getAttribute("disabled"),
      ).toBeNull(),
    );
    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
    expect(
      screen.getByRole("button", { name: /add application/i }),
    ).toBeTruthy();
  });
});
