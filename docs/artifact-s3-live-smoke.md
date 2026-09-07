# S3-compatible artifact live smoke test

Status: executable smoke path implemented; no credentialed Garage/S3 result is
recorded yet.

This verifies the same `S3ArtifactBlobStore` used by Lantern workers. It writes
a deterministic 768 KiB object—larger than PostgreSQL's 512 KiB inline
ceiling—under one application's content-addressed prefix, reads it back twice,
and independently compares length, SHA-256, and bytes. It also requires a
missing object to return a real not-found error and confirms a foreign
application cannot use the key.

The second write uses the same key and bytes, so repeated smoke tests exercise
idempotent replacement without accumulating objects. The bucket should still
have a lifecycle policy for abandoned production uploads.

## Run

Build first, then use the worker's actual bucket configuration and a real
application UUID:

```bash
pnpm build

LANTERN_ARTIFACT_SMOKE_APPLICATION_ID=11111111-1111-4111-8111-111111111111 \
LANTERN_ARTIFACT_S3_URI=s3://lantern-artifacts/production \
LANTERN_ARTIFACT_S3_ENDPOINT=https://s3.example.com \
LANTERN_ARTIFACT_S3_REGION=us-east-1 \
LANTERN_ARTIFACT_S3_FORCE_PATH_STYLE=true \
LANTERN_ARTIFACT_S3_SERVER_SIDE_ENCRYPTION=AES256 \
AWS_ACCESS_KEY_ID_FILE=/etc/lantern/credentials/artifact-access-key \
AWS_SECRET_ACCESS_KEY_FILE=/etc/lantern/credentials/artifact-secret-key \
pnpm smoke:artifact-s3
```

`AWS_SESSION_TOKEN` and every credential also support the corresponding
`_FILE` form. Direct and `_FILE` values for the same secret are rejected.
Omit explicit credentials only when the standard AWS credential chain is
intentionally configured.

Optional controls:

- `LANTERN_ARTIFACT_SMOKE_BYTES` defaults to `786432` and must exceed `524288`.
- `LANTERN_MAX_OBJECT_ARTIFACT_BYTES` defaults to `67108864` and caps the smoke
  payload.
- `LANTERN_ARTIFACT_S3_KMS_KEY_ID` requires
  `LANTERN_ARTIFACT_S3_SERVER_SIDE_ENCRYPTION=aws:kms`.

The JSON report contains the bucket, prefix, application ID, object key, byte
size, digest, and passed checks. It never prints endpoints or credentials.
Save it with deployment evidence, but upgrade M04-S05 to `real-service tested`
only after the command succeeds against the selected production-equivalent
bucket. This smoke test proves the byte backend; PostgreSQL integration remains
covered by the measurement-store real-database suite.
