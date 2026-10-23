#!/usr/bin/env node
import { constants as fsConstants } from "node:fs";
import { lstat, open, unlink } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import path from "node:path";

const execFileAsync = promisify(execFile);
const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const services = [
  "gateway",
  "server",
  "worker",
  "cms",
  "runwisp",
  "lantern-db",
  "payload-db",
];
const states = new Set([
  "created",
  "dead",
  "exited",
  "paused",
  "removing",
  "restarting",
  "running",
]);
const healthStates = new Set(["healthy", "none", "starting", "unhealthy"]);
const projectPattern = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const containerIdPattern = /^[a-f0-9]{12,64}$/;
const imageIdPattern = /^sha256:[a-f0-9]{64}$/;
const maxOutput = 64 * 1024;
const timeoutMs = 4000;

const reasonCodes = new Set([
  "SOURCE_REVISION_UNAVAILABLE",
  "SOURCE_REVISION_INVALID",
  "DOCKER_LIST_FAILED",
  "DOCKER_LIST_TIMEOUT",
  "DOCKER_INSPECT_FAILED",
  "DOCKER_INSPECT_TIMEOUT",
  "DOCKER_OUTPUT_LIMIT",
  "SERVICE_LIST_INVALID",
  "SERVICE_MAPPING_INVALID",
  "SERVICE_DUPLICATE",
  "SERVICE_MISSING",
  "INSPECT_INVALID",
  "SERVICE_NOT_RUNNING",
  "SERVICE_UNHEALTHY",
  "SERVICE_HEALTH_UNAVAILABLE",
]);

function commandFailure(error, phase) {
  if (error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
    return "DOCKER_OUTPUT_LIMIT";
  }
  if (
    error?.killed ||
    error?.code === "ETIMEDOUT" ||
    error?.signal === "SIGTERM"
  ) {
    return phase === "git"
      ? "SOURCE_REVISION_UNAVAILABLE"
      : `DOCKER_${phase.toUpperCase()}_TIMEOUT`;
  }
  return phase === "git"
    ? "SOURCE_REVISION_UNAVAILABLE"
    : `DOCKER_${phase.toUpperCase()}_FAILED`;
}

export async function runBounded(file, args, { cwd = repositoryRoot } = {}) {
  return execFileAsync(file, args, {
    cwd,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: maxOutput,
    windowsHide: true,
  });
}

function parseComposeRows(stdout) {
  if (
    typeof stdout !== "string" ||
    Buffer.byteLength(stdout, "utf8") > maxOutput
  ) {
    throw new Error("SERVICE_LIST_INVALID");
  }
  const rows = stdout.split(/\r?\n/).filter((line) => line.length > 0);
  const mapped = new Map();
  for (const row of rows) {
    const fields = row.split("\t");
    if (fields.length !== 4) throw new Error("SERVICE_LIST_INVALID");
    const [id, service, state, health] = fields;
    if (!containerIdPattern.test(id) || !services.includes(service)) {
      throw new Error("SERVICE_MAPPING_INVALID");
    }
    if (!states.has(state) || !healthStates.has(health)) {
      throw new Error("SERVICE_LIST_INVALID");
    }
    if (
      mapped.has(service) ||
      [...mapped.values()].some((entry) => entry.id === id)
    ) {
      throw new Error("SERVICE_DUPLICATE");
    }
    mapped.set(service, { id, state, health });
  }
  return mapped;
}

