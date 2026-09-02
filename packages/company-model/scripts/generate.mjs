import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { format } from "prettier";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const schemaPath = resolve(packageRoot, "schemas/company.schema.json");
const typescriptPath = resolve(packageRoot, "src/generated.ts");
const pythonPath = resolve(packageRoot, "python/company_model.py");
const check = process.argv.includes("--check");

const schema = JSON.parse(await readFile(schemaPath, "utf8"));
const typescript = await format(generateTypescript(schema), {
  parser: "typescript",
});
const python = generatePython(schema);

await mkdir(dirname(typescriptPath), { recursive: true });
await mkdir(dirname(pythonPath), { recursive: true });
await emit(typescriptPath, typescript);
await emit(pythonPath, python);

async function emit(path, content) {
  if (check) {
    const current = await readExistingGeneratedFile(path);
    if (current !== content) {
      throw new Error(`Generated file is stale: ${path}`);
    }
    return;
  }
  await writeFile(path, content, "utf8");
}

async function readExistingGeneratedFile(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return "";
    }
    throw error;
  }
}

function generatePython(root) {
  const definitions = root.$defs ?? {};
  const lines = [
    '"""Generated from schemas/company.schema.json. Do not edit directly."""',
    "",
    "from __future__ import annotations",
    "",
    "from typing import Any, Literal, NotRequired, Required, TypeAlias, TypedDict",
    "",
    "Uuid: TypeAlias = str",
    "Sha256: TypeAlias = str",
    "JsonValue: TypeAlias = Any",
    "",
  ];

  for (const [name, definition] of Object.entries(definitions)) {
    if (!isObjectDefinition(definition) || name === "EnvelopeFields") continue;
    const flattened = flattenObject(definition, definitions);
    lines.push(`class ${name}(TypedDict, total=False):`);
    const entries = Object.entries(flattened.properties);
    if (entries.length === 0) {
      lines.push("    pass", "");
      continue;
    }
    for (const [propertyName, propertySchema] of entries) {
      const annotation = pythonType(propertySchema);
      const wrapper = flattened.required.has(propertyName)
        ? `Required[${annotation}]`
        : `NotRequired[${annotation}]`;
      lines.push(`    ${safePythonName(propertyName)}: ${wrapper}`);
    }
    lines.push("");
  }

  const entityNames = (root.oneOf ?? [])
    .map((entry) => entry.$ref?.split("/").at(-1))
    .filter(Boolean);
  lines.push(`CompanyEntity: TypeAlias = ${entityNames.join(" | ")}`, "");
  return `${lines.join("\n").trimEnd()}\n`;
}

function generateTypescript(root) {
  const definitions = root.$defs ?? {};
  const lines = [
    "/* Generated from schemas/company.schema.json. Do not edit directly. */",
    "",
    "export type JsonValue = null | boolean | number | string | readonly JsonValue[] | { readonly [key: string]: JsonValue };",
    "export type Uuid = string;",
    "export type Sha256 = string;",
    "",
  ];

  for (const [name, definition] of Object.entries(definitions)) {
    if (!isObjectDefinition(definition) || name === "EnvelopeFields") continue;
    const flattened = flattenObject(definition, definitions);
    lines.push(`export interface ${name} {`);
    for (const [propertyName, propertySchema] of Object.entries(
      flattened.properties,
    )) {
      const optional = flattened.required.has(propertyName) ? "" : "?";
      lines.push(
        `  ${typescriptPropertyName(propertyName)}${optional}: ${typescriptType(propertySchema)};`,
      );
    }
    lines.push("}", "");
  }

  const entityNames = (root.oneOf ?? [])
    .map((entry) => entry.$ref?.split("/").at(-1))
    .filter(Boolean);
  lines.push(`export type CompanyEntity = ${entityNames.join(" | ")};`, "");
  return `${lines.join("\n").trimEnd()}\n`;
}

function isObjectDefinition(definition) {
  return (
    definition &&
    typeof definition === "object" &&
    (definition.type === "object" || Array.isArray(definition.allOf))
  );
}

function flattenObject(definition, definitions) {
  const properties = {};
  const required = new Set();
  for (const item of definition.allOf ?? [definition]) {
    const source = item.$ref ? definitions[item.$ref.split("/").at(-1)] : item;
    if (!source || typeof source !== "object") continue;
    for (const name of source.required ?? []) required.add(name);
    for (const [name, property] of Object.entries(source.properties ?? {})) {
      if (property === true) continue;
      properties[name] = property;
    }
  }
  return { properties, required };
}

function pythonType(schema) {
  if (schema === true || !schema || Object.keys(schema).length === 0)
    return "JsonValue";
  if (schema.$ref) return schema.$ref.split("/").at(-1);
  if (schema.const !== undefined)
    return `Literal[${JSON.stringify(schema.const)}]`;
  if (schema.enum)
    return `Literal[${schema.enum.map((item) => JSON.stringify(item)).join(", ")}]`;
  if (schema.oneOf)
    return schema.oneOf.map((item) => pythonType(item)).join(" | ");
  if (Array.isArray(schema.type))
    return schema.type.map((item) => pythonPrimitive(item)).join(" | ");
  if (schema.type === "array") return `list[${pythonType(schema.items ?? {})}]`;
  if (schema.type === "object") return "dict[str, JsonValue]";
  return pythonPrimitive(schema.type);
}

function typescriptType(schema) {
  if (schema === true || !schema || Object.keys(schema).length === 0)
    return "JsonValue";
  if (schema.$ref) return schema.$ref.split("/").at(-1);
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (schema.enum)
    return schema.enum.map((item) => JSON.stringify(item)).join(" | ");
  if (schema.oneOf)
    return schema.oneOf.map((item) => typescriptType(item)).join(" | ");
  if (Array.isArray(schema.type))
    return schema.type.map((item) => typescriptPrimitive(item)).join(" | ");
  if (schema.type === "array")
    return `readonly ${typescriptType(schema.items ?? {})}[]`;
  if (schema.type === "object") {
    const required = new Set(schema.required ?? []);
    const fields = Object.entries(schema.properties ?? {}).map(
      ([name, property]) =>
        `${typescriptPropertyName(name)}${required.has(name) ? "" : "?"}: ${typescriptType(property)}`,
    );
    return fields.length > 0
      ? `{ ${fields.join("; ")} }`
      : "Record<string, JsonValue>";
  }
  return typescriptPrimitive(schema.type);
}

function typescriptPrimitive(type) {
  return (
    {
      string: "string",
      integer: "number",
      number: "number",
      boolean: "boolean",
      null: "null",
    }[type] ?? "JsonValue"
  );
}

function typescriptPropertyName(name) {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name);
}

function pythonPrimitive(type) {
  return (
    {
      string: "str",
      integer: "int",
      number: "float",
      boolean: "bool",
      null: "None",
    }[type] ?? "JsonValue"
  );
}

function safePythonName(name) {
  return name === "type" ? "type" : name;
}
