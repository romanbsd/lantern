import { readFileSync, statSync } from "node:fs";
import { inspect } from "node:util";

export type SecretSource = "environment" | "file";

export class SecretResolutionError extends Error {
  override readonly name = "SecretResolutionError";
  constructor(
    readonly secretName: string,
    readonly code:
      | "ambiguous_source"
      | "missing"
      | "invalid_file"
      | "insecure_file"
      | "invalid_value",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }

  toJSON() {
    return {
      name: this.name,
      secretName: this.secretName,
      code: this.code,
      message: this.message,
    };
  }
}

export class ResolvedSecret {
  constructor(
    readonly name: string,
    readonly source: SecretSource,
    readonly sourcePath: string | null,
    private readonly secret: string,
  ) {}

  reveal(): string {
    return this.secret;
  }

  toJSON() {
    return {
      name: this.name,
      source: this.source,
      sourcePath: this.sourcePath,
      value: "[REDACTED]",
    };
  }

  [inspect.custom]() {
    return this.toJSON();
  }
}

export type SecretSpec = {
  name: string;
  required?: boolean;
  minLength?: number;
  maxBytes?: number;
};

export function resolveSecret(
  environment: NodeJS.ProcessEnv,
  spec: SecretSpec & { required: false },
): ResolvedSecret | undefined;
export function resolveSecret(
  environment: NodeJS.ProcessEnv,
  spec: SecretSpec & { required?: true },
): ResolvedSecret;
export function resolveSecret(
  environment: NodeJS.ProcessEnv,
  spec: SecretSpec,
): ResolvedSecret | undefined {
  return resolveSecretValue(environment, spec);
}

function resolveSecretValue(
  environment: NodeJS.ProcessEnv,
  spec: SecretSpec,
): ResolvedSecret | undefined {
  const direct = nonEmpty(environment[spec.name]);
  const fileVariable = `${spec.name}_FILE`;
  const path = nonEmpty(environment[fileVariable])?.trim();
  if (direct && path) {
    throw new SecretResolutionError(
      spec.name,
      "ambiguous_source",
      `${spec.name} and ${fileVariable} cannot both be set`,
    );
  }
  if (!direct && !path) {
    if (spec.required === false) return undefined;
    throw new SecretResolutionError(
      spec.name,
      "missing",
      `${spec.name} or ${fileVariable} is required`,
    );
  }
  const source: SecretSource = path ? "file" : "environment";
  const value = path ? readSecretFile(spec, path) : (direct ?? "");
  validateValue(spec, value);
  return new ResolvedSecret(spec.name, source, path ?? null, value);
}

export function materializeSecretEnvironment(
  environment: NodeJS.ProcessEnv,
  specs: readonly SecretSpec[],
): NodeJS.ProcessEnv {
  const resolved = { ...environment };
  for (const spec of specs) {
    const secret = resolveSecretValue(environment, spec);
    if (secret) resolved[spec.name] = secret.reveal();
    Reflect.deleteProperty(resolved, `${spec.name}_FILE`);
  }
  return resolved;
}

function readSecretFile(spec: SecretSpec, path: string): string {
  let stats;
  try {
    stats = statSync(path);
  } catch (error) {
    throw new SecretResolutionError(
      spec.name,
      "invalid_file",
      `${spec.name}_FILE cannot be read`,
      { cause: error },
    );
  }
  if (!stats.isFile()) {
    throw new SecretResolutionError(
      spec.name,
      "invalid_file",
      `${spec.name}_FILE must reference a regular file`,
    );
  }
  if (process.platform !== "win32" && (stats.mode & 0o077) !== 0) {
    throw new SecretResolutionError(
      spec.name,
      "insecure_file",
      `${spec.name}_FILE must not grant group or world permissions`,
    );
  }
  const maxBytes = spec.maxBytes ?? 65_536;
  if (stats.size > maxBytes) {
    throw new SecretResolutionError(
      spec.name,
      "invalid_file",
      `${spec.name}_FILE exceeds ${String(maxBytes)} bytes`,
    );
  }
  try {
    return stripOneTrailingNewline(readFileSync(path, "utf8"));
  } catch (error) {
    throw new SecretResolutionError(
      spec.name,
      "invalid_file",
      `${spec.name}_FILE cannot be read`,
      { cause: error },
    );
  }
}

function validateValue(spec: SecretSpec, value: string): void {
  if (value.includes("\0") || value.length < (spec.minLength ?? 1)) {
    throw new SecretResolutionError(
      spec.name,
      "invalid_value",
      `${spec.name} does not satisfy its required length or content`,
    );
  }
}

function stripOneTrailingNewline(value: string): string {
  return value.endsWith("\r\n")
    ? value.slice(0, -2)
    : value.endsWith("\n")
      ? value.slice(0, -1)
      : value;
}

function nonEmpty(value: string | undefined): string | undefined {
  if (!value?.trim()) return undefined;
  return value;
}