function parseInspectRows(stdout, containers) {
  if (
    typeof stdout !== "string" ||
    Buffer.byteLength(stdout, "utf8") > maxOutput
  ) {
    throw new Error("INSPECT_INVALID");
  }
  const rows = stdout.split(/\r?\n/).filter((line) => line.length > 0);
  if (rows.length !== containers.length) throw new Error("INSPECT_INVALID");
  const byId = new Map();
  for (const row of rows) {
    const fields = row.split("\t");
    if (fields.length !== 5) throw new Error("INSPECT_INVALID");
    const [id, state, health, restartsText, imageId] = fields;
    if (
      !containerIdPattern.test(id) ||
      !states.has(state) ||
      !healthStates.has(health) ||
      !/^(0|[1-9][0-9]*)$/.test(restartsText) ||
      !Number.isSafeInteger(Number(restartsText)) ||
      !imageIdPattern.test(imageId)
    ) {
      throw new Error("INSPECT_INVALID");
    }
    if (byId.has(id)) throw new Error("INSPECT_INVALID");
    byId.set(id, {
      id,
      state,
      health,
      restartCount: Number(restartsText),
      imageId,
    });
  }
  const resolved = new Map();
  for (const container of containers) {
    const matches = [...byId.values()].filter((entry) =>
      entry.id.startsWith(container.id),
    );
    if (matches.length !== 1) throw new Error("INSPECT_INVALID");
    const match = matches[0];
    if (resolved.has(match.id)) throw new Error("INSPECT_INVALID");
    resolved.set(container.service, match);
  }
  if (resolved.size !== containers.length) throw new Error("INSPECT_INVALID");
  return resolved;
}

function emptyServices() {
  return Object.fromEntries(
    services.map((service) => [
      service,
      {
        state: "missing",
        health: "unknown",
        restartCount: null,
        imageId: null,
      },
    ]),
  );
}

export async function collectSnapshot({
  project,
  config,
  runCommand = runBounded,
}) {
  if (typeof project !== "string" || !projectPattern.test(project)) {
    return { invalid: "PROJECT_INVALID" };
  }
  if (
    typeof config !== "string" ||
    config.length === 0 ||
    config.includes("\0")
  ) {
    return { invalid: "CONFIG_INVALID" };
  }

  const reasons = [];
  let gitHead = null;
  try {
    const result = await runCommand("git", ["rev-parse", "--verify", "HEAD"]);
    const head = result.stdout.trim();
    if (!/^[a-f0-9]{40,64}$/.test(head)) {
      reasons.push("SOURCE_REVISION_INVALID");
    } else {
      gitHead = head;
    }
  } catch (error) {
    reasons.push(commandFailure(error, "git"));
  }

  const composeArgs = [
    "compose",
    "--project-name",
    project,
    "--env-file",
    path.resolve(config),
    "--file",
    path.join(repositoryRoot, "docker-compose.yml"),
    "ps",
    "--format",
    "{{.ID}}\t{{.Service}}\t{{.State}}\t{{if .Health}}{{.Health}}{{else}}none{{end}}",
  ];

  let containers = new Map();
  try {
    const result = await runCommand("docker", composeArgs);
    containers = parseComposeRows(result.stdout);
  } catch (error) {
    reasons.push(
      reasonCodes.has(error?.message)
        ? error.message
        : commandFailure(error, "list"),
    );
  }

  if (containers.size !== services.length) reasons.push("SERVICE_MISSING");
  const serviceResults = emptyServices();
  for (const [service, container] of containers) {
    serviceResults[service] = {
      state: container.state,
      health: container.health === "none" ? "not_configured" : container.health,
      restartCount: null,
      imageId: null,
    };
  }

  const containerList = [...containers].map(([service, container]) => ({
    service,
    id: container.id,
  }));
  if (containerList.length > 0) {
    const inspectFormat =
      "{{.Id}}\t{{.State.Status}}\t{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}\t{{.RestartCount}}\t{{.Image}}";
    try {
      const result = await runCommand("docker", [
        "inspect",
        "--format",
        inspectFormat,
        ...containerList.map((container) => container.id),
      ]);
      const inspected = parseInspectRows(result.stdout, containerList);
      for (const [service, container] of containerList.map((item) => [
        item.service,
        inspected.get(item.service),
      ])) {
        serviceResults[service] = {
          state: container.state,
          health:
            container.health === "none" ? "not_configured" : container.health,
          restartCount: container.restartCount,
          imageId: container.imageId,
        };
      }
    } catch (error) {
      reasons.push(
        reasonCodes.has(error?.message)
          ? error.message
          : commandFailure(error, "inspect"),
      );
    }
  }

  for (const service of services) {
    const snapshot = serviceResults[service];
    if (snapshot.state === "missing") continue;
    if (snapshot.state !== "running") reasons.push("SERVICE_NOT_RUNNING");
    if (snapshot.health === "unhealthy") reasons.push("SERVICE_UNHEALTHY");
    if (snapshot.health !== "healthy" && snapshot.health !== "unhealthy") {
      reasons.push("SERVICE_HEALTH_UNAVAILABLE");
    }
    if (snapshot.imageId === null || snapshot.restartCount === null) {
      if (!reasons.includes("INSPECT_INVALID")) reasons.push("INSPECT_INVALID");
    }
  }

  return {
    invalid: null,
    receipt: {
      schemaVersion: 1,
      kind: "private-pilot-diagnostic-snapshot",
      complete: reasons.length === 0,
      scope: "local_container_metadata_only",
      createdAt: new Date().toISOString(),
      source: { gitHead },
      services: serviceResults,
      reasons: [...new Set(reasons)],
      limitations: [
        "Container metadata does not prove application readiness or provider access.",
        "This snapshot does not authorize provider calls, spend, launch, or publication.",
      ],
    },
  };
}

