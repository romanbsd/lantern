import express, {
  type ErrorRequestHandler,
  type Express,
  type RequestHandler,
} from "express";
import { ZodError } from "zod";
import { BudgetExceededError } from "@lantern/core";
import {
  IdempotencyConflictError,
  PostgresBudgetStore,
  PostgresProjectStore,
  ProjectConflictError,
  ProjectNotFoundError,
  ReservationStateError,
  type DatabaseClient,
  type ProjectStore,
} from "@lantern/db";
import type { AuthSession, LanternAuth } from "./auth.js";
import { createAuthHandler, resolveSession } from "./auth.js";
import {
  corsForTrustedOrigins,
  operatorFrom,
  requireOperator,
  requireTrustedOrigin,
} from "./http.js";
import { createApprovalsRouter } from "./routes/approvals.js";
import {
  createBudgetsRouter,
  type BudgetReservationStore,
} from "./routes/budgets.js";
import { createProjectsRouter } from "./routes/projects.js";
import { createRunsRouter, type RunControl } from "./routes/runs.js";

type SessionResolver = (
  request: Parameters<RequestHandler>[0],
) => Promise<AuthSession | null>;

export function createApp(options: {
  database: DatabaseClient;
  auth?: LanternAuth;
  sessionResolver?: SessionResolver;
  projectStore?: ProjectStore;
  budgetStore?: BudgetReservationStore;
  runControl?: RunControl;
  trustedOrigins: readonly string[];
}): Express {
  const app = express();
  const budgetStore =
    options.budgetStore ?? new PostgresBudgetStore(options.database.sql);
  const projectStore =
    options.projectStore ?? new PostgresProjectStore(options.database.sql);
  const auth = options.auth;
  const sessionResolver =
    options.sessionResolver ??
    (auth
      ? (request: Parameters<RequestHandler>[0]) =>
          resolveSession(auth, request)
      : undefined);
  if (!sessionResolver)
    throw new Error("An auth instance or session resolver is required");

  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(corsForTrustedOrigins(options.trustedOrigins));

  // Better Auth reads the raw request stream, so its handler must be mounted
  // before express.json() consumes the body.
  if (auth) app.all("/api/auth/*authPath", createAuthHandler(auth));

  app.use(express.json({ limit: "256kb" }));

  app.get("/healthz", async (_request, response) => {
    await options.database.sql`SELECT 1`;
    response.json({ status: "ok" });
  });

  app.use(
    "/api",
    requireTrustedOrigin(options.trustedOrigins),
    requireOperator(sessionResolver),
  );

  app.get("/api/session", (_request, response) => {
    response.json({ user: operatorFrom(response) });
  });
  app.use("/api/projects", createProjectsRouter(projectStore));
  app.use(
    "/api/projects/:projectId/budget-reservations",
    createBudgetsRouter(budgetStore),
  );
  app.use(
    "/api/projects/:projectId/approvals",
    createApprovalsRouter(options.database),
  );
  if (options.runControl) {
    app.use(
      "/api/applications/:applicationId/runs",
      createRunsRouter(options.database, options.runControl),
    );
  }

  // Express identifies error middleware by its four-argument arity.
  const errorHandler: ErrorRequestHandler = (
    error,
    _request,
    response,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _next,
  ) => {
    if (error instanceof ZodError) {
      response
        .status(400)
        .json({ error: "invalid_request", issues: error.issues });
      return;
    }
    if (error instanceof ProjectConflictError) {
      response.status(409).json({ error: error.name, message: error.message });
      return;
    }
    if (error instanceof ProjectNotFoundError) {
      response.status(404).json({ error: error.name, message: error.message });
      return;
    }
    if (
      error instanceof BudgetExceededError ||
      error instanceof IdempotencyConflictError ||
      error instanceof ReservationStateError
    ) {
      response.status(409).json({ error: error.name, message: error.message });
      return;
    }
    response.status(500).json({ error: "internal_error" });
  };
  app.use(errorHandler);
  return app;
}
