import { spawn } from "node:child_process";
import { z } from "zod";

const commandArguments = {
  "ga4:overview": new Set(["days", "property-id"]),
  "ga4:top_pages": new Set(["days", "limit", "property-id"]),
  "ga4:sources": new Set(["days", "limit", "property-id"]),
  "gsc:query": new Set(["days", "dimensions", "limit", "site-url"]),
  "gsc:top_queries": new Set(["days", "limit", "site-url"]),
  "gsc:top_pages": new Set(["days", "limit", "site-url"]),
  "pagespeed:audit": new Set(["url", "strategy"]),
} as const;

export type GrowthOsAdapter = "ga4" | "gsc" | "pagespeed";
export type GrowthOsCommand = keyof typeof commandArguments;
export type GrowthOsScalar = string | number | boolean | readonly string[];

const ResultSchema = z
  .record(z.string(), z.unknown())
  .superRefine((value, context) => {
    if (typeof value.error === "string") {
      context.addIssue({
        code: "custom",
        message: `Growth OS returned an error: ${value.error}`,
      });
    }
  });

function isScalarValue(value: unknown): boolean {
  return (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

function assertScalarArguments(name: string, value: GrowthOsScalar): void {
  if (Array.isArray(value)) {
    for (const element of value) {
      if (!isScalarValue(element)) {
        throw new Error(
          `Growth OS argument ${name} must be an array of scalar values`,
        );
      }
    }
    return;
  }
  if (!isScalarValue(value)) {
    throw new Error(`Growth OS argument ${name} must be a scalar value`);
  }
}

export class GrowthOsProcessError extends Error {
  override readonly name = "GrowthOsProcessError";
  constructor(
    message: string,
    readonly exitCode: number | null,
  ) {
    super(message);
  }
}

export class GrowthOsClient {
  constructor(
    private readonly options: {
      pythonExecutable: string;
      cliModule: string;
      environment: Readonly<Record<string, string>>;
      timeoutMs?: number;
      maxOutputBytes?: number;
    },
  ) {}

  async call(
    adapter: GrowthOsAdapter,
    command: string,
    argumentsByName: Readonly<Record<string, GrowthOsScalar>> = {},
  ): Promise<Record<string, unknown>> {
    const commandKey = `${adapter}:${command}`;
    if (!(commandKey in commandArguments))
      throw new Error(`Growth OS command is not allowlisted: ${commandKey}`);
    const allowedArguments = commandArguments[commandKey as GrowthOsCommand];

    const args = [this.options.cliModule, adapter, command];
    for (const [name, value] of Object.entries(argumentsByName)) {
      if (!(allowedArguments as ReadonlySet<string>).has(name)) {
        throw new Error(
          `Growth OS argument is not allowlisted for ${commandKey}: ${name}`,
        );
      }
      assertScalarArguments(name, value);
      args.push(
        `--${name}`,
        Array.isArray(value) ? value.join(",") : String(value),
      );
    }

    const raw = await runBoundedProcess({
      executable: this.options.pythonExecutable,
      args,
      environment: this.options.environment,
      timeoutMs: this.options.timeoutMs ?? 30_000,
      maxOutputBytes: this.options.maxOutputBytes ?? 2_000_000,
    });
    let decoded: unknown;
    try {
      decoded = JSON.parse(raw);
    } catch {
      throw new GrowthOsProcessError("Growth OS returned invalid JSON", 0);
    }
    return ResultSchema.parse(decoded);
  }
}

async function runBoundedProcess(options: {
  executable: string;
  args: readonly string[];
  environment: Readonly<Record<string, string>>;
  timeoutMs: number;
  maxOutputBytes: number;
}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(options.executable, [...options.args], {
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PYTHONUNBUFFERED: "1",
        PYTHONDONTWRITEBYTECODE: "1",
        ...options.environment,
      },
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let outputBytes = 0;
    let finished = false;

    const fail = (error: Error) => {
      if (finished) return;
      finished = true;
      child.kill("SIGKILL");
      reject(error);
    };
    const timer = setTimeout(() => {
      fail(
        new GrowthOsProcessError(
          `Growth OS timed out after ${String(options.timeoutMs)}ms`,
          null,
        ),
      );
    }, options.timeoutMs);

    const collect = (target: Buffer[]) => (chunk: Buffer) => {
      outputBytes += chunk.length;
      if (outputBytes > options.maxOutputBytes) {
        fail(
          new GrowthOsProcessError(
            "Growth OS output exceeded the configured limit",
            null,
          ),
        );
        return;
      }
      target.push(chunk);
    };
    child.stdout.on("data", collect(stdout));
    child.stderr.on("data", collect(stderr));
    child.once("error", (error) => fail(error));
    child.once("close", (exitCode) => {
      clearTimeout(timer);
      if (finished) return;
      finished = true;
      const standardOutput = Buffer.concat(stdout).toString("utf8");
      if (exitCode !== 0) {
        const errorOutput = Buffer.concat(stderr)
          .toString("utf8")
          .slice(0, 2_000);
        reject(
          new GrowthOsProcessError(
            `Growth OS exited with ${String(exitCode)}: ${errorOutput}`,
            exitCode,
          ),
        );
        return;
      }
      resolve(standardOutput);
    });
  });
}
