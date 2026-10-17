import { createHash, randomUUID } from "node:crypto";
import { parseCompanyDefinition, type Evidence } from "@lantern/company-model";
import {
  CustomerVoiceEvidenceContentSchema,
  ProductFeedbackSchema,
  ProductFeedbackSubmissionInputSchema,
  ProductFeedbackTriageInputSchema,
  productFeedbackProvider,
  productFeedbackStream,
  type ProductFeedback,
  type ProductFeedbackSubmissionInput,
  type ProductFeedbackTriageInput,
} from "@lantern/contracts";
import {
  productFeedbackEvidenceContent,
  redactCustomerText,
} from "@lantern/core";
import type { Sql } from "postgres";
import { canonicalSha256 } from "./canonical-json.js";
import { recordCustomerVoiceItemInTransaction } from "./customer-voice-store.js";
import {
  hydrateSupportSources,
  supportSourceRecallBlocked,
} from "./support-product-signal-store.js";

export class ProductFeedbackNotFoundError extends Error {
  override readonly name = "ProductFeedbackNotFoundError";
}
export class ProductFeedbackConflictError extends Error {
  override readonly name = "ProductFeedbackConflictError";
}

export interface ProductFeedbackStore {
  list(applicationId: string): Promise<readonly ProductFeedback[]>;
  submit(
    applicationId: string,
    input: ProductFeedbackSubmissionInput,
    actorId: string,
  ): Promise<ProductFeedback>;
  triage(
    applicationId: string,
    feedbackId: string,
    input: ProductFeedbackTriageInput,
    actorId: string,
  ): Promise<ProductFeedback>;
}

type FeedbackRow = {
  application_id: string;
  id: string;
  current_evidence_id: string;
  category: ProductFeedback["category"];
  platform: ProductFeedback["platform"];
  locale: string | null;
  app_version: string | null;
  status: ProductFeedback["status"];
  priority: ProductFeedback["priority"];
  version: number;
  triage_reason: string | null;
  submitted_by: string;
  occurred_at: Date | string;
  created_at: Date | string;
  updated_at: Date | string;
  lifecycle: ProductFeedback["lifecycle"];
  content: unknown;
};

const feedbackColumns = `
  feedback.application_id::text, feedback.id::text,
  voice.current_evidence_id::text, feedback.category, feedback.platform,
  feedback.locale, feedback.app_version, feedback.status, feedback.priority,
  feedback.version, feedback.triage_reason, feedback.submitted_by,
  feedback.occurred_at, feedback.created_at, feedback.updated_at,
  voice.lifecycle, evidence.content
`;

export class PostgresProductFeedbackStore implements ProductFeedbackStore {
  constructor(private readonly sql: Sql) {}

  async list(applicationId: string): Promise<readonly ProductFeedback[]> {
    const rows = await this.sql<FeedbackRow[]>`
      SELECT ${this.sql.unsafe(feedbackColumns)}
        FROM product_feedback_submissions feedback
        JOIN customer_voice_items voice
          ON voice.application_id = feedback.application_id
         AND voice.provider = feedback.provider AND voice.stream = feedback.stream
         AND voice.external_key_sha256 = feedback.external_key_sha256
        JOIN evidence_records evidence
          ON evidence.application_id = voice.application_id AND evidence.id = voice.current_evidence_id
       WHERE feedback.application_id = ${applicationId}
       ORDER BY feedback.updated_at DESC, feedback.id LIMIT 500
    `;
    return mapFeedbackRows(this.sql, applicationId, rows);
  }

