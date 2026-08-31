import { readFile } from "node:fs/promises";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

const PropertyListSchema = z.array(z.string().min(1)).default([]);

const AnalyticsEventPolicySchema = z
  .object({
    name: z.string().min(1),
    source_properties: z
      .object({
        required: PropertyListSchema,
        optional: PropertyListSchema,
      })
      .strict(),
    prohibited_properties: PropertyListSchema,
    normalization: z
      .object({
        required: PropertyListSchema,
        optional: PropertyListSchema.optional(),
        disallowed_from_source: PropertyListSchema.optional(),
      })
      .strict(),
    allow_marketing: z
      .object({ anonymous_only: z.boolean() })
      .strict()
      .optional(),
  })
  .strict();

export const AnalyticsPolicySchema = z
  .object({
    version: z.string().min(1),
    product: z.string().min(1),
    compliance: z
      .object({
        unknown_events: z.literal("reject"),
        unknown_properties: z.literal("reject"),
        pii_and_forbidden_defaults: PropertyListSchema.optional(),
        forbidden_event_data: PropertyListSchema,
      })
      .strict(),
    activation: z
      .object({
        required: PropertyListSchema,
        followup_signal: z
          .object({ allowed_events: PropertyListSchema })
          .strict()
          .optional(),
        notes: PropertyListSchema.optional(),
      })
      .strict(),
    retention_checkpoints: PropertyListSchema,
    events: z.array(AnalyticsEventPolicySchema).min(1),
  })
  .strict()
  .superRefine((policy, context) => {
    const names = new Set<string>();
    for (const [index, event] of policy.events.entries()) {
      if (names.has(event.name)) {
        context.addIssue({
          code: "custom",
          path: ["events", index, "name"],
          message: "Event names must be unique",
        });
      }
      names.add(event.name);
    }
  });
export type AnalyticsPolicy = z.infer<typeof AnalyticsPolicySchema>;

export type AnalyticsValue = string | number | boolean | null;
export type AnalyticsProperties = Readonly<Record<string, AnalyticsValue>>;

export class AnalyticsPolicyError extends Error {
  override readonly name = "AnalyticsPolicyError";
  constructor(
    message: string,
    readonly eventName: string,
    readonly propertyName?: string,
  ) {
    super(message);
  }
}

function eventPolicy(
  policy: AnalyticsPolicy,
  eventName: string,
): AnalyticsPolicy["events"][number] {
  const event = policy.events.find((candidate) => candidate.name === eventName);
  if (!event)
    throw new AnalyticsPolicyError(
      `Unknown event rejected: ${eventName}`,
      eventName,
    );
  return event;
}

function assertScalarPropertyValues(
  eventName: string,
  properties: AnalyticsProperties,
): void {
  for (const [name, value] of Object.entries(properties)) {
    const scalar =
      value === null ||
      typeof value === "string" ||
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value));
    if (!scalar) {
      throw new AnalyticsPolicyError(
        `Property value must be a scalar: ${name}`,
        eventName,
        name,
      );
    }
  }
}

export async function loadAnalyticsPolicy(
  path: string,
): Promise<AnalyticsPolicy> {
  const source = await readFile(path, "utf8");
  return parseAnalyticsPolicy(parseYaml(source));
}

export function parseAnalyticsPolicy(value: unknown): AnalyticsPolicy {
  return AnalyticsPolicySchema.parse(value);
}

export function validateSourceEvent(
  policy: AnalyticsPolicy,
  eventName: string,
  properties: AnalyticsProperties,
): AnalyticsProperties {
  const event = eventPolicy(policy, eventName);
  assertScalarPropertyValues(eventName, properties);
  const allowed = new Set([
    ...event.source_properties.required,
    ...event.source_properties.optional,
  ]);
  const prohibited = new Set([
    ...policy.compliance.forbidden_event_data,
    ...event.prohibited_properties,
  ]);

  for (const property of Object.keys(properties)) {
    if (prohibited.has(property)) {
      throw new AnalyticsPolicyError(
        `Forbidden property rejected: ${property}`,
        eventName,
        property,
      );
    }
    if (!allowed.has(property)) {
      throw new AnalyticsPolicyError(
        `Unknown property rejected: ${property}`,
        eventName,
        property,
      );
    }
  }
  for (const required of event.source_properties.required) {
    if (!(required in properties)) {
      throw new AnalyticsPolicyError(
        `Required source property missing: ${required}`,
        eventName,
        required,
      );
    }
  }
  return { ...properties };
}

export function validateNormalizedEvent(
  policy: AnalyticsPolicy,
  eventName: string,
  properties: AnalyticsProperties,
): AnalyticsProperties {
  const event = eventPolicy(policy, eventName);
  assertScalarPropertyValues(eventName, properties);
  const allowed = new Set([
    ...event.normalization.required,
    ...(event.normalization.optional ?? []),
  ]);
  const mustNotPersist = new Set(
    event.normalization.disallowed_from_source ?? [],
  );

  for (const property of Object.keys(properties)) {
    if (mustNotPersist.has(property)) {
      throw new AnalyticsPolicyError(
        `Transient source property cannot be persisted: ${property}`,
        eventName,
        property,
      );
    }
    if (!allowed.has(property)) {
      throw new AnalyticsPolicyError(
        `Unknown normalized property rejected: ${property}`,
        eventName,
        property,
      );
    }
  }
  for (const required of event.normalization.required) {
    if (!(required in properties)) {
      throw new AnalyticsPolicyError(
        `Required normalized property missing: ${required}`,
        eventName,
        required,
      );
    }
  }
  return { ...properties };
}
