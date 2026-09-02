import { useEffect, useMemo, useState } from "react";
import {
  ApprovalsResponseSchema,
  OperatorApplicationSchema,
  ApplicationsResponseSchema,
  type CreateApplicationRequest,
} from "@lantern/contracts";
import { signOutOperator } from "../auth.js";
import { apiRequest, isApiError } from "../api.js";
import { microsToUsd, usdToMicros } from "../money.js";
import type {
  Approval,
  Operator,
  Application,
  ApplicationControls,
} from "../types.js";
import { NewApplicationForm } from "./NewApplicationForm.js";

type OperatorDashboardProps = {
  operator: Operator;
  onSignedOut: () => void;
};

const controlLabels: Array<{ key: keyof ApplicationControls; label: string }> =
  [
    { key: "externalActionsEnabled", label: "External actions enabled" },
    { key: "modelActionsEnabled", label: "Model actions enabled" },
    { key: "publishingEnabled", label: "Publishing enabled" },
  ];

async function fetchApprovals(applicationId: string): Promise<Approval[]> {
  return ApprovalsResponseSchema.parse(
    await apiRequest(`/api/applications/${applicationId}/approvals`),
  ).approvals;
}

export function OperatorDashboard({
  operator,
  onSignedOut,
}: OperatorDashboardProps) {
  const [applications, setApplications] = useState<Application[]>([]);
  const [selectedApplicationId, setSelectedApplicationId] = useState<
    string | null
  >(null);
  const [loadingApplications, setLoadingApplications] = useState(true);
  const [applicationsError, setApplicationsError] = useState<string | null>(
    null,
  );
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [loadingApprovals, setLoadingApprovals] = useState(false);
  const [approvalsError, setApprovalsError] = useState<string | null>(null);
  const [controlError, setControlError] = useState<string | null>(null);
  const [budgetInput, setBudgetInput] = useState("");
  const [budgetError, setBudgetError] = useState<string | null>(null);
  const [savingBudget, setSavingBudget] = useState(false);
  const [resolveAction, setResolveAction] = useState<string | null>(null);

  const selectedApplication = useMemo(
    () =>
      applications.find(
        (application) => application.id === selectedApplicationId,
      ) ?? null,
    [applications, selectedApplicationId],
  );

  useEffect(() => {
    setBudgetInput(
      selectedApplication
        ? microsToUsd(selectedApplication.defaultMonthlyBudgetMicros)
        : "",
    );
    setBudgetError(null);
  }, [selectedApplication]);

  useEffect(() => {
    let active = true;

    const loadApplications = async () => {
      try {
        const response = ApplicationsResponseSchema.parse(
          await apiRequest("/api/applications"),
        );
        if (!active) return;
        setApplications(response.applications);
        setApplicationsError(null);
        setSelectedApplicationId(
          (current) => current ?? response.applications[0]?.id ?? null,
        );
      } catch (error) {
        if (!active) return;
        setApplications([]);
        if (isApiError(error)) {
          setApplicationsError(error.message);
          return;
        }
        setApplicationsError("Unable to load applications.");
      } finally {
        if (active) {
          setLoadingApplications(false);
        }
      }
    };

    void loadApplications();

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!selectedApplicationId) {
      setApprovals([]);
      return;
    }

    let active = true;
    setLoadingApprovals(true);
    setApprovalsError(null);

    const loadApprovals = async () => {
      try {
        const approvals = await fetchApprovals(selectedApplicationId);
        if (!active) return;
        setApprovals(approvals);
      } catch (error) {
        if (!active) return;
        if (isApiError(error)) {
          setApprovalsError(error.message);
          return;
        }
        setApprovalsError("Unable to load approvals.");
      } finally {
        if (active) {
          setLoadingApprovals(false);
        }
      }
    };

    void loadApprovals();
    return () => {
      active = false;
    };
  }, [selectedApplicationId]);

  const changeApplication = (applicationId: string) => {
    if (applicationId === selectedApplicationId) return;
    setApprovals([]);
    setApprovalsError(null);
    setControlError(null);
    setBudgetError(null);
    setResolveAction(null);
    setSelectedApplicationId(applicationId);
  };

  const onSaveBudget = async () => {
    if (!selectedApplication) return;
    const monthlyLimitMicros = usdToMicros(budgetInput);
    if (monthlyLimitMicros === null) {
      setBudgetError(
        "Enter a valid USD amount, e.g. 12.50 (at most six decimal places).",
      );
      return;
    }
    setSavingBudget(true);
    setBudgetError(null);
    try {
      await apiRequest(
        `/api/applications/${selectedApplication.id}/budget-limit`,
        {
          method: "PATCH",
          body: JSON.stringify({ monthlyLimitMicros }),
        },
      );
      setApplications((currentApplications) =>
        currentApplications.map((application) =>
          application.id === selectedApplication.id
            ? { ...application, defaultMonthlyBudgetMicros: monthlyLimitMicros }
            : application,
        ),
      );
    } catch (error) {
      setBudgetError(
        isApiError(error)
          ? error.message
          : "Unable to update the monthly ceiling.",
      );
    } finally {
      setSavingBudget(false);
    }
  };

  const onCreateApplication = async (input: CreateApplicationRequest) => {
    try {
      const created = OperatorApplicationSchema.parse(
        await apiRequest("/api/applications", {
          method: "POST",
          body: JSON.stringify(input),
        }),
      );
      setApplications((current) =>
        [...current, created].sort((a, b) => a.slug.localeCompare(b.slug)),
      );
      setSelectedApplicationId(created.id);
      setApplicationsError(null);
    } catch (error) {
      throw new Error(
        isApiError(error) ? error.message : "Unable to create application.",
        { cause: error },
      );
    }
  };

  const onResolveApproval = async (
    approvalId: string,
    status: "approved" | "rejected",
  ) => {
    if (!selectedApplication) return;
    setResolveAction(approvalId);

    try {
      await apiRequest(
        `/api/applications/${selectedApplication.id}/approvals/${approvalId}/resolve`,
        {
          method: "POST",
          body: JSON.stringify({ status }),
        },
      );

      setApprovals(await fetchApprovals(selectedApplication.id));
      setApprovalsError(null);
    } catch (error) {
      if (isApiError(error)) {
        setApprovalsError(error.message);
        return;
      }
      setApprovalsError("Unable to process approval.");
    } finally {
      setResolveAction(null);
    }
  };

  const onToggleControl = async (
    key: keyof ApplicationControls,
    checked: boolean,
  ) => {
    if (!selectedApplication) return;
    setControlError(null);

    try {
      await apiRequest(`/api/applications/${selectedApplication.id}/controls`, {
        method: "PATCH",
        body: JSON.stringify({ [key]: checked }),
      });

      setApplications((currentApplications) =>
        currentApplications.map((application: Application) => {
          if (application.id !== selectedApplication.id) return application;
          return {
            ...application,
            controls: {
              ...application.controls,
              [key]: checked,
            },
          };
        }),
      );
    } catch (error) {
      if (isApiError(error)) {
        setControlError(error.message);
        return;
      }
      setControlError("Unable to update control.");
    }
  };

  const onSignOut = async () => {
    try {
      await signOutOperator();
      onSignedOut();
    } catch {
      setControlError("Unable to sign out.");
    }
  };

  const activeApprovals = approvals.filter(
    (approval) => approval.status === "pending",
  );
  const applicationsLoaded = !loadingApplications && !applicationsError;
  const selectedApplicationName = selectedApplication?.name ?? "";

  return (
    <div className="layout">
      <aside className="sidebar">
        <header>
          <p>Signed in as {operator.email}</p>
          <button
            type="button"
            onClick={() => void onSignOut()}
            aria-label="Sign out"
          >
            Sign out
          </button>
        </header>
        <h2>Applications</h2>
        <NewApplicationForm onCreate={onCreateApplication} />
        {loadingApplications ? (
          <p role="status">Loading applications...</p>
        ) : applicationsError ? (
          <p role="alert">{applicationsError}</p>
        ) : applications.length === 0 ? (
          <p>No applications available.</p>
        ) : (
          <ul>
            {applications.map((application) => (
              <li key={application.id}>
                <button
                  type="button"
                  onClick={() => changeApplication(application.id)}
                  aria-label={`Select application ${application.name}`}
                  className={
                    application.id === selectedApplicationId ? "selected" : ""
                  }
                >
                  {application.name}
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>

      <main className="content">
        <h1>Operator Controls</h1>
        {!applicationsLoaded ? (
          <p>Loading...</p>
        ) : !selectedApplication ? (
          <p role="status">Select an application to continue.</p>
        ) : (
          <section>
            <section className="card">
              <h2>{selectedApplication.name}</h2>
              <p>Slug: {selectedApplication.slug}</p>
              <p>Status: {selectedApplication.status}</p>
              <form
                className="budget-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void onSaveBudget();
                }}
              >
                <label htmlFor="monthly-budget">
                  Monthly spending ceiling (USD)
                </label>
                <div>
                  <input
                    id="monthly-budget"
                    inputMode="decimal"
                    value={budgetInput}
                    onChange={(event) => setBudgetInput(event.target.value)}
                    aria-describedby={budgetError ? "budget-error" : undefined}
                  />
                  <button type="submit" disabled={savingBudget}>
                    {savingBudget ? "Saving..." : "Save ceiling"}
                  </button>
                </div>
                {budgetError ? (
                  <p id="budget-error" role="alert">
                    {budgetError}
                  </p>
                ) : null}
              </form>
              {controlError ? <p role="alert">{controlError}</p> : null}
              <fieldset className="control-list">
                <legend>Kill-switch controls</legend>
                {controlLabels.map(
                  ({
                    key,
                    label,
                  }: {
                    key: keyof ApplicationControls;
                    label: string;
                  }) => (
                    <label key={key}>
                      <input
                        type="checkbox"
                        checked={selectedApplication.controls[key]}
                        aria-label={label}
                        onChange={(event) =>
                          void onToggleControl(key, event.target.checked)
                        }
                      />
                      {label}
                    </label>
                  ),
                )}
              </fieldset>
            </section>

            <section className="card" aria-live="polite">
              <h3>Pending approvals for {selectedApplicationName}</h3>
              {loadingApprovals ? (
                <p role="status">Loading approvals...</p>
              ) : approvalsError ? (
                <p role="alert">{approvalsError}</p>
              ) : activeApprovals.length === 0 ? (
                <p>No pending approvals.</p>
              ) : (
                <ul>
                  {activeApprovals.map((approval) => (
                    <li key={approval.id} className="approval-row">
                      <div>
                        <p>
                          {approval.assetTitle ?? approval.assetId}
                          {approval.assetTitle ? (
                            <span className="approval-meta">
                              {approval.assetId}
                            </span>
                          ) : null}
                        </p>
                        <p className="approval-meta">
                          {[
                            approval.assetChannel,
                            approval.assetFormat,
                            approval.assetRisk,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      </div>
                      <div>
                        <button
                          type="button"
                          disabled={resolveAction === approval.id}
                          onClick={() =>
                            void onResolveApproval(approval.id, "approved")
                          }
                          aria-label={`Approve approval ${approval.assetId}`}
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          disabled={resolveAction === approval.id}
                          onClick={() =>
                            void onResolveApproval(approval.id, "rejected")
                          }
                          aria-label={`Reject approval ${approval.assetId}`}
                        >
                          Reject
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </section>
        )}
      </main>
    </div>
  );
}
