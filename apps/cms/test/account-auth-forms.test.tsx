// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountAuthCapabilities } from "@lantern/contracts";

const mocks = vi.hoisted(() => ({ authRequest: vi.fn() }));
vi.mock("../src/account-client", () => ({ authRequest: mocks.authRequest }));

import { AccountAuthForms } from "../src/components/AccountAuthForms.js";

const availableCapabilities: AccountAuthCapabilities = {
  schemaVersion: "1.0.0",
  registrationEnabled: false,
  emailVerificationRequired: true,
  passwordRecoveryEnabled: true,
};

let root: Root;
let container: HTMLDivElement;
let onSessionRevoked: ReturnType<typeof vi.fn<() => void>>;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.authRequest.mockReset().mockResolvedValue(true);
  onSessionRevoked = vi.fn();
  window.history.replaceState(null, "", "/account");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  window.history.replaceState(null, "", "/account");
  vi.unstubAllGlobals();
});

async function render(props: {
  capabilities: AccountAuthCapabilities | null;
  signedIn?: boolean;
}) {
  await act(async () => {
    root.render(
      <AccountAuthForms {...props} onSessionRevoked={onSessionRevoked} />,
    );
  });
}

function button(label: string): HTMLButtonElement {
  const match = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!match) throw new Error(`Missing button: ${label}`);
  return match;
}

function input(type: string): HTMLInputElement {
  const match = container.querySelector<HTMLInputElement>(
    `input[type="${type}"]`,
  );
  if (!match) throw new Error(`Missing ${type} input`);
  return match;
}

function setValue(element: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(element),
    "value",
  )?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

async function interact(action: () => void) {
  await act(async () => {
    action();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
}

describe("AccountAuthForms", () => {
  it("fails closed when capabilities are unavailable or advertise no auth actions", async () => {
    await render({ capabilities: null });
    expect(container.textContent).toBe("");

    await render({
      capabilities: {
        schemaVersion: "1.0.0",
        registrationEnabled: false,
        emailVerificationRequired: false,
        passwordRecoveryEnabled: false,
      },
    });
    expect(container.textContent).toContain("Account access");
    expect(container.querySelectorAll("button")).toHaveLength(0);
    expect(mocks.authRequest).not.toHaveBeenCalled();
  });

  it("shows the same neutral recovery outcome for an address with no known account", async () => {
    const address = "not-registered@example.test";
    await render({ capabilities: availableCapabilities });
    await interact(() => setValue(input("email"), address));
    await interact(() => button("Send password reset email").click());

    expect(mocks.authRequest).toHaveBeenCalledWith("request-password-reset", {
      email: address,
      redirectTo: `${window.location.origin}/account`,
    });
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "If this address is eligible, an email will arrive",
    );
    expect(container.textContent).not.toContain(address);
  });

  it("resends verification with the entered address and a fixed same-origin callback", async () => {
    const address = "owner@example.test";
    await render({ capabilities: availableCapabilities });
    await interact(() => setValue(input("email"), address));
    await interact(() => button("Resend verification email").click());

    expect(mocks.authRequest).toHaveBeenCalledWith("send-verification-email", {
      email: address,
      callbackURL: `${window.location.origin}/account`,
    });
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "If this address is eligible",
    );
  });

  it("removes the reset token from the address bar and submits it only in the reset request", async () => {
    const secretToken = "sensitive-reset-token-123";
    window.history.replaceState(
      null,
      "",
      `/account?token=${secretToken}&keep=1`,
    );
    await render({ capabilities: availableCapabilities });

    expect(window.location.search).toBe("?keep=1");
    expect(container.textContent).not.toContain(secretToken);
    expect(container.innerHTML).not.toContain(secretToken);
    expect(input("password").value).toBe("");

    const password = "A-new-safe-password-42";
    await interact(() => setValue(input("password"), password));
    await interact(() => button("Reset password").click());

    expect(mocks.authRequest).toHaveBeenCalledWith("reset-password", {
      token: secretToken,
      newPassword: password,
    });
    expect(onSessionRevoked).toHaveBeenCalledTimes(1);
    expect(container.querySelector('input[type="password"]')).toBeNull();
    expect(container.textContent).toContain("Previous sessions were revoked");
    expect(window.location.search).toBe("?keep=1");
    expect(container.innerHTML).not.toContain(secretToken);
  });

  it("suppresses duplicate submissions while a request is pending", async () => {
    let release: ((value: boolean) => void) | undefined;
    mocks.authRequest.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
    );
    await render({ capabilities: availableCapabilities });
    await interact(() => setValue(input("email"), "owner@example.test"));
    await act(async () => {
      button("Send password reset email").click();
      button("Send password reset email").click();
    });
    expect(mocks.authRequest).toHaveBeenCalledTimes(1);
    expect(button("Send password reset email").disabled).toBe(true);

    await interact(() => release?.(true));
    expect(container.querySelector('[role="status"]')).not.toBeNull();
  });

  it("ignores a late response after unmount", async () => {
    let release: ((value: boolean) => void) | undefined;
    mocks.authRequest.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          release = resolve;
        }),
    );
    await render({ capabilities: availableCapabilities });
    await interact(() => setValue(input("email"), "owner@example.test"));
    await interact(() => button("Send password reset email").click());
    await act(async () => root.unmount());
    await act(async () => {
      release?.(true);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
    expect(container.textContent).toBe("");
    expect(onSessionRevoked).not.toHaveBeenCalled();
  });

  it("revokes all sessions for a signed-in account and signals session loss", async () => {
    await render({ capabilities: null, signedIn: true });
    await interact(() => button("Sign out all sessions").click());

    expect(mocks.authRequest).toHaveBeenCalledWith("revoke-sessions", {});
    expect(onSessionRevoked).toHaveBeenCalledTimes(1);
  });
});
