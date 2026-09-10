import { randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import {
  RegisterReleaseArtifactRequestSchema,
  ReleaseArtifactAttestationEvidenceSchema,
  ReleaseArtifactSchema,
  ReleaseTestEvidenceSchema,
  VerifyReleaseArtifactRequestSchema,
  type RegisterReleaseArtifactRequest,
  type ReleaseArtifactAttestationEvidence,
  type ReleaseArtifact,
  type ReleaseTestEvidence,
  type VerifyReleaseArtifactRequest,
} from "@lantern/contracts";
import { canonicalSha256 } from "./canonical-json.js";
import { insertCompanyEvent } from "./company-event-store.js";

export class ReleaseArtifactNotFoundError extends Error {
  override readonly name = "ReleaseArtifactNotFoundError";
}

export class ReleaseArtifactConflictError extends Error {
  override readonly name = "ReleaseArtifactConflictError";
}

type ReleaseArtifactRow = {
  application_id: string;
  id: string;
  campaign_id: string;
  platform: "apple_app_store" | "google_play";
  kind: "ipa" | "aab";
  version_name: string;
  build_number: string;
  download_url: string;
  sha256: string;
  byte_size: string | number;
  ci_provenance: unknown;
  status: "unverified" | "verified" | "rejected";
  revision: number;
  artifact_evidence_id: string | null;
  test_evidence_ids: string[];
  observed_sha256: string | null;
  observed_byte_size: string | number | null;
  verified_at: Date | string | null;
  verified_by: string | null;
  request_sha256: string;
  created_by: string;
  created_at: Date | string;
  updated_at: Date | string;
};

type MutationRow = { artifact_id: string; request_sha256: string };

export interface ReleaseArtifactStore {
  list(
    applicationId: string,
    campaignId?: string,
  ): Promise<readonly ReleaseArtifact[]>;
  get(
    applicationId: string,
    artifactId: string,
  ): Promise<ReleaseArtifact | null>;
  register(
    applicationId: string,
    request: RegisterReleaseArtifactRequest,
    actorId: string,
  ): Promise<ReleaseArtifact>;
  verify(
    applicationId: string,
    artifactId: string,
    request: VerifyReleaseArtifactRequest,
    actorId: string,
  ): Promise<ReleaseArtifact>;
}

export class PostgresReleaseArtifactStore implements ReleaseArtifactStore {
  constructor(private readonly sql: Sql) {}

  async list(
    applicationId: string,
    campaignId?: string,
  ): Promise<readonly ReleaseArtifact[]> {
    const rows = campaignId
      ? await this.sql<ReleaseArtifactRow[]>`
          SELECT * FROM release_artifacts
           WHERE application_id = ${applicationId} AND campaign_id = ${campaignId}
           ORDER BY created_at DESC, id DESC
        `
      : await this.sql<ReleaseArtifactRow[]>`
          SELECT * FROM release_artifacts
           WHERE application_id = ${applicationId}
           ORDER BY created_at DESC, id DESC
        `;
    return rows.map(mapReleaseArtifact);
  }

  async get(
    applicationId: string,
    artifactId: string,
  ): Promise<ReleaseArtifact | null> {
    const rows = await this.sql<ReleaseArtifactRow[]>`
      SELECT *
        FROM release_artifacts
       WHERE application_id = ${applicationId}
         AND id = ${artifactId}
       LIMIT 1
    `;
    return rows[0] ? mapReleaseArtifact(rows[0]) : null;
  }

  async register(
    applicationId: string,
    rawRequest: RegisterReleaseArtifactRequest,
    actorId: string,
  ): Promise<ReleaseArtifact> {
    const request = RegisterReleaseArtifactRequestSchema.parse(rawRequest);
    const requestSha256 = canonicalSha256(request);
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`release-artifact:${applicationId}:${request.requestId}`}, 0))`;
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`release-artifact-build:${applicationId}:${request.platform}:${request.version}:${request.build}`}, 0))`;
      const existing = await tx<ReleaseArtifactRow[]>`
        SELECT * FROM release_artifacts
         WHERE application_id = ${applicationId} AND request_id = ${request.requestId}
      `;
      if (existing[0]) {
        if (existing[0].request_sha256 !== requestSha256) {
          throw new ReleaseArtifactConflictError(
            "Release artifact request ID was reused",
          );
        }
        return mapReleaseArtifact(existing[0]);
      }
      const existingBuild = await tx<ReleaseArtifactRow[]>`
        SELECT * FROM release_artifacts
         WHERE application_id = ${applicationId} AND platform = ${request.platform}
           AND version_name = ${request.version} AND build_number = ${request.build}
      `;
      if (existingBuild[0]) {
        throw new ReleaseArtifactConflictError(
          "Release artifact version and build already exist",
        );
      }

      const owner = await tx<Array<{ company_id: string }>>`
        SELECT app.company_id
          FROM applications app
          JOIN campaigns campaign
            ON campaign.application_id = app.id AND campaign.id = ${request.campaignId}
         WHERE app.id = ${applicationId}
         LIMIT 1
      `;
      if (!owner[0]) {
        throw new ReleaseArtifactNotFoundError(
          "Application campaign was not found",
        );
      }

      const id = randomUUID();
      const now = new Date().toISOString();
      const rows = await tx<ReleaseArtifactRow[]>`
        INSERT INTO release_artifacts (
          application_id, id, campaign_id, platform, kind, version_name,
          build_number, download_url, sha256, byte_size, ci_provenance,
          request_id, request_sha256, created_by, created_at, updated_at
        ) VALUES (
          ${applicationId}, ${id}, ${request.campaignId}, ${request.platform},
          ${request.kind}, ${request.version}, ${request.build},
          ${request.downloadUrl}, ${request.sha256}, ${request.byteSize},
          ${tx.json(request.ci)}, ${request.requestId}, ${requestSha256},
          ${actorId}, ${now}, ${now}
        ) RETURNING *
      `;
      const row = rows[0];
      if (!row) throw new Error("Release artifact insert returned no record");
      await insertCompanyEvent(tx, {
        companyId: owner[0].company_id,
        applicationId,
        runId: null,
        eventType: "release_artifact.registered",
        aggregateType: "release_artifact",
        aggregateId: id,
        idempotencyKey: request.requestId,
        payload: {
          actorId,
          campaignId: request.campaignId,
          platform: request.platform,
          version: request.version,
          build: request.build,
          sha256: request.sha256,
        },
        occurredAt: now,
      });
      return mapReleaseArtifact(row);
    });
  }

  async verify(
    applicationId: string,
    artifactId: string,
    rawRequest: VerifyReleaseArtifactRequest,
    actorId: string,
  ): Promise<ReleaseArtifact> {
    const request = VerifyReleaseArtifactRequestSchema.parse(rawRequest);
    const requestSha256 = canonicalSha256({ artifactId, ...request });
    return this.sql.begin(async (rawTransaction) => {
      const tx = rawTransaction as unknown as Sql;
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`release-artifact-verification:${applicationId}:${request.requestId}`}, 0))`;
      const repeated = await tx<MutationRow[]>`
        SELECT artifact_id, request_sha256 FROM release_artifact_mutations
         WHERE application_id = ${applicationId} AND request_id = ${request.requestId}
      `;
      if (repeated[0]) {
        if (
          repeated[0].artifact_id !== artifactId ||
          repeated[0].request_sha256 !== requestSha256
        ) {
          throw new ReleaseArtifactConflictError(
            "Release artifact request ID was reused",
          );
        }
        return requireArtifact(tx, applicationId, artifactId);
      }

      const artifacts = await tx<ReleaseArtifactRow[]>`
        SELECT * FROM release_artifacts
         WHERE application_id = ${applicationId} AND id = ${artifactId}
         FOR UPDATE
      `;
      const artifact = artifacts[0];
      if (!artifact)
        throw new ReleaseArtifactNotFoundError(
          "Release artifact was not found",
        );
      if (artifact.revision !== request.expectedVersion) {
        throw new ReleaseArtifactConflictError(
          "Release artifact revision changed",
        );
      }
      if (artifact.status !== "unverified") {
        throw new ReleaseArtifactConflictError(
          "Release artifact verification is final",
        );
      }

      const evidenceIds = [
        request.artifactEvidenceId,
        ...request.testEvidenceIds,
      ];
      const evidence = await tx<Array<{ id: string; content: unknown }>>`
        SELECT id, content FROM evidence_records
         WHERE application_id = ${applicationId}
           AND id = ANY(${tx.array(evidenceIds)}::uuid[])
      `;
      if (
        new Set(evidence.map((item) => item.id)).size !==
        new Set(evidenceIds).size
      ) {
        throw new ReleaseArtifactNotFoundError(
          "Verification evidence was not found in this application",
        );
      }

      const evidenceById = new Map(
        evidence.map((item) => [item.id, item.content]),
      );
      const attestationResult =
        ReleaseArtifactAttestationEvidenceSchema.safeParse(
          evidenceById.get(request.artifactEvidenceId),
        );
      if (!attestationResult.success) {
        throw new ReleaseArtifactConflictError(
          "Release artifact verification evidence has an invalid contract",
        );
      }
      const attestation = attestationResult.data;
      const parsedTestResults = request.testEvidenceIds.map((id) => {
        const result = ReleaseTestEvidenceSchema.safeParse(
          evidenceById.get(id),
        );
        if (!result.success) {
          throw new ReleaseArtifactConflictError(
            "Release artifact verification evidence has an invalid contract",
          );
        }
        return result.data;
      });

      const status = evaluateReleaseArtifactVerification({
        registered: {
          sha256: artifact.sha256,
          byteSize: Number(artifact.byte_size),
          downloadUrl: artifact.download_url,
          ci: artifact.ci_provenance,
        },
        attestation,
        testResults: parsedTestResults,
      });
      const now = new Date().toISOString();
      await tx`
        UPDATE release_artifacts
           SET status = ${status}, revision = revision + 1,
               artifact_evidence_id = ${request.artifactEvidenceId},
               test_evidence_ids = ${tx.array(request.testEvidenceIds)}::uuid[],
               observed_sha256 = ${attestation.sha256},
               observed_byte_size = ${attestation.byteSize},
               verified_at = ${now}, verified_by = ${actorId},
               updated_at = ${now}
         WHERE application_id = ${applicationId} AND id = ${artifactId}
      `;
      await tx`
        INSERT INTO release_artifact_mutations (
          application_id, artifact_id, request_id, request_sha256, operation
        ) VALUES (${applicationId}, ${artifactId}, ${request.requestId}, ${requestSha256}, 'verify')
      `;
      const owner = await tx<Array<{ company_id: string }>>`
        SELECT company_id FROM applications WHERE id = ${applicationId}
      `;
      if (!owner[0])
        throw new ReleaseArtifactNotFoundError("Application was not found");
      await insertCompanyEvent(tx, {
        companyId: owner[0].company_id,
        applicationId,
        runId: null,
        eventType: `release_artifact.${status}`,
        aggregateType: "release_artifact",
        aggregateId: artifactId,
        idempotencyKey: request.requestId,
        payload: {
          actorId,
          campaignId: artifact.campaign_id,
          expectedSha256: artifact.sha256,
          observedSha256: attestation.sha256,
          expectedByteSize: Number(artifact.byte_size),
          observedByteSize: attestation.byteSize,
          evidenceIds,
        },
        occurredAt: now,
      });
      return requireArtifact(tx, applicationId, artifactId);
    });
  }
}

export function evaluateReleaseArtifactVerification(input: {
  registered: {
    sha256: string;
    byteSize: number;
    downloadUrl: string;
    ci: unknown;
  };
  attestation: ReleaseArtifactAttestationEvidence;
  testResults: readonly ReleaseTestEvidence[];
}): "verified" | "rejected" {
  const ciCommit = releaseCiCommit(input.registered.ci);
  if (
    input.registered.sha256 !== input.attestation.sha256 ||
    input.registered.byteSize !== input.attestation.byteSize ||
    input.registered.downloadUrl !== input.attestation.artifactUrl ||
    ciCommit === null ||
    ciCommit !== input.attestation.commitSha ||
    input.testResults.some(
      (result) =>
        result.status !== "passed" ||
        result.commitSha !== input.attestation.commitSha,
    )
  ) {
    return "rejected";
  }
  return "verified";
}

function releaseCiCommit(value: unknown): string | null {
  if (
    value !== null &&
    typeof value === "object" &&
    "commitSha" in value &&
    typeof value.commitSha === "string"
  ) {
    return value.commitSha;
  }
  return null;
}

async function requireArtifact(
  sql: Sql,
  applicationId: string,
  artifactId: string,
): Promise<ReleaseArtifact> {
  const rows = await sql<ReleaseArtifactRow[]>`
    SELECT * FROM release_artifacts
     WHERE application_id = ${applicationId} AND id = ${artifactId}
  `;
  if (!rows[0])
    throw new ReleaseArtifactNotFoundError("Release artifact was not found");
  return mapReleaseArtifact(rows[0]);
}

function mapReleaseArtifact(row: ReleaseArtifactRow): ReleaseArtifact {
  return ReleaseArtifactSchema.parse({
    id: row.id,
    applicationId: row.application_id,
    campaignId: row.campaign_id,
    platform: row.platform,
    kind: row.kind,
    version: row.version_name,
    build: row.build_number,
    downloadUrl: row.download_url,
    sha256: row.sha256,
    byteSize: Number(row.byte_size),
    ci: row.ci_provenance,
    status: row.status,
    revision: row.revision,
    verification: row.artifact_evidence_id
      ? {
          artifactEvidenceId: row.artifact_evidence_id,
          testEvidenceIds: row.test_evidence_ids,
          observedSha256: row.observed_sha256,
          observedByteSize: Number(row.observed_byte_size),
          verifiedAt: toIso(row.verified_at),
          verifiedBy: row.verified_by,
        }
      : null,
    createdBy: row.created_by,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  });
}

function toIso(value: Date | string | null): string {
  if (value === null)
    throw new Error("Required release artifact timestamp is missing");
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}
