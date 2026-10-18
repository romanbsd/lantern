import { cpSync, existsSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const refusalCodes = Object.freeze({
  invalidSkillsDirectory: "invalid_skills_directory",
  destinationInsideSource: "skill_destination_inside_source",
  destinationExists: "skill_destination_exists",
  destinationUnresolvable: "skill_destination_unresolvable",
});
const knownRefusalCodes = new Set(Object.values(refusalCodes));

// Resolve missing descendants through their existing ancestor, including symlinks.
function canonicalDestination(path) {
  const missing = [];
  let ancestor = resolve(path);
  while (!existsSync(ancestor)) {
    const parent = dirname(ancestor);
    if (parent === ancestor)
      throw new Error(refusalCodes.destinationUnresolvable);
    missing.unshift(basename(ancestor));
    ancestor = parent;
  }
  return resolve(realpathSync(ancestor), ...missing);
}

function install() {
  const args = process.argv.slice(2);
  if (
    args.length > 1 ||
    (args[0] !== undefined && (!args[0] || !isAbsolute(args[0])))
  )
    throw new Error(refusalCodes.invalidSkillsDirectory);
  const source = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
  const skills = resolve(
    args[0] ??
      join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "skills"),
  );
  const destination = canonicalDestination(join(skills, "sol-luna-workflow"));
  // Check the final destination before creating anything or invoking recursive cp.
  if (destination === source || destination.startsWith(`${source}${sep}`))
    throw new Error(refusalCodes.destinationInsideSource);
  if (existsSync(destination)) throw new Error(refusalCodes.destinationExists);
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
  const code =
    typeof error?.code === "string" && /^[A-Z][A-Z0-9_]*$/.test(error.code)
      ? error.code
      : undefined;
  let message;
  if (knownRefusalCodes.has(error?.message)) {
    message = error.message;
  } else if (code) {
    message = `filesystem_error:${code}`;
  } else {
    message = "skill_install_failed";
  }
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}
