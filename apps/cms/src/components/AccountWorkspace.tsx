"use client";

import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import {
  accountRequest,
  authRequest,
  type AccountApplication,
  type AccountWorkspace as Workspace,
  type CreateAccountApplicationInput,
} from "../account-client";
import { AccountActivity } from "./AccountActivity";
import { AccountAuthForms, PasswordField } from "./AccountAuthForms";
import {
  AccountAuthCapabilitiesSchema,
  type AccountAuthCapabilities,
} from "@lantern/contracts";

export function AccountWorkspace() {
  const generation = useRef(0);
  const [authCapabilities, setAuthCapabilities] =
    useState<AccountAuthCapabilities | null>(null);
  const [signedIn, setSignedIn] = useState(false);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [applications, setApplications] = useState<
    readonly AccountApplication[]
  >([]);
  const [selectedApplicationId, setSelectedApplicationId] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [appName, setAppName] = useState("");
  const [summary, setSummary] = useState("");
  const [pendingCreate, setPendingCreate] =
    useState<CreateAccountApplicationInput | null>(null);
  const createInFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  function clearPrivateAccount() {
    generation.current += 1;
    setSignedIn(false);
    setWorkspace(null);
    setApplications([]);
    setSelectedApplicationId("");
    setPendingCreate(null);
    setAppName("");
    setSummary("");
    setPassword("");
    setEmail("");
    setName("");
    setBusy(false);
    createInFlight.current = false;
    setMessage("");
  }

  async function privateRequest(
    path: string,
    method: "GET" | "POST" | "PATCH" = "GET",
    body?: unknown,
  ) {
    const scope = generation.current;
    const result = await accountRequest(path, method, body);
    if (scope === generation.current && result.status === 401)
      clearPrivateAccount();
    return result;
  }

  async function refreshAccount() {
    const scope = ++generation.current;
    const session = await authRequest("get-session");
    if (scope !== generation.current) return;
    setSignedIn(session);
    if (!session) {
      clearPrivateAccount();
      return;
    }
    const result = await privateRequest("/api/account/workspace");
    if (scope !== generation.current) return;
    if (!result.ok || !result.value) throw new Error("Account unavailable");
    const value = result.value as { workspace: Workspace | null };
    setWorkspace(value.workspace);
    if (value.workspace) await refreshApplications(scope);
    else {
      setApplications([]);
      setSelectedApplicationId("");
    }
  }

  async function refreshApplications(scope = generation.current) {
    const result = await privateRequest("/api/account/applications");
    if (scope !== generation.current) return;
    if (!result.ok || !result.value)
      throw new Error("Applications unavailable");
    const nextApplications = (
      result.value as {
        applications: AccountApplication[];
      }
    ).applications;
    setApplications(nextApplications);
    setSelectedApplicationId((current) =>
      nextApplications.some((application) => application.id === current)
        ? current
        : (nextApplications[0]?.id ?? ""),
    );
  }

  useEffect(() => {
    let active = true;
    void accountRequest("/api/account/auth-capabilities")
      .then((result) => {
        const parsed = AccountAuthCapabilitiesSchema.safeParse(result.value);
        if (active && result.ok && parsed.success)
          setAuthCapabilities(parsed.data);
        else if (active)
          setMessage(
            "Account access settings are unavailable. Registration and recovery controls remain closed.",
          );
      })
      .catch(() => {
        if (active)
          setMessage(
            "Account access settings are unavailable. Registration and recovery controls remain closed.",
          );
      });
    void refreshAccount().catch(() =>
      setMessage("Could not load account. Please retry."),
    );
    return () => {
      active = false;
      generation.current += 1;
    };
  }, []);

  async function submitAuth(
    event: SyntheticEvent<HTMLFormElement>,
    action: "sign-in" | "sign-up",
  ) {
    event.preventDefault();
    if (busy) return;
    generation.current += 1;
    setBusy(true);
    setMessage("");
    try {
      const ok = await authRequest(
        `${action}/email`,
        action === "sign-up"
          ? {
              name,
              email,
              password,
              callbackURL: `${window.location.origin}/account`,
            }
          : { email, password },
      );
      if (!ok) throw new Error("Auth refused");
      setPassword("");
      await refreshAccount();
      if (action === "sign-up")
        setMessage(
          "Check your email to verify your account, then sign in. No workspace is created before verification.",
        );
    } catch {
      setMessage(
        "Sign-in or account creation was not completed. Check your details and retry.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function provisionWorkspace() {
    if (busy) return;
    const scope = generation.current;
    setBusy(true);
    setMessage("");
    try {
      const result = await privateRequest("/api/account/workspace", "POST", {});
      if (scope !== generation.current) return;
      if (!result.ok || !result.value) throw new Error("Provision refused");
      setWorkspace((result.value as { workspace: Workspace }).workspace);
      await refreshApplications();
    } catch {
      setMessage("Workspace setup was interrupted. Retry to continue safely.");
    } finally {
      setBusy(false);
    }
  }

  async function createApplication(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || createInFlight.current) return;
    const scope = generation.current;
    createInFlight.current = true;
    const request = pendingCreate ?? {
      requestId: crypto.randomUUID(),
      name: appName,
      productSummary: summary,
    };
    setPendingCreate(request);
    setBusy(true);
    setMessage("");
    try {
      const result = await privateRequest(
        "/api/account/applications",
        "POST",
        request,
      );
      if (scope !== generation.current) return;
      if (!result.ok && result.status === 400) {
        setPendingCreate(null);
        setMessage("Check the application name and summary, then try again.");
        return;
      }
      if (!result.ok || !result.value) throw new Error("Create refused");
      setPendingCreate(null);
      setAppName("");
      setSummary("");
      await refreshApplications();
      setMessage("Application created.");
    } catch {
      setMessage(
        "Creation may not have completed. Retry the same request safely.",
      );
    } finally {
      if (scope === generation.current) {
        createInFlight.current = false;
        setBusy(false);
      }
    }
  }

  async function updateSummary(
    application: AccountApplication,
    productSummary: string,
  ) {
    if (busy) return;
    const scope = generation.current;
    setBusy(true);
    setMessage("");
    try {
      const result = await privateRequest(
        `/api/account/applications/${encodeURIComponent(application.id)}`,
        "PATCH",
        { productSummary },
      );
      if (scope !== generation.current) return;
      if (!result.ok) throw new Error("Update refused");
      await refreshApplications();
      setMessage("Summary saved.");
    } catch {
      setMessage("Summary was not saved. Refresh and retry.");
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    if (busy) return;
    generation.current += 1;
    setBusy(true);
    try {
      const confirmed = await authRequest("sign-out", {});
      if (!confirmed) throw new Error("Sign-out was not confirmed");
      clearPrivateAccount();
      setMessage("You are signed out.");
    } catch {
      setMessage("Sign-out could not be confirmed.");
    } finally {
      setBusy(false);
    }
  }

  const status = message ? (
    <p role="status" className="notice">
      {message}
    </p>
  ) : null;

  if (!signedIn)
    return (
      <section className="mx-auto max-w-md space-y-5">
        <div className="text-center">
          <h1 className="text-2xl font-semibold">Sign in to Lantern</h1>
          <p className="mt-1.5 text-sm text-lantern-muted">
            Manage your applications and see what Lantern learned.
          </p>
        </div>
        {status}
        <form
          className="space-y-5 rounded-xl border p-6"
          onSubmit={(event) => void submitAuth(event, "sign-in")}
        >
          <label className="block">
            Email
            <input
              className="mt-1.5 block w-full"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          </label>
          <PasswordField
            label="Password"
            autoComplete="current-password"
            value={password}
            onChange={setPassword}
          />
          <button disabled={busy} className="w-full bg-lantern-moss text-white">
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
        {authCapabilities?.registrationEnabled ? (
          <details className="rounded-xl border px-6 py-4">
            <summary className="text-sm font-semibold">
              New to Lantern? Create an account
            </summary>
            <form
              className="mt-4 space-y-4"
              onSubmit={(event) => void submitAuth(event, "sign-up")}
            >
              <label className="block">
                Name
                <input
                  className="mt-1.5 block w-full"
                  autoComplete="name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  required
                />
              </label>
              <label className="block">
                Email
                <input
                  className="mt-1.5 block w-full"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                />
              </label>
              <PasswordField
                label="Password"
                autoComplete="new-password"
                value={password}
                onChange={setPassword}
              />
              <button disabled={busy} className="w-full">
                Create account
              </button>
            </form>
          </details>
        ) : null}
        <AccountAuthForms
          capabilities={authCapabilities}
          onSessionRevoked={() => {
            clearPrivateAccount();
          }}
        />
      </section>
    );

  return (
    <section className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-lantern-line pb-6">
        <div>
          <p className="text-xs font-semibold tracking-wider text-lantern-muted uppercase">
            {workspace?.name ?? "Workspace not set up"}
          </p>
          <h1 className="mt-1 text-2xl font-semibold">Your applications</h1>
        </div>
        <div className="flex flex-wrap items-start gap-2">
          <AccountAuthForms
            capabilities={authCapabilities}
            signedIn
            onSessionRevoked={() => {
              clearPrivateAccount();
            }}
          />
          <button disabled={busy} onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
      </div>
      {status}
      {!workspace ? (
        <div className="rounded-xl border p-8 text-center">
          <h2 className="text-lg font-semibold">Set up your workspace</h2>
          <p className="mt-1 text-sm text-lantern-muted">
            Your private workspace holds your applications and their activity.
          </p>
          <button
            disabled={busy}
            className="mt-5 bg-lantern-moss text-white"
            onClick={() => void provisionWorkspace()}
          >
            {busy ? "Setting up…" : "Set up workspace"}
          </button>
        </div>
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="space-y-6">
            {applications.length ? (
              <section className="space-y-4 rounded-xl border p-6">
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <h2 className="text-lg font-semibold">Activity</h2>
                  <select
                    className="min-w-56"
                    value={selectedApplicationId}
                    onChange={(event) =>
                      setSelectedApplicationId(event.target.value)
                    }
                    aria-label="Application for activity"
                  >
                    {applications.map((application) => (
                      <option key={application.id} value={application.id}>
                        {application.name}
                      </option>
                    ))}
                  </select>
                </div>
                {applications
                  .filter(
                    (application) => application.id === selectedApplicationId,
                  )
                  .map((application) => (
                    <AccountActivity
                      key={`${workspace.companyId}:${application.id}`}
                      application={application}
                      workspaceCompanyId={workspace.companyId}
                      onSessionExpired={() => {
                        clearPrivateAccount();
                        setMessage("Your session expired. Sign in again.");
                      }}
                    />
                  ))}
              </section>
            ) : null}
            {applications.length ? (
              applications.map((application) => (
                <ApplicationCard
                  key={application.id}
                  application={application}
                  busy={busy}
                  onSave={updateSummary}
                />
              ))
            ) : (
              <div className="rounded-xl border border-dashed p-8 text-center">
                <h2 className="font-semibold">No applications yet.</h2>
                <p className="mt-1 text-sm text-lantern-muted">
                  Describe your first product to get started.
                </p>
              </div>
            )}
          </div>
          <form
            className="space-y-4 rounded-xl border p-6 lg:sticky lg:top-20"
            onSubmit={(event) => void createApplication(event)}
          >
            <h2 className="text-lg font-semibold">Create an application</h2>
            <label className="block">
              Name
              <input
                disabled={busy || Boolean(pendingCreate)}
                className="mt-1.5 block w-full"
                maxLength={120}
                value={appName}
                onChange={(event) => setAppName(event.target.value)}
                required
              />
            </label>
            <label className="block">
              What does it do?
              <textarea
                disabled={busy || Boolean(pendingCreate)}
                className="mt-1.5 block w-full"
                rows={4}
                maxLength={2000}
                value={summary}
                onChange={(event) => setSummary(event.target.value)}
                required
              />
            </label>
            <button
              disabled={busy}
              className="w-full bg-lantern-moss text-white"
            >
              {pendingCreate
                ? "Retry same creation"
                : busy
                  ? "Working…"
                  : "Create application"}
            </button>
          </form>
        </div>
      )}
    </section>
  );
}

function ApplicationCard({
  application,
  busy,
  onSave,
}: {
  application: AccountApplication;
  busy: boolean;
  onSave: (application: AccountApplication, summary: string) => Promise<void>;
}) {
  const [summary, setSummary] = useState(application.productSummary);
  return (
    <form
      className="space-y-4 rounded-xl border p-6"
      onSubmit={(event) => {
        event.preventDefault();
        void onSave(application, summary);
      }}
    >
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{application.name}</h2>
        <span className="rounded-full bg-lantern-moss-soft px-2.5 py-0.5 text-xs font-semibold text-lantern-moss-strong capitalize">
          {application.status}
        </span>
      </div>
      <label className="block">
        Product summary
        <textarea
          disabled={busy || application.status !== "draft"}
          className="mt-1.5 block w-full"
          rows={3}
          value={summary}
          onChange={(event) => setSummary(event.target.value)}
          required
        />
      </label>
      {application.status === "draft" ? (
        <button disabled={busy}>Save summary</button>
      ) : null}
    </form>
  );
}
