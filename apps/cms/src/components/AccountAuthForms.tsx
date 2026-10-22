"use client";

import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import type { AccountAuthCapabilities } from "@lantern/contracts";
import { authRequest } from "../account-client";

export function PasswordField({
  label,
  autoComplete,
  value,
  onChange,
  minLength,
}: {
  label: string;
  autoComplete: "current-password" | "new-password";
  value: string;
  onChange: (value: string) => void;
  minLength?: number;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <label className="block">
      {label}
      <span className="relative mt-1.5 block">
        <input
          className="block w-full pr-16"
          type={visible ? "text" : "password"}
          autoComplete={autoComplete}
          minLength={minLength}
          required
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        <button
          type="button"
          className="absolute inset-y-1 right-1 min-h-0 border-0 bg-transparent px-2.5 text-xs text-lantern-moss shadow-none"
          aria-label="Show password"
          aria-pressed={visible}
          onClick={() => setVisible((shown) => !shown)}
        >
          {visible ? "Hide" : "Show"}
        </button>
      </span>
    </label>
  );
}

export function AccountAuthForms({
  capabilities,
  signedIn = false,
  onSessionRevoked,
}: {
  capabilities: AccountAuthCapabilities | null;
  signedIn?: boolean;
  onSessionRevoked: () => void;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    const address = new URL(window.location.href);
    const reset = address.searchParams.get("token");
    if (reset) setToken(reset);
    if (address.searchParams.has("error"))
      setMessage(
        "This account link is invalid or expired. Request a new link.",
      );
    address.searchParams.delete("token");
    address.searchParams.delete("error");
    window.history.replaceState(
      null,
      "",
      address.pathname + address.search + address.hash,
    );
    return () => {
      alive.current = false;
    };
  }, []);

  async function submit(
    event: SyntheticEvent,
    action: "verification" | "recovery" | "reset" | "revoke",
  ) {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessage("");
    try {
      const callbackURL = `${window.location.origin}/account`;
      const ok =
        action === "verification"
          ? await authRequest("send-verification-email", { email, callbackURL })
          : action === "recovery"
            ? await authRequest("request-password-reset", {
                email,
                redirectTo: callbackURL,
              })
            : action === "reset"
              ? await authRequest("reset-password", {
                  token,
                  newPassword: password,
                })
              : await authRequest("revoke-sessions", {});
      if (!alive.current) return;
      if (!ok) throw new Error("Account operation refused");
      setPassword("");
      if (action === "reset") {
        setToken(null);
        onSessionRevoked();
        setMessage(
          "Password changed. Previous sessions were revoked. Sign in again.",
        );
      } else if (action === "revoke") {
        onSessionRevoked();
      } else {
        setMessage(
          "If this address is eligible, an email will arrive. Check your inbox and spam folder.",
        );
      }
    } catch {
      if (alive.current)
        setMessage(
          "The request was not confirmed. Retry, or request a fresh link if it expired.",
        );
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  }

  if (signedIn)
    return (
      <form onSubmit={(event) => void submit(event, "revoke")}>
        <button disabled={busy}>Sign out all sessions</button>
        {message ? (
          <p role="status" className="notice mt-2">
            {message}
          </p>
        ) : null}
      </form>
    );
  if (!capabilities) return null;
  if (token && capabilities.passwordRecoveryEnabled)
    return (
      <form
        className="space-y-5 rounded-xl border p-6"
        onSubmit={(event) => void submit(event, "reset")}
      >
        <div>
          <h2 className="text-lg font-semibold">Choose a new password</h2>
          <p className="mt-1 text-sm text-lantern-muted">
            Use at least 8 characters. Other sessions will be signed out.
          </p>
        </div>
        <PasswordField
          label="New password"
          autoComplete="new-password"
          minLength={8}
          value={password}
          onChange={setPassword}
        />
        <button disabled={busy} className="w-full bg-lantern-moss text-white">
          {busy ? "Saving…" : "Reset password"}
        </button>
        {message ? (
          <p role="status" className="notice">
            {message}
          </p>
        ) : null}
      </form>
    );
  const status = message ? (
    <p role="status" className="notice">
      {message}
    </p>
  ) : null;
  if (
    !capabilities.passwordRecoveryEnabled &&
    !capabilities.emailVerificationRequired
  )
    return status;
  return (
    <>
      <details className="rounded-xl border px-6 py-4">
        <summary className="text-sm font-semibold">Trouble signing in?</summary>
        <form
          className="mt-4 space-y-4"
          onSubmit={(event) => void submit(event, "recovery")}
        >
          <p className="text-sm text-lantern-muted">
            Enter your account email. We will send a link if the address is
            eligible.
          </p>
          <label className="block">
            Account email
            <input
              className="mt-1.5 block w-full"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            {capabilities.passwordRecoveryEnabled ? (
              <button disabled={busy}>Send password reset email</button>
            ) : null}
            {capabilities.emailVerificationRequired ? (
              <button
                disabled={busy}
                type="button"
                onClick={(event) => {
                  const form = event.currentTarget.form;
                  if (form?.reportValidity())
                    void submit(event, "verification");
                }}
              >
                Resend verification email
              </button>
            ) : null}
          </div>
        </form>
      </details>
      {status}
    </>
  );
}
