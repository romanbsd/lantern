export type ArtifactSensitivity =
  "public" | "internal" | "confidential" | "restricted";

export type ArtifactBlobPut = {
  applicationId: string;
  key: string;
  bytes: Uint8Array;
  mediaType: string;
  sha256: string;
  sensitivity: ArtifactSensitivity;
};

export type ArtifactBlobGet = {
  applicationId: string;
  key: string;
  maxBytes: number;
  sha256: string;
};

/** Byte backend only. PostgreSQL remains authoritative for artifact metadata. */
export interface ArtifactBlobStore {
  readonly backend: string;
  put(input: ArtifactBlobPut): Promise<void>;
  get(input: ArtifactBlobGet): Promise<Uint8Array>;
}