  async submit(
    applicationId: string,
    rawInput: ProductFeedbackSubmissionInput,
    actorId: string,
  ): Promise<ProductFeedback> {
    const input = ProductFeedbackSubmissionInputSchema.parse(rawInput);
    const requestSha256 = canonicalSha256(input);
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      const applications = await tx<Array<{ company_id: string }>>`
        SELECT company_id::text FROM applications WHERE id = ${applicationId} FOR UPDATE
      `;
      const application = applications[0];
      if (!application)
        throw new ProductFeedbackNotFoundError("Application not found");
      const replay = await tx<Array<{ id: string; request_sha256: string }>>`
        SELECT id::text, request_sha256 FROM product_feedback_submissions
         WHERE application_id = ${applicationId} AND request_id = ${input.requestId}
      `;
      if (replay[0]) {
        if (replay[0].request_sha256 !== requestSha256)
          throw new ProductFeedbackConflictError(
            "Product feedback request was reused with different input",
          );
        return requireFeedback(tx, applicationId, replay[0].id);
      }
      const feedbackId = randomUUID();
      const evidenceId = randomUUID();
      const now = new Date().toISOString();
      const externalKeySha256 = createHash("sha256")
        .update(
          `${productFeedbackProvider}:${applicationId}:${input.requestId}`,
        )
        .digest("hex");
      const content = productFeedbackEvidenceContent(input, externalKeySha256);
      const evidence = parseCompanyDefinition<Evidence>("Evidence", {
        id: evidenceId,
        type: "evidence",
        schemaVersion: "1.0.0",
        companyId: application.company_id,
        applicationId,
        createdAt: now,
        createdBy: { kind: "human", id: actorId },
        traceId: input.requestId,
        causationId: null,
        correlationId: null,
        provenance: [],
        source: `customer_voice:${productFeedbackProvider}:feedback`,
        observedAt: input.occurredAt,
        content,
        contentSha256: canonicalSha256(content),
        confidence: 1,
        sensitivity: "internal",
        artifactId: null,
        expiresAt: null,
      });
      const recorded = await recordCustomerVoiceItemInTransaction(tx, {
        companyId: application.company_id,
        applicationId,
        provider: productFeedbackProvider,
        stream: productFeedbackStream,
        connectionId: null,
        externalKeySha256,
        evidence,
        lifecycle: "active",
        sourceUpdatedAt: input.occurredAt,
        seenAt: now,
      });
      if (recorded !== "created")
        throw new ProductFeedbackConflictError(
          "Product feedback evidence was not newly created",
        );
      await tx`
        INSERT INTO product_feedback_submissions (
          application_id, id, request_id, request_sha256, external_key_sha256,
          category, platform, locale, app_version, submitted_by, occurred_at
        ) VALUES (
          ${applicationId}, ${feedbackId}, ${input.requestId}, ${requestSha256},
          ${externalKeySha256}, ${input.category}, ${input.platform}, ${input.locale},
          ${input.appVersion}, ${actorId}, ${input.occurredAt}
        )
      `;
      await tx`
        INSERT INTO product_feedback_events (
          application_id, feedback_id, sequence, request_id, request_sha256,
          kind, status, priority, actor_id
        ) VALUES (${applicationId}, ${feedbackId}, 1, ${input.requestId}, ${requestSha256}, 'submitted', 'new', 'normal', ${actorId})
      `;
      return requireFeedback(tx, applicationId, feedbackId);
    });
  }

  async triage(
    applicationId: string,
    feedbackId: string,
    rawInput: ProductFeedbackTriageInput,
    actorId: string,
  ): Promise<ProductFeedback> {
    const input = ProductFeedbackTriageInputSchema.parse(rawInput);
    const requestSha256 = canonicalSha256({ feedbackId, ...input });
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      const replay = await tx<
        Array<{ feedback_id: string; request_sha256: string }>
      >`
        SELECT feedback_id::text, request_sha256 FROM product_feedback_events
         WHERE application_id = ${applicationId} AND request_id = ${input.requestId}
      `;
      if (replay[0]) {
        if (
          replay[0].feedback_id !== feedbackId ||
          replay[0].request_sha256 !== requestSha256
        )
          throw new ProductFeedbackConflictError(
            "Product feedback triage request was reused with different input",
          );
        return requireFeedback(tx, applicationId, feedbackId);
      }
      const rows = await tx<
        Array<{ version: number; status: string; priority: string }>
      >`
        SELECT version, status, priority FROM product_feedback_submissions
         WHERE application_id = ${applicationId} AND id = ${feedbackId} FOR UPDATE
      `;
      const current = rows[0];
      if (!current)
        throw new ProductFeedbackNotFoundError("Product feedback not found");
      if (current.version !== input.expectedVersion)
        throw new ProductFeedbackConflictError(
          "Product feedback version is stale",
        );
      if (
        current.status === input.status &&
        current.priority === input.priority
      )
        throw new ProductFeedbackConflictError(
          "Product feedback triage must change state",
        );
      const reason = redactCustomerText(input.reason).text;
      await tx`
        UPDATE product_feedback_submissions
           SET status = ${input.status}, priority = ${input.priority}, triage_reason = ${reason},
               version = version + 1, updated_at = now()
         WHERE application_id = ${applicationId} AND id = ${feedbackId}
      `;
      await tx`
        INSERT INTO product_feedback_events (
          application_id, feedback_id, sequence, request_id, request_sha256,
          kind, status, priority, reason, actor_id
        ) VALUES (
          ${applicationId}, ${feedbackId}, ${input.expectedVersion + 1}, ${input.requestId},
          ${requestSha256}, 'triaged', ${input.status}, ${input.priority}, ${reason}, ${actorId}
        )
      `;
      return requireFeedback(tx, applicationId, feedbackId);
    });
  }
}

