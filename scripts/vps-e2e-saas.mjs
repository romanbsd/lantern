#!/usr/bin/env node
// Disposable same-host HTTPS/SMTP/PG acceptance. No external providers or mail.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { request } from "node:https";

const origin = new URL(process.env.LANTERN_E2E_PUBLIC_URL ?? "");
assert.equal(origin.hostname, "lantern-e2e.localhost");
assert.equal(origin.protocol, "https:");
const ca = await readFile("/etc/lantern/e2e-cert.pem");
const password = `Fixture-${randomUUID()}`;
function call(path, { method = "GET", body, cookie } = {}) {
  assert.ok(path.startsWith("/") && !path.startsWith("//"));
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = request(
      {
        hostname: "127.0.0.1",
        port: 443,
        servername: origin.hostname,
        ca,
        path,
        method,
        timeout: 15_000,
        headers: {
          host: origin.host,
          origin: origin.origin,
          ...(cookie ? { cookie } : {}),
          ...(payload
            ? {
                "content-type": "application/json",
                "content-length": Buffer.byteLength(payload),
              }
            : {}),
        },
      },
      (response) => {
        const chunks = [];
        let size = 0;
        response.on("data", (chunk) => {
          size += chunk.length;
          if (size > 2_000_000) {
            response.destroy(new Error("Fixture response limit exceeded"));
            return;
          }
          chunks.push(chunk);
        });
        response.on("error", reject);
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let value;
          if (
            response.headers["content-type"]?.includes("application/json") &&
            text
          ) {
            try {
              value = JSON.parse(text);
            } catch {
              reject(new Error("Invalid fixture JSON"));
              return;
            }
          }
          resolve({
            status: response.statusCode,
            headers: response.headers,
            value,
            text,
          });
        });
      },
    );
    req.on("timeout", () =>
      req.destroy(new Error("Fixture request timed out")),
    );
    req.on("error", reject);
    req.end(payload);
  });
}
async function mailLink(email, subject) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const response = await fetch("http://127.0.0.1:8025/messages");
    assert.equal(response.status, 200);
    const messages = await response.json();
    const message = [...messages]
      .reverse()
      .find((entry) => entry.to.includes(email) && entry.subject === subject);
    if (message) {
      const link = new URL(message.text.match(/https:\/\/\S+/)?.[0] ?? "");
      assert.equal(link.origin, origin.origin);
      return link;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Fixture authentication email was not delivered");
}
function cookieFor(response) {
  const cookies = response.headers["set-cookie"] ?? [];
  assert.ok(
    cookies.some((value) => /;\s*Secure(?:;|$)/i.test(value)),
    "Expected secure session cookie",
  );
  return cookies.map((value) => value.split(";", 1)[0]).join("; ");
}
async function customer(label) {
  const email = `${randomUUID()}@example.test`;
  const signup = await call("/api/auth/sign-up/email", {
    method: "POST",
    body: { email, password, name: label },
  });
  assert.equal(signup.status, 200);
  assert.equal(
    (await call("/api/account/workspace", { method: "POST", body: {} })).status,
    401,
  );
  const verification = await mailLink(email, "Verify your Lantern account");
  assert.equal(
    (await call(verification.pathname + verification.search)).status,
    302,
  );
  const signedIn = await call("/api/auth/sign-in/email", {
    method: "POST",
    body: { email, password },
  });
  assert.equal(signedIn.status, 200);
  const cookie = cookieFor(signedIn);
  const workspace = await call("/api/account/workspace", {
    method: "POST",
    cookie,
    body: {},
  });
  assert.equal(workspace.status, 201);
  const input = {
    requestId: randomUUID(),
    name: label,
    productSummary: `${label} private product`,
  };
  const application = await call("/api/account/applications", {
    method: "POST",
    cookie,
    body: input,
  });
  assert.equal(application.status, 201);
  const replay = await call("/api/account/applications", {
    method: "POST",
    cookie,
    body: input,
  });
  assert.equal(replay.status, 200);
  assert.equal(replay.value.application.id, application.value.application.id);
  return {
    email,
    cookie,
    applicationId: application.value.application.id,
    companyId: workspace.value.workspace.companyId,
  };
}

const portal = await call("/account");
assert.equal(portal.status, 200);
assert.ok(
  portal.text.includes("Sign in to Lantern"),
  "Compiled customer portal missing",
);
const capabilities = await call("/api/account/auth-capabilities");
assert.equal(capabilities.value.registrationEnabled, true);
const first = await customer("First fixture owner");
const second = await customer("Second fixture owner");
assert.notEqual(first.companyId, second.companyId);
for (const [owner, other] of [
  [first, second],
  [second, first],
]) {
  const listed = await call("/api/account/applications", {
    cookie: owner.cookie,
  });
  assert.deepEqual(
    listed.value.applications.map((entry) => entry.id),
    [owner.applicationId],
  );
  assert.equal(
    (
      await call(`/api/account/applications/${other.applicationId}`, {
        method: "PATCH",
        cookie: owner.cookie,
        body: { productSummary: "forged" },
      })
    ).status,
    404,
  );
  const activity = await call(
    `/api/account/applications/${owner.applicationId}/activity`,
    { cookie: owner.cookie },
  );
  assert.equal(activity.status, 200);
  assert.equal(activity.value.readiness.allowed, false);
  assert.equal(
    (
      await call(`/api/account/applications/${other.applicationId}/activity`, {
        cookie: owner.cookie,
      })
    ).status,
    404,
  );
}
assert.equal(
  (
    await call("/api/auth/request-password-reset", {
      method: "POST",
      body: { email: first.email, redirectTo: `${origin.origin}/account` },
    })
  ).status,
  200,
);
const reset = await mailLink(first.email, "Reset your Lantern password");
const redirect = await call(reset.pathname + reset.search);
assert.equal(redirect.status, 302);
const callback = new URL(redirect.headers.location, origin);
assert.equal(callback.origin, origin.origin);
const newPassword = `Recovered-${randomUUID()}`;
assert.equal(
  (
    await call("/api/auth/reset-password", {
      method: "POST",
      body: { token: callback.searchParams.get("token"), newPassword },
    })
  ).status,
  200,
);
assert.equal(
  (await call("/api/account/workspace", { cookie: first.cookie })).status,
  401,
);
const recovered = await call("/api/auth/sign-in/email", {
  method: "POST",
  body: { email: first.email, password: newPassword },
});
assert.equal(recovered.status, 200);
const recoveredWorkspace = await call("/api/account/workspace", {
  cookie: cookieFor(recovered),
});
assert.equal(recoveredWorkspace.status, 200);
assert.equal(recoveredWorkspace.value.workspace.companyId, first.companyId);
assert.equal(
  (await call("/api/account/workspace", { cookie: second.cookie })).status,
  200,
);
console.log(
  "SaaS same-host HTTPS/SMTP registration, isolation, idempotency, paused admission and recovery passed; no external calls.",
);
