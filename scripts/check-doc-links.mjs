import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path/posix";

// Check the public tree, even when a maintainer has extra private files locally.
const files = new Set(
  execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
    .split("\0")
    .filter(Boolean),
);
const targets = new Set(files);
for (const file of files) {
  for (let dir = dirname(file); dir !== "."; dir = dirname(dir)) {
    targets.add(dir);
  }
}

let checked = 0;
for (const file of files) {
  if (!file.endsWith(".md") || file.startsWith("vendor/")) continue;
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  let inFence = false;
  for (const [index, line] of lines.entries()) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    if (inFence) continue;
    for (const [, url] of line.matchAll(/\]\(([^\s)]+)\)/g)) {
      if (/^(?:[a-z]+:|#|\/\/)/i.test(url)) continue;
      const [path] = url.split(/[?#]/);
      const target = normalize(join(dirname(file), decodeURIComponent(path)));
      checked++;
      if (!targets.has(target.replace(/\/$/, ""))) {
        process.stderr.write(`${file}:${index + 1}: missing ${url}\n`);
        process.exitCode = 1;
      }
    }
  }
}
process.stdout.write(`Checked ${checked} local Markdown links.\n`);
