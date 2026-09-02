import {
  Ajv2020,
  type AnySchema,
  type ErrorObject,
  type ValidateFunction,
} from "ajv/dist/2020.js";
import companySchema from "../schemas/company.schema.json" with { type: "json" };
import type { CompanyEntity } from "./generated.js";

export * from "./generated.js";

export const CompanySchemaId = companySchema.$id;
export const CompanySchemaVersion = "1.0.0" as const;

export class CompanyModelValidationError extends Error {
  override readonly name = "CompanyModelValidationError";

  constructor(readonly validationErrors: readonly ErrorObject[]) {
    super(
      validationErrors
        .map(
          (error) =>
            `${error.instancePath || "/"} ${error.message ?? "is invalid"}`,
        )
        .join("; "),
    );
  }
}

const ajv = new Ajv2020({ allErrors: true, strict: true });
ajv.addFormat(
  "uuid",
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
);
ajv.addFormat("date-time", {
  type: "string",
  validate: (value: string) =>
    /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value)),
});
const validateCompanyEntity = ajv.compile<CompanyEntity>(
  companySchema as AnySchema,
);
const validators = new Map<string, ValidateFunction>();

export function parseCompanyEntity(value: unknown): CompanyEntity {
  if (!validateCompanyEntity(value)) {
    throw new CompanyModelValidationError(validateCompanyEntity.errors ?? []);
  }
  return value as CompanyEntity;
}

// The generic is the boundary cast after runtime JSON-Schema validation.
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
export function parseCompanyDefinition<T>(
  definition: string,
  value: unknown,
): T {
  const existing = validators.get(definition);
  let resolved: ValidateFunction;
  if (existing) {
    resolved = existing;
  } else {
    const definitionExists = Object.hasOwn(companySchema.$defs, definition);
    if (!definitionExists) {
      throw new Error(`Unknown company model definition: ${definition}`);
    }
    resolved = ajv.compile({
      $ref: `${CompanySchemaId}#/$defs/${definition}`,
    });
    validators.set(definition, resolved);
  }
  if (!resolved(value)) {
    throw new CompanyModelValidationError(resolved.errors ?? []);
  }
  return value as T;
}

export function companySchemaDocument(): Readonly<Record<string, unknown>> {
  return companySchema;
}

export function companyDefinitionSchema(
  definition: string,
): Readonly<Record<string, unknown>> {
  if (!Object.hasOwn(companySchema.$defs, definition)) {
    throw new Error(`Unknown company model definition: ${definition}`);
  }
  return {
    $schema: companySchema.$schema,
    $ref: `#/$defs/${definition}`,
    $defs: companySchema.$defs,
  };
}
