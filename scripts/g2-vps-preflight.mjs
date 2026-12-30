#!/usr/bin/env node

import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const units = [
  "lantern-server.service",
  "lantern-worker.service",
  "lantern-cms.service",
  "lantern-runwisp.service",
];
const privateHealth = [
  {
    key: "server",
    port: 3210,
    url: "http://127.0.0.1:3210/healthz",
    status: "ok",
  },
  {
    key: "worker",
    port: 3212,
    url: "http://127.0.0.1:3212/healthz",
    status: "ok",
  },
  {
    key: "cms",
    port: 3211,
    url: "http://127.0.0.1:3211/internal/readyz",
    status: "ready",
  },
];
/** @returns {Promise<readonly string[]>} */
async function defaultRequiredRoles() {
  const { MARKETING_EVE_FLEET_ROLES } =
    await import("../packages/contracts/dist/index.js");
  return MARKETING_EVE_FLEET_ROLES;
}

async function defaultReadEndpoints() {
  const { DEFAULT_EVE_FLEET_RECONCILE_PATHS } =
    await import("../packages/runwisp/dist/paths.js");
  return readFile(
    process.env.LANTERN_EVE_ENDPOINTS_JSON ||
      DEFAULT_EVE_FLEET_RECONCILE_PATHS.endpointsJsonPath,
    "utf8",
  );
}

async function defaultCommand(command, args) {
  try {
    const { stdout } = await execFileAsync(command, args, {
      timeout: 5_000,
      maxBuffer: 256 * 1024,
    });
    return { ok: true, stdout };
  } catch {
    // An unavailable command or failed probe is an explicit failed check.
    // Never copy subprocess stderr into a report that may be shared.
    return { ok: false, stdout: "" };
  }
}

export async function defaultHealth(url, expectedStatus) {
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(3_000),
      redirect: "error",
    });
    if (!response.ok) return false;
    if (!expectedStatus) return true;
    const body = await response.json();
    return body?.status === expectedStatus;
  } catch {
    return false;
  }
}

function check(key, passed, summary) {
  return { key, passed, summary };
}

function parseEndpoints(raw, requiredRoles) {
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("Invalid endpoints map");
  const entries = Object.entries(parsed);
  if (
    requiredRoles.length === 0 ||
    requiredRoles.some((role) => !Object.hasOwn(parsed, role))
  )
    throw new Error("First marketing fleet is incomplete");
  return entries.map(([key, value]) => {
    if (
      !/^[a-z][a-z0-9-]*$/.test(key) ||
      !value ||
      typeof value.url !== "string" ||
      typeof value.health !== "string"
    )
      throw new Error("Invalid fleet endpoint");
    const base = new URL(value.url);
    const url = new URL(value.health);
    if (
      url.protocol !== "http:" ||
      url.hostname !== "127.0.0.1" ||
      !url.port ||
      url.pathname !== "/eve/v1/health" ||
      base.origin !== url.origin ||
      base.pathname !== "/" ||
      base.search ||
      base.hash ||
      base.username ||
      base.password ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error(
        "Fleet health endpoint must be a credential-free loopback URL",
      );
    return { key, health: url.href, port: Number(url.port) };
  });
}

function checkListeners(stdout, ports) {
  const addresses = new Map();
  for (const line of stdout.split("\n")) {
    const local = line.trim().split(/\s+/)[3];
    const address = /^(.*):(\d+)$/.exec(local ?? "");
    if (!address) continue;
    const port = Number(address[2]);
    if (!ports.includes(port)) continue;
    const current = addresses.get(port) ?? [];
    current.push(
      ["127.0.0.1", "[::1]", "[::ffff:127.0.0.1]"].includes(address[1]),
    );
    addresses.set(port, current);
  }
  return ports.every((port) => {
    const bindings = addresses.get(port);
    return bindings?.length > 0 && bindings.every(Boolean);
  });
}

/** Read-only host readiness checks. This is a preflight, not G2 live proof. */
export async function runG2VpsPreflight({
  platform = process.platform,
  command = defaultCommand,
  health = defaultHealth,
  readEndpoints = defaultReadEndpoints,
  requiredRoles = defaultRequiredRoles,
  now = () => new Date(),
} = {}) {
  if (platform !== "linux") {
    return {
      gate: "G2-S00",
      kind: "native_vps_preflight",
      checkedAt: now().toISOString(),
      passed: false,
      checks: [
        check(
          "linux_host",
          false,
          "Run this preflight on the native Linux host.",
        ),
      ],
      limitation:
        "Host readiness does not prove a live G2 drill or public reachability.",
    };
  }

  const checks = [check("linux_host", true, "Running on Linux.")];
  checks.push(
    ...(await Promise.all(
      units.map(async (unit) => {
        const [active, enabled] = await Promise.all([
          command("systemctl", ["is-active", "--quiet", unit]),
          command("systemctl", ["is-enabled", "--quiet", unit]),
        ]);
        return check(
          `systemd:${unit}`,
          active.ok && enabled.ok,
          active.ok && enabled.ok
            ? "Active and enabled."
            : "Unit must be active and enabled.",
        );
      }),
    )),
  );

  checks.push(
    ...(await Promise.all(
      privateHealth.map(async (endpoint) => {
        const passed = await health(endpoint.url, endpoint.status);
        return check(
          `health:${endpoint.key}`,
          passed,
          passed
            ? "Private readiness endpoint is healthy."
            : "Private readiness endpoint failed.",
        );
      }),
    )),
  );

  let fleet = [];
  try {
    fleet = parseEndpoints(await readEndpoints(), await requiredRoles());
    checks.push(
      check(
        "eve_endpoints",
        true,
        "Generated first-fleet endpoint map is valid and loopback-only.",
      ),
    );
  } catch {
    checks.push(
      check(
        "eve_endpoints",
        false,
        "Generated first-fleet endpoint map is missing or invalid.",
      ),
    );
  }
  checks.push(
    ...(await Promise.all(
      fleet.map(async (endpoint) => {
        const passed = await health(endpoint.health);
        return check(
          `eve:${endpoint.key}`,
          passed,
          passed
            ? "Eve health endpoint responded."
            : "Eve health endpoint failed.",
        );
      }),
    )),
  );

  const listenerPorts = [
    ...privateHealth.map((item) => item.port),
    ...fleet.map((item) => item.port),
  ];
  const listeners = await command("ss", ["-ltnH"]);
  const privateListeners =
    listeners.ok && checkListeners(listeners.stdout, listenerPorts);
  checks.push(
    check(
      "private_listeners",
      privateListeners,
      privateListeners
        ? "Required listeners are bound only to loopback."
        : "A required listener is absent or exposed beyond loopback.",
    ),
  );

  return {
    gate: "G2-S00",
    kind: "native_vps_preflight",
    checkedAt: now().toISOString(),
    passed: checks.every((item) => item.passed),
    checks,
    limitation:
      "Host readiness does not prove a credentialed turn, mid-turn recovery, public publication/compensation, provider collection, or VPS provenance. Complete the G2 drill separately.",
  };
}

if (
  process.argv[1] &&
  realpathSync(fileURLToPath(import.meta.url)) ===
    realpathSync(resolve(process.argv[1]))
) {
  const report = await runG2VpsPreflight();
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.passed) process.exitCode = 2;
}
