import { cpSync, existsSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

// Resolve missing descendants through their existing ancestor, including symlinks.
function canonicalDestination(path) {
  const missing = [];
  let ancestor = path;
  while (!existsSync(ancestor)) {
    missing.unshift(basename(ancestor));
    ancestor = dirname(ancestor);
  }
  return resolve(realpathSync(ancestor), ...missing);
}

function install() {
  const args = process.argv.slice(2);
  if (
    args.length > 1 ||
    (args[0] !== undefined && (!args[0] || !isAbsolute(args[0])))
  )
    throw new Error("invalid_skills_directory");
  const source = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
  const skills = resolve(
    args[0] ??
      join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "skills"),
  );
  const destination = canonicalDestination(join(skills, "sol-luna-workflow"));
  // Check the final destination before creating anything or invoking recursive cp.
  if (destination === source || destination.startsWith(`${source}${sep}`))
    throw new Error("skill_destination_inside_source");
  if (existsSync(destination)) throw new Error("skill_destination_exists");
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(source, destination, {
    recursive: true,
    force: false,
    errorOnExist: true,
  });
  process.stdout.write(`${destination}\n`);
}

try {
  install();
} catch (error) {
  const known = new Set([
    "invalid_skills_directory",
    "skill_destination_inside_source",
    "skill_destination_exists",
  ]);
  process.stderr.write(
    `${known.has(error.message) ? error.message : "skill_install_failed"}\n`,
  );
  process.exitCode = 1;
}
