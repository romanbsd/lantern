import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { prepareDelegateReview } from "../skills/opencodereview/scripts/delegate-review.mjs";
import { useArtifactDirectory } from "../skills/opencodereview/scripts/review-lib.mjs";

function parse(args) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (
      ![
        "--from",
        "--to",
        "--authorization",
        "--background-file",
        "--ocr-bin",
      ].includes(key)
    )
      throw new Error(`Unsupported preparation option: ${key}`);
    const value = args[++i];
    if (!value || value.startsWith("--"))
      throw new Error(`Missing value for ${key}`);
    const name = key.slice(2).replaceAll("-", "");
    if (options[name] !== undefined)
      throw new Error(`Duplicate option: ${key}`);
    options[name] = value;
  }
  if (!options.from || !options.authorization)
    throw new Error(
      "Use --from BASE --authorization AUTHORIZATION --background-file FILE [--to HEAD] [--ocr-bin /absolute/ocr]",
    );
  if (!options.backgroundfile)
    throw new Error("A separate --background-file is required");
  return options;
}

if (process.argv.includes("--help")) {
  process.stdout.write(
    "node scripts/development-delegate-review.mjs prepare --from BASE --authorization AUTHORIZATION --background-file FILE [--to HEAD] [--ocr-bin /absolute/ocr]\nCreates private provider-free preview, rules, context and source-hash evidence. Set authorization.reviewMode to primary to authorize Luna as the primary reviewer; omit it for legacy recovery mode, which requires native wrapper and raw OCR evidence. Optional authorization.reviewLimits accepts maxMinutes (1-20), maxRequests (1-50), and maxContextChars (1-200000). The separate authorization binds authority/scope; the background file is the review brief. Supply the returned copied authorization path separately to development-validation.mjs.\n",
  );
} else {
  try {
    const [command, ...args] = process.argv.slice(2);
    if (command !== "prepare") throw new Error("Use the prepare command");
    const options = parse(args);
    const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: process.cwd(),
      encoding: "utf8",
    }).trim();
    useArtifactDirectory(root, ".lantern-dev");
    const result = prepareDelegateReview({
      root,
      from: options.from,
      to: options.to ?? "HEAD",
      authorizationPath: resolve(options.authorization),
      contextPath: resolve(options.backgroundfile),
      ocrBinary: options.ocrbin ? resolve(options.ocrbin) : undefined,
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : "Unknown failure"}\n`,
    );
    process.exitCode = 1;
  }
}
