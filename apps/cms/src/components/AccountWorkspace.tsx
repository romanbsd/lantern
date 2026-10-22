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

export function AccountWorkspace() {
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
    setSignedIn(false);
    setWorkspace(null);
    setApplications([]);
    setSelectedApplicationId("");
  }

  async function refreshAccount() {
    const session = await authRequest("get-session");
    setSignedIn(session);
    if (!session) {
      clearPrivateAccount();
      return;
    }
    const result = await accountRequest("/api/account/workspace");
    if (!result.ok || !result.value) throw new Error("Account unavailable");
    const value = result.value as { workspace: Workspace | null };
    setWorkspace(value.workspace);
    if (value.workspace) await refreshApplications();
    else {
      setApplications([]);
      setSelectedApplicationId("");
    }
  }

  async function refreshApplications() {
    const result = await accountRequest("/api/account/applications");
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
    void refreshAccount().catch(() =>
      setMessage("Could not load account. Please retry."),
    );
  }, []);

  async function submitAuth(
    event: SyntheticEvent<HTMLFormElement>,
    action: "sign-in" | "sign-up",
  ) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const ok = await authRequest(
        `${action}/email`,
        action === "sign-up" ? { name, email, password } : { email, password },
      );
      if (!ok) throw new Error("Auth refused");
      await refreshAccount();
      if (!signedIn) setSignedIn(true);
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
    setBusy(true);
    setMessage("");
    try {
      const result = await accountRequest("/api/account/workspace", "POST", {});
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
      const result = await accountRequest(
        "/api/account/applications",
        "POST",
        request,
      );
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
      createInFlight.current = false;
      setBusy(false);
    }
  }

  async function updateSummary(
    application: AccountApplication,
    productSummary: string,
  ) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const result = await accountRequest(
        `/api/account/applications/${encodeURIComponent(application.id)}`,
        "PATCH",
        { productSummary },
      );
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

  if (!signedIn)
    return (
      <section className="space-y-6">
        <h1 className="text-3xl font-semibold">Your account</h1>
        <form
          className="max-w-lg space-y-4 rounded-xl border p-5"
          onSubmit={(event) => void submitAuth(event, "sign-in")}
        >
          <h2 className="text-xl font-semibold">Sign in</h2>
          <label className="block">
            Email
            <input
              className="mt-1 block w-full rounded border p-2"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          </label>
          <label className="block">
            Password
            <input
              className="mt-1 block w-full rounded border p-2"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
          </label>
          <button
            disabled={busy}
            className="rounded bg-lantern-moss px-4 py-2 text-white"
          >
            {busy ? "Working…" : "Sign in"}
          </button>
        </form>
        <details className="max-w-lg rounded-xl border p-5">
          <summary className="cursor-pointer font-semibold">
            Create an account
          </summary>
          <form
            className="mt-4 space-y-4"
            onSubmit={(event) => void submitAuth(event, "sign-up")}
          >
            <label className="block">
              Name
              <input
                className="mt-1 block w-full rounded border p-2"
                autoComplete="name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
              />
            </label>
            <label className="block">
              Email
              <input
                className="mt-1 block w-full rounded border p-2"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
              />
            </label>
            <label className="block">
              Password
              <input
                className="mt-1 block w-full rounded border p-2"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
            </label>
            <button disabled={busy} className="rounded border px-4 py-2">
              Create account
            </button>
          </form>
        </details>
        {message ? <p role="status">{message}</p> : null}
      </section>
    );

  return (
    <section className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold">Your applications</h1>
          <p className="mt-1 text-sm text-lantern-ink/60">
            Private workspace · {workspace?.name ?? "not set up"}
          </p>
        </div>
        <button
          disabled={busy}
          className="rounded border px-3 py-2"
          onClick={() => void signOut()}
        >
          Sign out
        </button>
      </div>
      {!workspace ? (
        <div className="rounded-xl border p-5">
          <p>Set up your private workspace to create applications.</p>
          <button
            disabled={busy}
            className="mt-3 rounded bg-lantern-moss px-4 py-2 text-white"
            onClick={() => void provisionWorkspace()}
          >
            {busy ? "Working…" : "Set up workspace"}
          </button>
        </div>
      ) : (
        <>
          <form
            className="space-y-4 rounded-xl border p-5"
            onSubmit={(event) => void createApplication(event)}
          >
            <h2 className="text-xl font-semibold">Create an application</h2>
            <label className="block">
              Name
              <input
                disabled={busy || Boolean(pendingCreate)}
                className="mt-1 block w-full max-w-xl rounded border p-2"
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
                className="mt-1 block w-full max-w-xl rounded border p-2"
                rows={3}
                maxLength={2000}
                value={summary}
                onChange={(event) => setSummary(event.target.value)}
                required
              />
            </label>
            <button
              disabled={busy}
              className="rounded bg-lantern-moss px-4 py-2 text-white"
            >
              {pendingCreate
                ? "Retry same creation"
                : busy
                  ? "Working…"
                  : "Create application"}
            </button>
          </form>
          <div className="space-y-4">
            {applications.length ? (
              <section className="space-y-4 rounded-xl border p-5">
                <label className="block font-medium">
                  Application activity
                  <select
                    className="mt-1 block w-full max-w-xl rounded border p-2"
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
                </label>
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
              <p className="rounded-xl border p-5">No applications yet.</p>
            )}
          </div>
        </>
      )}
      {message ? <p role="status">{message}</p> : null}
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
      className="space-y-3 rounded-xl border p-5"
      onSubmit={(event) => {
        event.preventDefault();
        void onSave(application, summary);
      }}
    >
      <div>
        <h2 className="text-xl font-semibold">{application.name}</h2>
        <p className="text-sm text-lantern-ink/60">{application.status}</p>
      </div>
      <label className="block">
        Product summary
        <textarea
          disabled={busy || application.status !== "draft"}
          className="mt-1 block w-full rounded border p-2"
          rows={3}
          value={summary}
          onChange={(event) => setSummary(event.target.value)}
          required
        />
      </label>
      {application.status === "draft" ? (
        <button disabled={busy} className="rounded border px-3 py-2">
          Save summary
        </button>
      ) : null}
    </form>
  );
}
