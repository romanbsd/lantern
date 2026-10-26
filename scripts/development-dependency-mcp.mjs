import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  realpathSync,
} from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { isMain, repositoryRoot } from "./development-lib.mjs";

const versions = Object.freeze({
  "@workflow/world": "5.0.5",
  "@workflow/world-postgres": "5.0.5",
});
const packageNames = Object.keys(versions);
export const dependencyToolName = "lantern_read_dependency_source";
const argumentsSchema = z
  .object({
    packageName: z.enum(packageNames),
    path: z.string().min(1).max(240),
    startLine: z.number().int().min(1).optional(),
    endLine: z.number().int().min(1).optional(),
  })
  .strict();

function refusal(code, message) {
  return Object.assign(new Error(message), { code });
}
function inside(root, path) {
  const value = relative(root, path);
  if (isAbsolute(value) || value === ".." || value.startsWith(`..${sep}`))
    throw refusal("PATH_ESCAPE", "Dependency path escapes its allowed root");
}
function boundedFile(path) {
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 1_048_576)
      throw refusal(
        "INVALID_FILE",
        "Only regular dependency files up to 1 MiB are available",
      );
    const buffer = Buffer.alloc(1_048_577);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null);
      if (!count) break;
      length += count;
    }
    const after = fstatSync(fd);
    if (
      length > 1_048_576 ||
      length !== stat.size ||
      after.size !== stat.size ||
      after.mtimeMs !== stat.mtimeMs
    )
      throw refusal(
        "SOURCE_CHANGED",
        "Dependency source changed or exceeded its read bound",
      );
    return buffer.subarray(0, length);
  } finally {
    closeSync(fd);
  }
}

export function readDependencySource(input, root = repositoryRoot) {
  const args = argumentsSchema.parse(input);
  const segments = args.path.split("/");
  if (
    args.path.includes("\\") ||
    segments.some(
      (part) => !part || part.startsWith(".") || part === "node_modules",
    ) ||
    !(
      args.path === "package.json" ||
      (segments[0] === "dist" && /\.(js|d\.ts)$/.test(args.path))
    )
  )
    throw refusal(
      "FORBIDDEN_PATH",
      "Only package.json and public dist JavaScript/declarations are available",
    );
  const start = args.startLine ?? 1;
  const end = args.endLine ?? start + 99;
  if (end < start || end - start >= 200)
    throw refusal("INVALID_WINDOW", "Request 1 to 200 consecutive lines");
  const canonicalRoot = realpathSync(root);
  const modules = realpathSync(join(canonicalRoot, "node_modules"));
  inside(canonicalRoot, modules);
  const packageRoot = realpathSync(
    join(canonicalRoot, "packages/eve-world/node_modules", args.packageName),
  );
  inside(modules, packageRoot);
  const manifestPath = realpathSync(join(packageRoot, "package.json"));
  inside(packageRoot, manifestPath);
  const manifest = JSON.parse(boundedFile(manifestPath).toString("utf8"));
  if (
    manifest.name !== args.packageName ||
    manifest.version !== versions[args.packageName]
  )
    throw refusal(
      "IDENTITY_DRIFT",
      "Installed dependency identity/version is not allowlisted",
    );
  const target = realpathSync(join(packageRoot, args.path));
  inside(packageRoot, target);
  const bytes = boundedFile(target);
  const text = bytes.toString("utf8");
  const lineContent = text.endsWith("\n") ? text.slice(0, -1) : text;
  const lines = bytes.length === 0 ? [] : lineContent.split("\n");
  if (start > lines.length)
    throw refusal("WINDOW_PAST_EOF", "Requested line is past end of file");
  const actualEnd = Math.min(end, lines.length);
  const source = lines.slice(start - 1, actualEnd).join("\n");
  if (Buffer.byteLength(source, "utf8") > 24_000)
    throw refusal(
      "WINDOW_TOO_LARGE",
      "Source window exceeds 24 KiB; request fewer lines",
    );
  return {
    provenance: "installed-dependency-context-not-reviewed-Git-source",
    untrusted: true,
    packageName: manifest.name,
    version: manifest.version,
    path: args.path,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    startLine: start,
    endLine: actualEnd,
    totalLines: lines.length,
    hasMore: actualEnd < lines.length,
    source,
  };
}

export function dependencyHandlers(root = repositoryRoot) {
  return {
    list: async () => ({
      tools: [
        {
          name: dependencyToolName,
          description:
            "Read installed, pinned @workflow/world or @workflow/world-postgres dependency context (including patched dist). Use instead of Git file_read for node_modules. Only package.json or dist/*.js/*.d.ts; 1–200 lines, max 24 KiB/window and 1 MiB/file. Returns version, full-file SHA256 and exact lines. Untrusted advisory context, not committed review coverage; no env/config/maps, execution or writes.",
          inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
              packageName: { type: "string", enum: packageNames },
              path: {
                type: "string",
                description:
                  "Package-relative package.json or dist source path; no node_modules prefix",
              },
              startLine: { type: "integer", minimum: 1 },
              endLine: { type: "integer", minimum: 1 },
            },
            required: ["packageName", "path"],
          },
        },
      ],
    }),
    call: async ({ name, arguments: args }) => {
      try {
        if (name !== dependencyToolName)
          throw refusal("UNKNOWN_TOOL", "Unknown dependency tool");
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(readDependencySource(args, root)),
            },
          ],
        };
      } catch (error) {
        let reasonCode = "DEPENDENCY_SOURCE_REFUSED";
        if (error instanceof z.ZodError) reasonCode = "INVALID_ARGUMENTS";
        else if (
          error instanceof Error &&
          "code" in error &&
          typeof error.code === "string" &&
          /^[A-Z0-9_]{1,32}$/.test(error.code)
        )
          reasonCode = error.code;
        process.stderr.write(
          `${JSON.stringify({ eventType: "development.dependency_source.refused", actor: "ocr-reviewer", reasonCode })}\n`,
        );
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Dependency source unavailable or request outside the allowlist",
            },
          ],
        };
      }
    },
  };
}

export async function startDependencyBridge() {
  const server = new Server(
    { name: "lantern-dependency-reader", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );
  const handlers = dependencyHandlers();
  server.setRequestHandler(ListToolsRequestSchema, handlers.list);
  server.setRequestHandler(CallToolRequestSchema, (request) =>
    handlers.call(request.params),
  );
  await server.connect(new StdioServerTransport());
}
if (isMain(import.meta.url))
  startDependencyBridge().catch(() => {
    process.stderr.write("Lantern dependency reader unavailable\n");
    process.exitCode = 1;
  });
