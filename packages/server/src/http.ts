import type { RequestHandler, Response } from "express";
import { z } from "zod";
import { enrichLogContext } from "@lantern/observability";
import type { AuthSession } from "./auth.js";

type SessionResolver = (
  request: Parameters<RequestHandler>[0],
) => Promise<AuthSession | null>;

const OperatorSchema = z
  .object({ id: z.string(), email: z.email(), name: z.string() })
  .strict();

export function operatorFrom(response: Response): AuthSession["user"] {
  return OperatorSchema.parse(response.locals.operator as unknown);
}

export function requireOperator(
  sessionResolver: SessionResolver,
): RequestHandler {
  return async (request, response, next) => {
    const session = await sessionResolver(request);
    if (!session) {
      response.status(401).json({ error: "unauthorized" });
      return;
    }
    response.locals.operator = session.user;
    enrichLogContext({ actorKind: "human", actorId: session.user.id });
    next();
  };
}

export function corsForTrustedOrigins(
  trustedOrigins: readonly string[],
): RequestHandler {
  const trusted = new Set(trustedOrigins);
  return (request, response, next) => {
    const origin = request.header("origin");
    if (origin && trusted.has(origin)) {
      response.setHeader("Access-Control-Allow-Origin", origin);
      response.setHeader("Access-Control-Allow-Credentials", "true");
      response.setHeader("Vary", "Origin");
      response.setHeader(
        "Access-Control-Allow-Methods",
        "GET,HEAD,POST,PATCH,DELETE,OPTIONS",
      );
      response.setHeader(
        "Access-Control-Allow-Headers",
        request.header("access-control-request-headers") ?? "content-type",
      );
    }
    if (request.method === "OPTIONS") {
      response.status(204).end();
      return;
    }
    next();
  };
}

export function requireTrustedOrigin(
  trustedOrigins: readonly string[],
): RequestHandler {
  const trusted = new Set(trustedOrigins);
  return (request, response, next) => {
    // Read-only requests are exempt: they carry no state change, CORS still
    // blocks the response from untrusted origins, and every /api route
    // additionally requires an authenticated operator session.
    if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return next();
    const origin = request.header("origin");
    if (!origin || !trusted.has(origin)) {
      response.status(403).json({ error: "untrusted_origin" });
      return;
    }
    next();
  };
}
