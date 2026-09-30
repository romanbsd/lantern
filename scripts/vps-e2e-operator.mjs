#!/usr/bin/env node

// Disposable first-user drill against the CMS running on the Ubuntu host.
// Never print credentials, cookies, or the returned token.
const email = "operator@lantern.invalid";
const password = process.env.LANTERN_E2E_OPERATOR_PASSWORD;
if (!password || password.length < 32) throw new Error("Missing test password");

const base = new URL(
  "/payload-api/users",
  process.env.PAYLOAD_SERVER_URL ?? "http://127.0.0.1:3211",
).toString();
async function post(path) {
  const response = await fetch(`${base}/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok)
    throw new Error(`${path} failed with HTTP ${response.status}`);
  return response.json();
}

const registered = await post("first-register");
if (registered.user?.email !== email)
  throw new Error("First-user identity mismatch");
const loggedIn = await post("login");
if (loggedIn.user?.email !== email || !loggedIn.token) {
  throw new Error("Login identity mismatch");
}
const meResponse = await fetch(`${base}/me`, {
  headers: { Authorization: `JWT ${loggedIn.token}` },
});
if (!meResponse.ok || (await meResponse.json()).user?.email !== email) {
  throw new Error("Authenticated operator lookup failed");
}
console.log(
  "Payload first-user registration, login, and authenticated lookup passed.",
);
