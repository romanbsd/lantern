// Disposable fixture lifecycle, never a production fleet control plane.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { writeFile, mkdir, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  RunWispUnixClient,
  RunWispClientError,
  renderEveFleetConfig,
} from "../packages/runwisp/dist/index.js";
import { PostgresEveFleetStore } from "../packages/db/dist/index.js";
import { eveFleetServiceName } from "../packages/contracts/dist/index.js";
import { createLogger } from "../packages/observability/dist/index.js";
import { boundedWait, stopFixtureHost } from "./eve-restart-drill.mjs";

const require = createRequire(
  new URL("../packages/runwisp/package.json", import.meta.url),
);
const { Agent } = require("undici");
const repository = fileURLToPath(new URL("../", import.meta.url));

export function splitFixtureEnvironment(env) {
  const plain = [],
    secrets = [];
  for (const [key, value] of Object.entries(env)) {
    if (
      !/^[A-Z][A-Z0-9_]*$/.test(key) ||
      typeof value !== "string" ||
      /[\u0000-\u001f\u007f]/.test(value)
    )
      throw new Error("Invalid fixture environment");
    (/PASS|TOKEN|SECRET|KEY|CREDENTIAL|DATABASE_URL|POSTGRES_URL/.test(key)
      ? secrets
      : plain
    ).push(`${key}=${JSON.stringify(value)}`);
  }
  return { plain: `${plain.join("\n")}\n`, secrets: `${secrets.join("\n")}\n` };
}

export function assertSupervisorReplacement(first, replacement, stopped) {
  if (
    !first?.id ||
    !replacement?.id ||
    first.id === replacement.id ||
    first.status !== "running" ||
    replacement.status !== "running" ||
    stopped?.id !== first.id ||
    stopped.endReason !== "stopped" ||
    stopped.exitCode !== 143
  )
    throw new Error("RunWisp replacement evidence incomplete");
}

export function runWispController(sql) {
  return async ({ directory, env, port, roleKey, log }) => {
    if (roleKey !== "director" || !directory.startsWith("/"))
      throw new Error("Explicit fixture role/path required");
    const socketPath = join(directory, "wisp.sock");
    if (Buffer.byteLength(socketPath) >= 104)
      throw new Error("Fixture control socket path too long");
    const script = resolve(repository, "scripts/start-eve-worker");
    const hostRoot = join(directory, "host-root");
    const roles = join(hostRoot, "apps/eve-marketing-team/agents");
    await mkdir(roles, { recursive: true });
    await symlink(directory, join(roles, roleKey), "dir");
    // This database is disposable and owned by the drill. No production fleet mutations.
    await sql`UPDATE eve_fleet_agents SET enabled = false WHERE key <> 'director'`;
    await sql`UPDATE eve_fleet_agents SET enabled = true, worker_path = ${directory}, port = ${port} WHERE key = 'director'`;
    const agents = await new PostgresEveFleetStore(sql).list();
    const envFile = join(directory, "fleet.env"),
      secretDir = directory;
    const values = splitFixtureEnvironment({ ...env, LANTERN_ROOT: hostRoot });
    await writeFile(envFile, values.plain, { mode: 0o600 });
    await writeFile(join(secretDir, "director.env"), values.secrets, {
      mode: 0o600,
    });
    const rendered = renderEveFleetConfig(agents, {
      startWorkerScript: script,
      fleetEnvFile: envFile,
      workerSecretsDir: secretDir,
    });
    const config = join(directory, "runwisp.toml");
    await writeFile(
      config,
      `[daemon]\ncheck_updates = false\nshutdown_timeout = "40s"\n${rendered.workersToml}`,
      { mode: 0o600 },
    );
    const dispatcher = new Agent({ connect: { socketPath } });
    const client = new RunWispUnixClient({ socketPath, dispatcher });
    const logger = createLogger({ service: "eve-native-supervisor" });
    const binary = resolve(
      repository,
      "packages/runwisp/node_modules/.bin/runwisp",
    );
    let daemon,
      starts = 0;
    const evidence = {
      serviceName: eveFleetServiceName(roleKey),
      controlTransport: "same-uid-unix-socket",
      first: null,
      replacement: null,
      stopped: null,
    };
    const task = evidence.serviceName;
    return {
      evidence,
      async start() {
        if (!daemon) {
          daemon = spawn(
            binary,
            [
              "daemon",
              "--config",
              config,
              "--data",
              join(directory, "runwisp-data"),
              "--socket",
              socketPath,
              "--host",
              "127.0.0.1",
              "--port",
              "0",
            ],
            {
              cwd: directory,
              env: { PATH: env.PATH },
              detached: true,
              stdio: ["ignore", "pipe", "pipe"],
            },
          );
          daemon.stdout.pipe(log, { end: false });
          daemon.stderr.pipe(log, { end: false });
          let spawnError;
          let waitingLogged = false;
          daemon.once("error", (error) => {
            spawnError = error;
          });
          await boundedWait(async () => {
            if (spawnError) throw spawnError;
            if (daemon.exitCode !== null)
              throw new Error("Fixture RunWisp exited");
            try {
              return (await client.getTask(task)) !== null;
            } catch (error) {
              if (
                !(error instanceof RunWispClientError) ||
                error.status !== undefined
              )
                throw error;
              if (!waitingLogged) {
                logger.warn(
                  {
                    eventType: "eve.native_supervisor.socket_pending",
                    actor: "fixture",
                    roleKey,
                    errorCode: error.name,
                  },
                  "Waiting for fixture supervisor socket",
                );
                waitingLogged = true;
              }
              return false;
            }
          }, "RunWisp fixture socket");
        } else await client.startTask(task);
        await boundedWait(async () => {
          const latest = await client.latestRun(task);
          if (latest?.status !== "running") return false;
          evidence[starts === 0 ? "first" : "replacement"] = latest;
          return true;
        }, "RunWisp running fixture");
        starts++;
        if (starts === 2)
          assertSupervisorReplacement(
            evidence.first,
            evidence.replacement,
            evidence.stopped,
          );
      },
      async stop() {
        await client.stopTask(task);
        await boundedWait(async () => {
          const latest = await client.latestRun(task);
          if (latest?.endReason !== "stopped") return false;
          if (starts === 1) evidence.stopped = latest;
          return true;
        }, "RunWisp graceful fixture stop");
        const stopped = await client.latestRun(task);
        if (!stopped?.id) throw new Error("Stopped supervisor run missing");
        // Worker output is retained by RunWisp, not forwarded by its daemon.
        // Copy the completed stream into the drill log so cleanup assertions
        // inspect the real Eve world shutdown too, not just daemon stdout.
        for await (const line of client.streamRunLog(
          stopped.id,
          AbortSignal.timeout(5000),
        )) {
          log.write(`${line}\n`);
        }
        return "terminated";
      },
      async close() {
        try {
          if (
            daemon &&
            daemon.exitCode === null &&
            daemon.signalCode === null &&
            (await client.latestRun(task))?.status === "running"
          )
            await this.stop();
        } finally {
          try {
            if (daemon) await stopFixtureHost(daemon, 45000);
          } finally {
            await dispatcher.close();
          }
        }
      },
    };
  };
}
