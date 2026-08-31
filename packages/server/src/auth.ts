import type { Request, RequestHandler } from "express";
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
