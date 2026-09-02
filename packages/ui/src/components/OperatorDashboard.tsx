import { useEffect, useMemo, useState } from "react";
import {
  ApprovalsResponseSchema,
  OperatorProjectSchema,
  ProjectsResponseSchema,
  type CreateApplicationRequest,
} from "@lantern/contracts";
import { signOutOperator } from "../auth.js";
import { apiRequest, isApiError } from "../api.js";
import { microsToUsd, usdToMicros } from "../money.js";
import type { Approval, Operator, Project, ProjectControls } from "../types.js";
import { NewApplicationForm } from "./NewApplicationForm.js";

type OperatorDashboardProps = {
  operator: Operator;
  onSignedOut: () => void;
};

const controlLabels: Array<{ key: keyof ProjectControls; label: string }> = [
  { key: "externalActionsEnabled", label: "External actions enabled" },
  { key: "modelActionsEnabled", label: "Model actions enabled" },
  { key: "publishingEnabled", label: "Publishing enabled" },
];

async function fetchApprovals(projectId: string): Promise<Approval[]> {
  return ApprovalsResponseSchema.parse(
    await apiRequest(`/api/projects/${projectId}/approvals`),
  ).approvals;
}

export function OperatorDashboard({
  operator,
  onSignedOut,
}: OperatorDashboardProps) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(
    null,
  );
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [loadingApprovals, setLoadingApprovals] = useState(false);
  const [approvalsError, setApprovalsError] = useState<string | null>(null);
  const [controlError, setControlError] = useState<string | null>(null);
  const [budgetInput, setBudgetInput] = useState("");
  const [budgetError, setBudgetError] = useState<string | null>(null);
  const [savingBudget, setSavingBudget] = useState(false);
  const [resolveAction, setResolveAction] = useState<string | null>(null);

  const selectedProject = useMemo(
    () => projects.find((project) => project.id === selectedProjectId) ?? null,
    [projects, selectedProjectId],
  );

  useEffect(() => {
    setBudgetInput(
      selectedProject
        ? microsToUsd(selectedProject.defaultMonthlyBudgetMicros)
        : "",
    );
    setBudgetError(null);
  }, [selectedProject]);

  useEffect(() => {
    let active = true;

    const loadProjects = async () => {
      try {
        const response = ProjectsResponseSchema.parse(
          await apiRequest("/api/projects"),
        );
        if (!active) return;
        setProjects(response.projects);
        setProjectsError(null);
        setSelectedProjectId(
          (current) => current ?? response.projects[0]?.id ?? null,
        );
      } catch (error) {
        if (!active) return;
        setProjects([]);
        if (isApiError(error)) {
          setProjectsError(error.message);
          return;
        }
        setProjectsError("Unable to load projects.");
      } finally {
        if (active) {
          setLoadingProjects(false);
        }
      }
    };

    void loadProjects();

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!selectedProjectId) {
      setApprovals([]);
      return;
    }

    let active = true;
    setLoadingApprovals(true);
    setApprovalsError(null);

    const loadApprovals = async () => {
      try {
        const approvals = await fetchApprovals(selectedProjectId);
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
  }, [selectedProjectId]);

  const changeProject = (projectId: string) => {
    if (projectId === selectedProjectId) return;
    setApprovals([]);
    setApprovalsError(null);
    setControlError(null);
    setBudgetError(null);
    setResolveAction(null);
    setSelectedProjectId(projectId);
  };

  const onSaveBudget = async () => {
    if (!selectedProject) return;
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
      await apiRequest(`/api/projects/${selectedProject.id}/budget-limit`, {
        method: "PATCH",
        body: JSON.stringify({ monthlyLimitMicros }),
      });
      setProjects((currentProjects) =>
        currentProjects.map((project) =>
          project.id === selectedProject.id
            ? { ...project, defaultMonthlyBudgetMicros: monthlyLimitMicros }
            : project,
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
      const created = OperatorProjectSchema.parse(
        await apiRequest("/api/projects", {
          method: "POST",
          body: JSON.stringify(input),
        }),
      );
      setProjects((current) =>
        [...current, created].sort((a, b) => a.slug.localeCompare(b.slug)),
      );
      setSelectedProjectId(created.id);
      setProjectsError(null);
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
    if (!selectedProject) return;
    setResolveAction(approvalId);

    try {
      await apiRequest(
        `/api/projects/${selectedProject.id}/approvals/${approvalId}/resolve`,
        {
          method: "POST",
          body: JSON.stringify({ status }),
        },
      );

      setApprovals(await fetchApprovals(selectedProject.id));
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
    key: keyof ProjectControls,
    checked: boolean,
  ) => {
    if (!selectedProject) return;
    setControlError(null);

    try {
      await apiRequest(`/api/projects/${selectedProject.id}/controls`, {
        method: "PATCH",
        body: JSON.stringify({ [key]: checked }),
      });

      setProjects((currentProjects) =>
        currentProjects.map((project: Project) => {
          if (project.id !== selectedProject.id) return project;
          return {
            ...project,
            controls: {
              ...project.controls,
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
  const projectsLoaded = !loadingProjects && !projectsError;
  const selectedProjectName = selectedProject?.name ?? "";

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
        <h2>Projects</h2>
        <NewApplicationForm onCreate={onCreateApplication} />
        {loadingProjects ? (
          <p role="status">Loading projects...</p>
        ) : projectsError ? (
          <p role="alert">{projectsError}</p>
        ) : projects.length === 0 ? (
          <p>No projects available.</p>
        ) : (
          <ul>
            {projects.map((project) => (
              <li key={project.id}>
                <button
                  type="button"
                  onClick={() => changeProject(project.id)}
                  aria-label={`Select project ${project.name}`}
                  className={project.id === selectedProjectId ? "selected" : ""}
                >
                  {project.name}
                </button>
              </li>
            ))}
          </ul>
        )}
      </aside>

      <main className="content">
        <h1>Operator Controls</h1>
        {!projectsLoaded ? (
          <p>Loading...</p>
        ) : !selectedProject ? (
          <p role="status">Select a project to continue.</p>
        ) : (
          <section>
            <section className="card">
              <h2>{selectedProject.name}</h2>
              <p>Slug: {selectedProject.slug}</p>
              <p>Status: {selectedProject.status}</p>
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
                    key: keyof ProjectControls;
                    label: string;
                  }) => (
                    <label key={key}>
                      <input
                        type="checkbox"
                        checked={selectedProject.controls[key]}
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
              <h3>Pending approvals for {selectedProjectName}</h3>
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