async function assertPrivateOutputDirectory(outputPath) {
  const directory = path.dirname(path.resolve(outputPath));
  const info = await lstat(directory);
  if (
    info.isSymbolicLink() ||
    !info.isDirectory() ||
    (info.mode & 0o077) !== 0 ||
    (typeof process.getuid === "function" && info.uid !== process.getuid())
  ) {
    throw new Error("OUTPUT_DIRECTORY_UNSAFE");
  }
  return path.join(directory, path.basename(outputPath));
}

async function writePrivateExclusive(outputPath, receipt) {
  const target = await assertPrivateOutputDirectory(outputPath);
  const handle = await open(
    target,
    fsConstants.O_CREAT |
      fsConstants.O_EXCL |
      fsConstants.O_WRONLY |
      (fsConstants.O_NOFOLLOW ?? 0),
    0o600,
  );
  let complete = false;
  try {
    await handle.chmod(0o600);
    await handle.writeFile(`${JSON.stringify(receipt, null, 2)}\n`, "utf8");
    await handle.sync();
    complete = true;
  } finally {
    await handle.close();
    if (!complete) await unlink(target).catch(() => {});
  }
}

function parseArgs(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const option = args[index];
    if (
      !["--project", "--config", "--output"].includes(option) ||
      options[option]
    ) {
      throw new Error("CLI_USAGE");
    }
    const value = args[index + 1];
    if (
      typeof value !== "string" ||
      value.length === 0 ||
      value.startsWith("--")
    ) {
      throw new Error("CLI_USAGE");
    }
    options[option] = value;
    index += 1;
  }
  if (!options["--project"] || !options["--config"] || !options["--output"]) {
    throw new Error("CLI_USAGE");
  }
  return {
    project: options["--project"],
    config: options["--config"],
    output: options["--output"],
  };
}

export async function main(args = process.argv.slice(2), dependencies = {}) {
  let options;
  try {
    options = parseArgs(args);
  } catch {
    process.stderr.write('{"reason":"CLI_USAGE"}\n');
    return 2;
  }
  const collected = await collectSnapshot({
    ...options,
    runCommand: dependencies.runCommand ?? runBounded,
  });
  if (collected.invalid) {
    process.stderr.write(`${JSON.stringify({ reason: collected.invalid })}\n`);
    return 2;
  }
  try {
    await (dependencies.writeReceipt ?? writePrivateExclusive)(
      options.output,
      collected.receipt,
    );
  } catch (error) {
    const reason =
      error?.message === "OUTPUT_DIRECTORY_UNSAFE"
        ? "OUTPUT_DIRECTORY_UNSAFE"
        : "OUTPUT_CREATE_FAILED";
    process.stderr.write(`${JSON.stringify({ reason })}\n`);
    return 2;
  }
  process.stdout.write(
    `${JSON.stringify({ complete: collected.receipt.complete, output: "written" })}\n`,
  );
  return collected.receipt.complete ? 0 : 2;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().then((code) => {
    process.exitCode = code;
  });
}
