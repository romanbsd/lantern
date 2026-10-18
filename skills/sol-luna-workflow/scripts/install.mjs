import { cpSync, existsSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Deliberately additive: never replace a user's existing skill or configuration.
const source = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
if (args.length > 1 || (args[0] && !isAbsolute(args[0]))) {
  process.stderr.write("Usage: node install.mjs [absolute-skills-directory]\n");
  process.exit(1);
}
const skills = resolve(
  args[0] ??
    join(process.env.CODEX_HOME ?? join(homedir(), ".codex"), "skills"),
);
const destination = join(skills, "sol-luna-workflow");
if (existsSync(destination)) {
  process.stderr.write("skill_destination_exists: inspect before replacing\n");
  process.exit(1);
}
mkdirSync(dirname(destination), { recursive: true });
if (realpathSync(skills).startsWith(`${realpathSync(source)}/`)) {
  process.stderr.write("skill_destination_inside_source\n");
  process.exit(1);
}
cpSync(source, destination, {
  recursive: true,
  force: false,
  errorOnExist: true,
});
process.stdout.write(`${destination}\n`);
