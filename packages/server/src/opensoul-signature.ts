import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { Request } from "express";
import { canonicalJson, type OpenSoulTaskStore } from "@lantern/db";

const MAX_SIGNATURE_LIFETIME_MS = 5 * 60 * 1_000;

export class OpenSoulAuthenticationError extends Error {
  override readonly name = "OpenSoulAuthenticationError";
}

export class OpenSoulReplayError extends Error {
  override readonly name = "OpenSoulReplayError";
}

export type OpenSoulSignatureHeaders = {
  serviceId: string;
  issuedAt: string;
  expiresAt: string;
  nonce: string;
  signature: string;
};

export function signOpenSoulRequest(options: {
  secret: string;
  method: string;
  path: string;
  body: unknown;
  headers: Omit<OpenSoulSignatureHeaders, "signature">;
}): OpenSoulSignatureHeaders {
  const digest = bodyDigest(options.body);
  const signature = createHmac("sha256", options.secret)
    .update(
      signaturePayload({
        ...options.headers,
        method: options.method,
        path: options.path,
        bodySha256: digest,
      }),
    )
    .digest("hex");
  return { ...options.headers, signature: `sha256=${signature}` };
}

export async function authenticateOpenSoulRequest(options: {
  request: Request;
  store: OpenSoulTaskStore;
  secrets: readonly string[];
  expectedServiceId: string;
  clock?: () => Date;
}): Promise<{ requestSha256: string }> {
  const headers = readHeaders(options.request);
  const now = (options.clock ?? (() => new Date()))();
  const issuedAt = new Date(headers.issuedAt);
  const expiresAt = new Date(headers.expiresAt);
  if (
    headers.serviceId !== options.expectedServiceId ||
    !Number.isFinite(issuedAt.getTime()) ||
    !Number.isFinite(expiresAt.getTime()) ||
    issuedAt.getTime() > now.getTime() + 30_000 ||
    expiresAt.getTime() <= now.getTime() ||
    expiresAt.getTime() <= issuedAt.getTime() ||
    expiresAt.getTime() - issuedAt.getTime() > MAX_SIGNATURE_LIFETIME_MS
  ) {
    throw new OpenSoulAuthenticationError(
      "Invalid or expired OpenSoul request",
    );
  }

  const requestSha256 = bodyDigest(options.request.body);
  const payload = signaturePayload({
    ...headers,
    method: options.request.method,
    path: options.request.originalUrl,
    bodySha256: requestSha256,
  });
  const supplied = headers.signature.startsWith("sha256=")
    ? headers.signature.slice("sha256=".length)
    : "";
  const authenticated = options.secrets
    .map((secret) =>
      safeEqualHex(
        supplied,
        createHmac("sha256", secret).update(payload).digest("hex"),
      ),
    )
    .reduce((matched, candidate) => matched || candidate, false);
  if (!authenticated) {
    throw new OpenSoulAuthenticationError("Invalid OpenSoul request signature");
  }
  if (
    !(await options.store.claimNonce(
      headers.serviceId,
      headers.nonce,
      requestSha256,
      expiresAt,
    ))
  ) {
    throw new OpenSoulReplayError("OpenSoul request nonce was already used");
  }
  return { requestSha256 };
}

function readHeaders(request: Request): OpenSoulSignatureHeaders {
  const headers = {
    serviceId: request.header("x-lantern-service-id") ?? "",
    issuedAt: request.header("x-lantern-issued-at") ?? "",
    expiresAt: request.header("x-lantern-expires-at") ?? "",
    nonce: request.header("x-lantern-nonce") ?? "",
    signature: request.header("x-lantern-signature") ?? "",
  };
  if (
    !/^[a-z][a-z0-9-]{2,63}$/u.test(headers.serviceId) ||
    !/^[0-9a-f-]{36}$/iu.test(headers.nonce)
  ) {
    throw new OpenSoulAuthenticationError(
      "Missing OpenSoul authentication headers",
    );
  }
  return headers;
}

function signaturePayload(input: {
  serviceId: string;
  method: string;
  path: string;
  issuedAt: string;
  expiresAt: string;
  nonce: string;
  bodySha256: string;
}): string {
  return [
    "lantern-opensoul-v1",
    input.serviceId,
    input.method.toUpperCase(),
    input.path,
    input.issuedAt,
    input.expiresAt,
    input.nonce,
    input.bodySha256,
  ].join("\n");
}

function bodyDigest(body: unknown): string {
  return createHash("sha256")
    .update(canonicalJson(body ?? null))
    .digest("hex");
}

function safeEqualHex(left: string, right: string): boolean {
  if (!/^[a-f0-9]{64}$/u.test(left)) return false;
  return timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
}
