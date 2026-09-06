import { createHash, timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";
import type { LanternLogger } from "@lantern/observability";

export function createPayloadServiceAuth(options: {
  secrets: readonly string[];
  serviceId: string;
  logger: LanternLogger;
  eventType: string;
  message: string;
}): RequestHandler {
  return (request, response, next) => {
    const authorization = request.header("authorization") ?? "";
    const supplied = authorization.startsWith("Bearer ")
      ? authorization.slice("Bearer ".length)
      : "";
    const serviceId = request.header("x-lantern-service-id") ?? "";
    const credentialsMatch = options.secrets.some((secret) =>
      safeEqual(supplied, secret),
    );
    const authenticated =
      safeEqual(serviceId, options.serviceId) && credentialsMatch;
    if (!authenticated) {
      options.logger.warn(
        { eventType: options.eventType, serviceId },
        options.message,
      );
      response.status(401).json({ error: "unauthorized" });
      return;
    }
    next();
  };
}

function safeEqual(left: string, right: string): boolean {
  const leftDigest = createHash("sha256").update(left).digest();
  const rightDigest = createHash("sha256").update(right).digest();
  return timingSafeEqual(leftDigest, rightDigest);
}
