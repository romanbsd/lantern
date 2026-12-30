import type { Request, RequestHandler } from "express";
import { normalizeError, type LanternLogger } from "@lantern/observability";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { toNodeHandler } from "better-auth/node";
import type { LanternDatabase } from "@lantern/db";
import { AccountAuthCapabilitiesSchema } from "@lantern/contracts";
import type { AuthEmailSender } from "./auth-email.js";
import {
  authAccounts,
  authSessions,
  authUsers,
  authVerifications,
} from "@lantern/db";

export type AuthSession = {
  session: { id: string; userId: string };
  user: { id: string; email: string; name: string };
};

export function createAuth(
  db: LanternDatabase,
  options: {
    secret: string;
    baseUrl: string;
    trustedOrigins: readonly string[];
    signupEnabled: boolean;
    email?: AuthEmailSender;
    logger: LanternLogger;
  },
) {
  if (options.signupEnabled && !options.email)
    throw new Error(
      "Public registration requires authentication email delivery",
    );
  const email = options.email;
  const background = (task: Promise<unknown>) => {
    // The managed sender drains its bounded work. Never expose delivery
    // eligibility through anonymous auth responses or raw provider diagnostics.
    void task.catch(() =>
      options.logger.error(
        {
          eventType: "auth.background_failed",
          actor: { kind: "service", id: "better-auth" },
          errorCode: "background_task_failed",
          err: normalizeError(
            new Error("Authentication background task failed"),
          ),
        },
        "Authentication background task failed",
      ),
    );
  };
  return betterAuth({
    baseURL: options.baseUrl,
    secret: options.secret,
    trustedOrigins: [...options.trustedOrigins],
    database: drizzleAdapter(db, {
      provider: "pg",
      transaction: true,
      schema: {
        user: authUsers,
        session: authSessions,
        account: authAccounts,
        verification: authVerifications,
      },
    }),
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: email !== undefined,
      disableSignUp: !options.signupEnabled,
      revokeSessionsOnPasswordReset: true,
      ...(email
        ? {
            sendResetPassword: ({
              user,
              url,
            }: {
              user: { id: string; email: string };
              url: string;
            }) =>
              email.send({
                purpose: "password_reset",
                userId: user.id,
                to: user.email,
                url,
              }),
          }
        : {}),
    },
    ...(email
      ? {
          emailVerification: {
            sendOnSignUp: true,
            autoSignInAfterVerification: false,
            sendVerificationEmail: ({
              user,
              url,
            }: {
              user: { id: string; email: string };
              url: string;
            }) => {
              // Better Auth awaits resend directly, unlike password recovery.
              // Return the same generic outcome even if SMTP refuses delivery.
              background(
                email.send({
                  purpose: "verification",
                  userId: user.id,
                  to: user.email,
                  url,
                }),
              );
              return Promise.resolve();
            },
          },
        }
      : {}),
    user: { deleteUser: { enabled: false } },
    advanced: {
      disableOriginCheck: false,
      disableCSRFCheck: false,
      backgroundTasks: {
        handler: background,
      },
    },
    rateLimit: {
      enabled: true,
      window: 60,
      max: 10,
    },
    logger: {
      level: "info",
      disableColors: true,
      log: (level, _message, ...args) => {
        // Framework messages themselves can interpolate mailboxes, URLs or
        // tokens. Error messages/causes can too; only structural diagnostics
        // may cross this boundary, not arbitrary provider-controlled text.
        const fields = {
          eventType: "auth.framework_diagnostic",
          actor: { kind: "service", id: "better-auth" },
          component: "better-auth",
          argumentCount: args.length,
          argumentTypes: args.map((argument) =>
            argument instanceof Error ? "Error" : typeof argument,
          ),
          errors: args
            .filter((argument): argument is Error => argument instanceof Error)
            .map(() =>
              normalizeError(new Error("Authentication framework error")),
            ),
        };
        switch (level) {
          case "debug":
            options.logger.debug(fields, "Authentication framework diagnostic");
            break;
          case "info":
            options.logger.info(fields, "Authentication framework diagnostic");
            break;
          case "warn":
            options.logger.warn(fields, "Authentication framework diagnostic");
            break;
          case "error":
            options.logger.error(fields, "Authentication framework diagnostic");
            break;
        }
      },
    },
  });
}

export type LanternAuth = ReturnType<typeof createAuth>;

export function accountAuthCapabilities(auth: LanternAuth) {
  return AccountAuthCapabilitiesSchema.parse({
    schemaVersion: "1.0.0",
    registrationEnabled: !auth.options.emailAndPassword.disableSignUp,
    emailVerificationRequired:
      auth.options.emailAndPassword.requireEmailVerification,
    passwordRecoveryEnabled:
      typeof auth.options.emailAndPassword.sendResetPassword === "function",
  });
}

export function createAuthHandler(auth: LanternAuth): RequestHandler {
  const handler = toNodeHandler(auth);
  return (request, response, next) => {
    void Promise.resolve(handler(request, response)).catch(next);
  };
}

function requestHeaders(request: Pick<Request, "headers">): Headers {
  const headers = new Headers();
  for (const [key, raw] of Object.entries(request.headers)) {
    if (raw === undefined) continue;
    if (Array.isArray(raw)) raw.forEach((value) => headers.append(key, value));
    else headers.set(key, raw);
  }
  return headers;
}

export async function resolveSession(
  auth: LanternAuth,
  request: Pick<Request, "headers">,
): Promise<AuthSession | null> {
  const result = await auth.api.getSession({
    headers: requestHeaders(request),
  });
  if (!result) return null;
  // Enabling verification must not grandfather old unverified cookies into
  // customer or staff access. Better Auth's sign-in gate alone is insufficient.
  if (
    auth.options.emailAndPassword.requireEmailVerification &&
    !result.user.emailVerified
  )
    return null;
  return {
    session: { id: result.session.id, userId: result.session.userId },
    user: {
      id: result.user.id,
      email: result.user.email,
      name: result.user.name,
    },
  };
}

export async function resolveOperatorSession(
  auth: LanternAuth,
  request: Pick<Request, "headers">,
  hasGrant: (userId: string) => Promise<boolean>,
): Promise<AuthSession | null> {
  const session = await resolveSession(auth, request);
  if (!session || !(await hasGrant(session.user.id))) return null;
  return session;
}
