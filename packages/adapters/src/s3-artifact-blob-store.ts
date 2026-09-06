import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from "@aws-sdk/client-s3";
import type {
  ArtifactBlobGet,
  ArtifactBlobPut,
  ArtifactBlobStore,
} from "@lantern/contracts";

type S3Sender = Pick<S3Client, "send"> & Partial<Pick<S3Client, "destroy">>;

export type S3ArtifactBlobStoreOptions = {
  uri: string;
  endpoint?: string;
  region?: string;
  forcePathStyle?: boolean;
  serverSideEncryption?: "AES256" | "aws:kms";
  kmsKeyId?: string;
  credentials?: {
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken?: string;
  };
  client?: S3Sender;
};

export class ArtifactBlobStoreError extends Error {
  override readonly name = "ArtifactBlobStoreError";
}

export class S3ArtifactBlobStore implements ArtifactBlobStore {
  readonly backend = "s3";
  readonly bucket: string;
  readonly prefix: string;
  private readonly client: S3Sender;
  private readonly encryption: "AES256" | "aws:kms" | undefined;
  private readonly kmsKeyId: string | undefined;

  constructor(options: S3ArtifactBlobStoreOptions) {
    const location = parseS3Uri(options.uri);
    this.bucket = location.bucket;
    this.prefix = location.prefix;
    this.encryption = options.serverSideEncryption;
    this.kmsKeyId = options.kmsKeyId;
    if (this.kmsKeyId && this.encryption !== "aws:kms") {
      throw new ArtifactBlobStoreError(
        "An artifact KMS key requires aws:kms server-side encryption",
      );
    }
    const clientConfig: S3ClientConfig = {
      region: options.region ?? "us-east-1",
      ...(options.endpoint ? { endpoint: options.endpoint } : {}),
      ...(options.forcePathStyle === undefined
        ? {}
        : { forcePathStyle: options.forcePathStyle }),
      ...(options.credentials ? { credentials: options.credentials } : {}),
    };
    this.client = options.client ?? new S3Client(clientConfig);
  }

  async put(input: ArtifactBlobPut): Promise<void> {
    assertApplicationKey(input.applicationId, input.key);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: this.objectKey(input.key),
        Body: input.bytes,
        ContentLength: input.bytes.byteLength,
        ContentType: input.mediaType,
        Metadata: {
          "application-id": input.applicationId,
          sensitivity: input.sensitivity,
          sha256: input.sha256,
        },
        ...(this.encryption ? { ServerSideEncryption: this.encryption } : {}),
        ...(this.kmsKeyId ? { SSEKMSKeyId: this.kmsKeyId } : {}),
      }),
    );
  }

  async get(input: ArtifactBlobGet): Promise<Uint8Array> {
    assertApplicationKey(input.applicationId, input.key);
    const response = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: this.objectKey(input.key),
      }),
    );
    if (
      response.ContentLength !== undefined &&
      response.ContentLength > input.maxBytes
    ) {
      throw new ArtifactBlobStoreError(
        "Artifact object exceeds its read limit",
      );
    }
    if (!response.Body) {
      throw new ArtifactBlobStoreError("Artifact object has no body");
    }
    const bytes = await response.Body.transformToByteArray();
    if (bytes.byteLength > input.maxBytes) {
      throw new ArtifactBlobStoreError(
        "Artifact object exceeds its read limit",
      );
    }
    return bytes;
  }

  close(): void {
    this.client.destroy?.();
  }

  private objectKey(key: string): string {
    return this.prefix ? `${this.prefix}/${key}` : key;
  }
}

export function parseS3Uri(uri: string): { bucket: string; prefix: string } {
  if (/(?:^|\/)(?:\.{1,2}|%2e(?:%2e)?)(?:\/|$)/i.test(uri)) {
    throw new ArtifactBlobStoreError(
      "Artifact storage URI is not safely scoped",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch (error) {
    throw new ArtifactBlobStoreError("Artifact storage URI is invalid", {
      cause: error,
    });
  }
  if (parsed.protocol !== "s3:" || parsed.username || parsed.password) {
    throw new ArtifactBlobStoreError(
      "Artifact storage URI must use s3:// without credentials",
    );
  }
  const bucket = parsed.hostname;
  const prefix = parsed.pathname.replace(/^\/+|\/+$/g, "");
  if (!bucket || parsed.search || parsed.hash || prefix.includes("..")) {
    throw new ArtifactBlobStoreError(
      "Artifact storage URI is not safely scoped",
    );
  }
  return { bucket, prefix };
}

function assertApplicationKey(applicationId: string, key: string): void {
  if (!key.startsWith(`applications/${applicationId}/`) || key.includes("..")) {
    throw new ArtifactBlobStoreError(
      "Artifact object key is outside its application scope",
    );
  }
}
