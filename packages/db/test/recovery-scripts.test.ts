import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const repositoryRoot = resolve(import.meta.dirname, "../../..");

describe("recovery scripts", () => {
  it("creates only a validated encrypted bundle and uploads its completion marker last", () => {
    const fixture = recoveryFixture();
    const result = run("scripts/backup.sh", [], fixture.env);

    expect(result.status).toBe(0);
    const artifact = result.stdout.trim();
    expect(artifact).toMatch(/lantern-backup-\d{8}T\d{6}Z\.tar\.age$/);
    const artifactName = artifact.split("/").at(-1);
    if (!artifactName)
      throw new Error("Backup did not return an artifact name");
    expect(readdirSync(fixture.backupDir).sort()).toEqual([
      artifactName,
      `${artifactName}.sha256`,
    ]);
    const manifest = JSON.parse(
      execFileSync("tar", ["-xOf", artifact, "manifest.json"], {
        encoding: "utf8",
      }),
    );
    expect(manifest).toMatchObject({
      formatVersion: 1,
      recoveryOrder: ["lantern-control", "payload", "mnemon-rebuild"],
    });
    const log = readFileSync(fixture.log, "utf8").trim().split("\n");
    expect(
      log.find((line) => line.startsWith("pg_dump control")),
    ).not.toContain("--exclude-schema");
    expect(log.slice(-2).map((line) => line.split(" ").at(-1))).toEqual([
      expect.stringMatching(/\.tar\.age$/),
      expect.stringMatching(/\.tar\.age\.sha256$/),
    ]);
  }, 15_000);

  it("restores only isolated targets in control, Payload, reconcile, rebuild order", () => {
    const fixture = recoveryFixture();
    const backup = run("scripts/backup.sh", [], fixture.env);
    expect(backup.status).toBe(0);
    const artifact = backup.stdout.trim();
    writeFileSync(fixture.log, "");

    const restored = run(
      "scripts/restore.sh",
      [
        "--yes",
        "--isolated",
        "postgresql://test/control_restore",
        "postgresql://test/payload_drill",
        artifact,
      ],
      fixture.env,
    );

    expect(restored.status).toBe(0);
    const operations = readFileSync(fixture.log, "utf8").trim().split("\n");
    expect(operations).toEqual([
      expect.stringContaining("pg_restore --list"),
      expect.stringContaining("pg_restore --list"),
      expect.stringContaining("pg_restore --exit-on-error"),
      expect.stringContaining("pg_restore --exit-on-error"),
      "reconcile-recovery",
      "rebuild-memory",
    ]);

    const refused = run(
      "scripts/restore.sh",
      [
        "--yes",
        "--isolated",
        "postgresql://test/lantern",
        "postgresql://test/payload_drill",
        artifact,
      ],
      fixture.env,
    );
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain("refusing non-isolated target database");
  }, 15_000);
});

function run(script: string, args: string[], env: NodeJS.ProcessEnv) {
  return spawnSync("bash", [resolve(repositoryRoot, script), ...args], {
    cwd: repositoryRoot,
    env,
    encoding: "utf8",
  });
}

function recoveryFixture() {
  const root = mkdtempSync(join(tmpdir(), "lantern-recovery-test-"));
  const bin = join(root, "bin");
  const backupDir = join(root, "backups");
  const log = join(root, "operations.log");
  execFileSync("mkdir", ["-p", bin, backupDir]);
  executable(
    join(bin, "pg_dump"),
    `#!/bin/sh
out=
for arg in "$@"; do case "$arg" in --file=*) out=\${arg#--file=};; esac; done
case "$*" in *control*) kind=control;; *) kind=payload;; esac
printf '%s-dump' "$kind" > "$out"
printf 'pg_dump %s %s\n' "$kind" "$*" >> "$LANTERN_TEST_LOG"
`,
  );
  executable(
    join(bin, "pg_restore"),
    `#!/bin/sh
printf 'pg_restore %s\n' "$*" >> "$LANTERN_TEST_LOG"
exit 0
`,
  );
  executable(
    join(bin, "age"),
    `#!/bin/sh
out=
input=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --output) out=$2; shift 2;;
    --recipient|--identity) shift 2;;
    --encrypt|--decrypt) shift;;
    *) input=$1; shift;;
  esac
done
cp "$input" "$out"
`,
  );
  executable(
    join(bin, "aws"),
    `#!/bin/sh
printf 'aws %s\n' "$*" >> "$LANTERN_TEST_LOG"
`,
  );
  executable(
    join(bin, "node"),
    `#!/bin/sh
case "$*" in
  *reconcile-recovery.mjs*) printf 'reconcile-recovery\n' >> "$LANTERN_TEST_LOG";;
  *rebuild-memory.mjs*) printf 'rebuild-memory\n' >> "$LANTERN_TEST_LOG";;
  *) exec "$LANTERN_REAL_NODE" "$@";;
esac
`,
  );
  const identity = join(root, "age-identity.txt");
  writeFileSync(identity, "AGE-SECRET-KEY-TEST\n", { mode: 0o600 });
  return {
    backupDir,
    log,
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      DATABASE_URL: "postgresql://test/control",
      PAYLOAD_DATABASE_URL: "postgresql://test/payload",
      LANTERN_BACKUP_DIR: backupDir,
      LANTERN_BACKUP_AGE_RECIPIENT: "age1test",
      LANTERN_BACKUP_AGE_IDENTITY: identity,
      LANTERN_BACKUP_S3_URI: "s3://fixture/backups",
      LANTERN_MNEMON_SCHEMA: "mnemon_test",
      LANTERN_TEST_LOG: log,
      LANTERN_REAL_NODE: process.execPath,
    },
  };
}

function executable(path: string, source: string) {
  writeFileSync(path, source, { mode: 0o755 });
}
