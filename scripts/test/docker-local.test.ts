import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  chmodSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("Compose local harness", () => {
  it("probes gateway liveness without generating unauthorized staff dashboard requests", () => {
    expect(readFileSync("Dockerfile", "utf8")).toContain(
      '"http://127.0.0.1:8080/healthz"',
    );
    expect(readFileSync("deploy/docker/nginx.conf", "utf8")).toContain(
      "location = /healthz { access_log off; return 204; }",
    );
    expect(readFileSync("deploy/docker/nginx.conf", "utf8")).toContain(
      "location = / {",
    );
  });
  it.each([
    "",
    "build cms",
    "up --no-deps -d --wait --wait-timeout 300 cms",
    "restart gateway",
  ])(
    "refreshes only CMS/gateway and stops at a failed step (%s)",
    (failure) => {
      const root = mkdtempSync(join(tmpdir(), "lantern-cms-patch-"));
      const log = join(root, "calls");
      const docker = join(root, "docker");
      const config = join(root, "pilot.env");
      writeFileSync(config, "LANTERN_HTTP_PORT=8080\n", { mode: 0o600 });
      writeFileSync(
        docker,
        '#!/bin/sh\nprintf "%s\\n" "$*" >> "$LANTERN_TEST_CALLS"\nif [ -n "$LANTERN_TEST_FAIL_MATCH" ]; then case "$*" in *"$LANTERN_TEST_FAIL_MATCH") exit 7;; esac; fi\nexit 0\n',
      );
      chmodSync(docker, 0o700);
      try {
        const result = spawnSync(
          "sh",
          [resolve("scripts/docker-local.sh"), "rebuild-cms"],
          {
            encoding: "utf8",
            env: {
              ...process.env,
              PATH: `${root}:${process.env.PATH ?? ""}`,
              LANTERN_TEST_CALLS: log,
              LANTERN_TEST_FAIL_MATCH: failure,
              LANTERN_COMPOSE_PROJECT: "lantern-private-test",
              LANTERN_COMPOSE_ENV_FILE: config,
            },
          },
        );
        const steps = [
          "config --quiet",
          "build cms",
          "up --no-deps -d --wait --wait-timeout 300 cms",
          "restart gateway",
          "up --no-deps -d --wait --wait-timeout 60 gateway",
        ];
        const expected = failure
          ? steps.slice(0, steps.indexOf(failure) + 1)
          : steps;
        expect(readFileSync(log, "utf8").trim().split("\n")).toEqual([
          "compose version",
          ...expected.map(
            (step) =>
              `compose -p lantern-private-test --env-file ${config} ${step}`,
          ),
        ]);
        expect(result.status).toBe(failure ? 7 : 0);
        expect(result.stdout.includes("CMS/gateway refreshed")).toBe(!failure);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it("preserves the public port and overwrites forwarded host on every CMS route", () => {
    const nginx = readFileSync("deploy/docker/nginx.conf", "utf8");
    const cmsRoutes = nginx
      .split(/location\s/)
      .filter((block) => block.includes("proxy_pass http://cms:3211;"));
    expect(cmsRoutes).toHaveLength(8);
    for (const block of cmsRoutes) {
      expect(block).toContain("proxy_set_header Host $http_host;");
      expect(block).toContain("proxy_set_header X-Forwarded-Host $http_host;");
      expect(block).not.toContain("proxy_set_header Host $host;");
    }
  });

  it("pins published gateway to loopback and routes operations to authenticated CMS", () => {
    expect(readFileSync("docker-compose.yml", "utf8")).toContain(
      '"127.0.0.1:${LANTERN_HTTP_PORT:-8080}:8080"',
    );
    expect(readFileSync("deploy/docker/nginx.conf", "utf8")).toContain(
      "account|approvals|applications|agents|operations",
    );
  });

  it("bounds startup, checks internal health only and never deletes volumes on down", () => {
    const root = mkdtempSync(join(tmpdir(), "lantern-local-harness-"));
    const log = join(root, "calls");
    const envFile = join(root, "pilot.env");
    mkdirSync(join(root, "bin"));
    const docker = join(root, "bin", "docker");
    writeFileSync(
      docker,
      '#!/bin/sh\nprintf "%s\\n" "$*" >> "$LANTERN_TEST_CALLS"\nexit 0\n',
    );
    chmodSync(docker, 0o700);
    writeFileSync(envFile, "LANTERN_HTTP_PORT=18080\n", { mode: 0o600 });
    const invoke = (command: string) =>
      spawnSync("sh", [resolve("scripts/docker-local.sh"), command], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
          LANTERN_TEST_CALLS: log,
          LANTERN_COMPOSE_ENV_FILE: envFile,
          LANTERN_COMPOSE_PROJECT: "lantern-private-test",
        },
      });
    try {
      expect(invoke("up").status).toBe(0);
      expect(invoke("restart").status).toBe(0);
      expect(invoke("check").status).toBe(0);
      expect(invoke("down").status).toBe(0);
      const calls = readFileSync(log, "utf8");
      const stop = calls.indexOf("stop gateway server worker cms");
      const restart = calls.indexOf("restart runwisp");
      const ready = calls.indexOf("up -d --wait --wait-timeout 300");
      expect(stop).toBeGreaterThanOrEqual(0);
      expect(restart).toBeGreaterThan(stop);
      expect(ready).toBeGreaterThan(restart);
      expect(calls).toContain("up --build -d --wait --wait-timeout 300");
      expect(calls).toContain(
        `-p lantern-private-test --env-file ${envFile} config --quiet`,
      );
      expect(calls).toContain("exec -T cms node -e");
      expect(calls).toContain("exec -T worker node -e");
      expect(calls).toContain("/eve/v1/health");
      expect(calls).toContain(" down");
      expect(calls).not.toContain("--volumes");
      expect(calls).not.toContain("down -v");
      expect(calls).not.toContain("https://");
      writeFileSync(log, "");
      writeFileSync(
        docker,
        '#!/bin/sh\nprintf "%s\\n" "$*" >> "$LANTERN_TEST_CALLS"\ncase "$*" in *"stop gateway server worker cms") exit 7;; esac\nexit 0\n',
      );
      expect(invoke("restart").status).toBe(7);
      const failedRestart = readFileSync(log, "utf8");
      expect(failedRestart).toContain("stop gateway server worker cms");
      expect(failedRestart).not.toContain("restart runwisp");
      expect(failedRestart).not.toContain("up -d");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("stops on a failed health check rather than announcing readiness", () => {
    const root = mkdtempSync(join(tmpdir(), "lantern-local-refusal-"));
    const docker = join(root, "docker");
    writeFileSync(
      docker,
      '#!/bin/sh\ncase "$*" in *"exec -T worker"*) exit 1;; esac\nexit 0\n',
    );
    chmodSync(docker, 0o700);
    try {
      const result = spawnSync(
        "sh",
        [resolve("scripts/docker-local.sh"), "check"],
        {
          encoding: "utf8",
          env: { ...process.env, PATH: `${root}:${process.env.PATH ?? ""}` },
        },
      );
      expect(result.status).toBe(1);
      expect(result.stdout).not.toContain("passed");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("targeted code-only Compose rebuild", () => {
  it.each([
    { services: ["worker"], gateway: false },
    { services: ["server", "cms"], gateway: true },
  ])(
    "rebuilds $services without touching dependencies",
    ({ services, gateway }) => {
      const root = mkdtempSync(join(tmpdir(), "lantern-code-patch-"));
      const log = join(root, "calls");
      const docker = join(root, "docker");
      const config = join(root, "pilot.env");
      writeFileSync(config, "LANTERN_HTTP_PORT=8080\n", { mode: 0o600 });
      writeFileSync(
        docker,
        '#!/bin/sh\nprintf "%s\\n" "$*" >> "$LANTERN_TEST_CALLS"\n',
      );
      chmodSync(docker, 0o700);
      try {
        const result = spawnSync(
          "sh",
          [resolve("scripts/docker-local.sh"), "rebuild-code", ...services],
          {
            encoding: "utf8",
            env: {
              ...process.env,
              PATH: `${root}:${process.env.PATH ?? ""}`,
              LANTERN_TEST_CALLS: log,
              LANTERN_COMPOSE_ENV_FILE: config,
              LANTERN_COMPOSE_PROJECT: "lantern-private-test",
            },
          },
        );
        expect(result.status).toBe(0);
        const calls = readFileSync(log, "utf8");
        expect(calls).toContain(`build ${services.join(" ")}`);
        expect(calls).toContain(
          `up --no-deps -d --wait --wait-timeout 300 ${services.join(" ")}`,
        );
        expect(calls.includes("restart gateway")).toBe(gateway);
        expect(calls).toContain("exec -T worker node -e");
        expect(calls).not.toContain(" down");
        expect(calls).not.toContain("migrate");
        expect(calls).not.toContain("provision");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it("rejects unknown targets and stops before recreation on build failure", () => {
    const root = mkdtempSync(join(tmpdir(), "lantern-code-refusal-"));
    const log = join(root, "calls");
    const docker = join(root, "docker");
    const config = join(root, "pilot.env");
    writeFileSync(config, "LANTERN_HTTP_PORT=8080\n", { mode: 0o600 });
    writeFileSync(
      docker,
      '#!/bin/sh\nprintf "%s\\n" "$*" >> "$LANTERN_TEST_CALLS"\ncase "$*" in *"build worker"*) exit 7;; esac\n',
    );
    chmodSync(docker, 0o700);
    try {
      const invoke = (...services: string[]) =>
        spawnSync(
          "sh",
          [resolve("scripts/docker-local.sh"), "rebuild-code", ...services],
          {
            encoding: "utf8",
            env: {
              ...process.env,
              PATH: `${root}:${process.env.PATH ?? ""}`,
              LANTERN_TEST_CALLS: log,
              LANTERN_COMPOSE_ENV_FILE: config,
            },
          },
        );
      expect(invoke("runwisp").status).toBe(2);
      expect(invoke().status).toBe(2);
      expect(readFileSync(log, "utf8")).not.toContain("config --quiet");
      expect(invoke("worker").status).toBe(7);
      expect(readFileSync(log, "utf8")).not.toContain(" up ");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