export async function requireFeedback(
  sql: Sql,
  applicationId: string,
  feedbackId: string,
): Promise<ProductFeedback> {
  const rows = await sql<FeedbackRow[]>`
    SELECT ${sql.unsafe(feedbackColumns)} FROM product_feedback_submissions feedback
      JOIN customer_voice_items voice ON voice.application_id = feedback.application_id
       AND voice.provider = feedback.provider AND voice.stream = feedback.stream
       AND voice.external_key_sha256 = feedback.external_key_sha256
      JOIN evidence_records evidence ON evidence.application_id = voice.application_id
       AND evidence.id = voice.current_evidence_id
     WHERE feedback.application_id = ${applicationId} AND feedback.id = ${feedbackId}
  `;
  const feedback = (await mapFeedbackRows(sql, applicationId, rows))[0];
  if (!feedback)
    throw new ProductFeedbackNotFoundError("Product feedback not found");
  return feedback;
}

async function mapFeedbackRows(
  sql: Sql,
  applicationId: string,
  rows: readonly FeedbackRow[],
): Promise<ProductFeedback[]> {
  if (rows.length === 0) return [];
  // Batch the exact original cluster sources, not the independently retained
  // summary evidence. Direct operator feedback has no materialization link.
  const links = await sql<
    Array<{ feedback_id: string; evidence_ids: string[] }>
  >`
    SELECT materialization.feedback_id::text,
           COALESCE(array_agg(source.evidence_id::text) FILTER (WHERE source.evidence_id IS NOT NULL), ARRAY[]::text[]) AS evidence_ids
      FROM support_product_materializations materialization
      LEFT JOIN support_product_signal_cluster_evidence source
        ON source.application_id = materialization.application_id
       AND source.cluster_id = materialization.cluster_id
     WHERE materialization.application_id = ${applicationId}
       AND materialization.feedback_id = ANY(${rows.map((row) => row.id)}::uuid[])
     GROUP BY materialization.feedback_id
  `;
  const sources = (
    await hydrateSupportSources(
      sql,
      [...new Set(links.flatMap((link) => link.evidence_ids))],
      { metadataOnly: true },
    )
  ).filter((source) => source.applicationId === applicationId);
  const blocked = new Set(
    links
      .filter(
        (link) =>
          link.evidence_ids.length === 0 ||
          supportSourceRecallBlocked(link.evidence_ids, sources),
      )
      .map((link) => link.feedback_id),
  );
  return rows.map((row) => mapFeedback(row, blocked.has(row.id)));
}

function mapFeedback(row: FeedbackRow, blocked: boolean): ProductFeedback {
  const content = CustomerVoiceEvidenceContentSchema.parse(row.content);
  return ProductFeedbackSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    currentEvidenceId: row.current_evidence_id,
    category: row.category,
    platform: row.platform,
    locale: row.locale,
    appVersion: row.app_version,
    status: row.status,
    priority: row.priority,
    version: row.version,
    triageReason: row.triage_reason,
    submittedBy: row.submitted_by,
    occurredAt: iso(row.occurred_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    lifecycle: row.lifecycle,
    text: blocked ? null : content.text,
    redactions: content.redactions,
  });
}

function iso(value: Date | string): string {
  return new Date(value).toISOString();
}
