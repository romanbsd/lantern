import type { Request, RequestHandler } from "express";
import { normalizeError, type LanternLogger } from "@lantern/observability";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { toNodeHandler } from "better-auth/node";
import type { LanternDatabase } from "@lantern/db";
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
    logger: LanternLogger;
  },
) {
  return betterAuth({
    baseURL: options.baseUrl,
    secret: options.secret,
    trustedOrigins: [...options.trustedOrigins],
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: {
        user: authUsers,
        session: authSessions,
        account: authAccounts,
        verification: authVerifications,
      },
    }),
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: false,
      disableSignUp: !options.signupEnabled,
    },
    rateLimit: {
      enabled: true,
      window: 60,
      max: 10,
    },
    logger: {
      level: "info",
      disableColors: true,
      log: (level, message, ...args) => {
        // Better Auth controls these arguments and may include credential or
        // session values. Keep useful Error diagnostics, but never forward
        // arbitrary argument strings or objects to application logs.
        const fields = {
          component: "better-auth",
          argumentCount: args.length,
          argumentTypes: args.map((argument) =>
            argument instanceof Error ? "Error" : typeof argument,
          ),
          errors: args
            .filter((argument): argument is Error => argument instanceof Error)
            .map(normalizeError),
        };
        switch (level) {
          case "debug":
            options.logger.debug(fields, message);
            break;
          case "info":
            options.logger.info(fields, message);
            break;
          case "warn":
            options.logger.warn(fields, message);
            break;
          case "error":
            options.logger.error(fields, message);
            break;
        }
      },
    },
  });
}

export type LanternAuth = ReturnType<typeof createAuth>;

export function createAuthHandler(auth: LanternAuth): RequestHandler {
  const handler = toNodeHandler(auth);
  return (request, response, next) => {
    void Promise.resolve(handler(request, response)).catch(next);
  };
}

function requestHeaders(request: Request): Headers {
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
  request: Request,
): Promise<AuthSession | null> {
  const result = await auth.api.getSession({
    headers: requestHeaders(request),
  });
  if (!result) return null;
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
  request: Request,
  hasGrant: (userId: string) => Promise<boolean>,
): Promise<AuthSession | null> {
  const session = await resolveSession(auth, request);
  if (!session || !(await hasGrant(session.user.id))) return null;
  return session;
}
