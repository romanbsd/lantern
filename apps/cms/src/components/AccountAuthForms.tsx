"use client";

import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import type { AccountAuthCapabilities } from "@lantern/contracts";
import { authRequest } from "../account-client";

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
        <button disabled={busy} className="rounded border px-3 py-2">
          Sign out all sessions
        </button>
        {message ? <p role="status">{message}</p> : null}
      </form>
    );
  if (!capabilities) return null;
  if (token && capabilities.passwordRecoveryEnabled)
    return (
      <form
        className="max-w-lg space-y-4 rounded-xl border p-5"
        onSubmit={(event) => void submit(event, "reset")}
      >
        <h2 className="text-xl font-semibold">Reset your password</h2>
        <label className="block">
          New password
          <input
            className="mt-1 block w-full rounded border p-2"
            type="password"
            autoComplete="new-password"
            minLength={8}
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        <button disabled={busy} className="rounded border px-4 py-2">
          Reset password
        </button>
        {message ? <p role="status">{message}</p> : null}
      </form>
    );
  return (
    <section className="max-w-lg space-y-4 rounded-xl border p-5">
      <h2 className="text-xl font-semibold">Account access</h2>
      <form
        className="space-y-4"
        onSubmit={(event) => void submit(event, "recovery")}
      >
        <label className="block">
          Account email
          <input
            className="mt-1 block w-full rounded border p-2"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </label>
        {capabilities.passwordRecoveryEnabled ? (
          <button disabled={busy} className="rounded border px-4 py-2">
            Send password reset email
          </button>
        ) : null}
        {capabilities.emailVerificationRequired ? (
          <button
            disabled={busy}
            type="button"
            className="rounded border px-4 py-2"
            onClick={(event) => {
              const form = event.currentTarget.form;
              if (form?.reportValidity()) void submit(event, "verification");
            }}
          >
            Resend verification email
          </button>
        ) : null}
      </form>
      {message ? <p role="status">{message}</p> : null}
    </section>
  );
}
