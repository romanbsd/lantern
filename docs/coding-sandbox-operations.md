# Coding sandbox operations

Daytona jobs return a patch for review. Treat sandbox support as test-stage.
Verify isolation and cleanup with a disposable account before relying on it.

## Enable the worker capability

The worker refuses the capability and logs `coding_sandbox.runtime_disabled`
with the missing items unless all of the following are configured:

| Setting                                    | Purpose                                        |
| ------------------------------------------ | ---------------------------------------------- |
| `LANTERN_DAYTONA_API_KEY` (or `_FILE`)     | Secret. Worker environment only.               |
| `LANTERN_DAYTONA_SNAPSHOT` **or** `_IMAGE` | Exactly one; both set fails worker startup.    |
| `LANTERN_ARTIFACT_S3_URI`                  | Artifact storage for transcript/patch/manifest |

The following settings are optional:

- `LANTERN_DAYTONA_API_URL` and `LANTERN_DAYTONA_TARGET`
- `LANTERN_CODING_SANDBOX_POLL_MS` (default 5000)
- `LANTERN_CODING_SANDBOX_LEASE_MS` (default 300000, minimum 180000)
- `LANTERN_CODING_SANDBOX_HEARTBEAT_MS` (default 10000)

Never put the Daytona key in PostgreSQL, Payload, job requests, generated
config, Eve environments or `.env.example`. The API server does not need it.

The GitHub connection bound to the repository must:

- belong to the application
- match the binding's repository identity
- be enabled
- grant capability `coding_sandbox.job.execute` and scope `repo:read`
- have a `secretRef` to a worker env var that holds a short-lived
  installation token

## Submit, observe, cancel

1. `coding_sandbox.policy.create` with an explicit `revision`. To change a
   policy, create a new revision. Revisions are immutable.
2. `coding_sandbox.job.create` with a new `requestId`, the exact 40-hex
   `baseCommitSha`, and the policy revision plus digest. Keep the `requestId`
   when retrying an ambiguous submission. Admission refusals return 409 with
   `findings`.
3. Observe the job with
   `GET /api/applications/<app>/coding-sandbox/jobs/<jobId>`. The response
   includes events, command results and artifact digests.
4. `coding_sandbox.job.cancel` with a reason. Cancellation keeps the
   transcript and deletes the sandbox.

The application kill switch stops running jobs at the next heartbeat. It
triggers when the application is not `active` or external actions are
disabled.

## Reconciling jobs and cleanup alerts

A job in `reconciling` has one of two causes:

- a provider call with an unknown outcome
- a failed sandbox delete, which raises a **critical**
  `coding_sandbox.cleanup_failed` alert

Any worker picks the job up once its lease expires. Retries back off
exponentially, to at most once an hour, and never give up. It finds the sandbox by
ID or by the `lantern.job=<jobId>` label, deletes it, confirms it is gone,
then settles the job at `reconcileTarget`. The worker never reruns commands.

If an alert persists:

1. List the sandboxes labelled `lantern.job=<jobId>` in the Daytona dashboard
   or CLI.
2. Delete them manually.
3. Leave the job alone. The next reconcile pass sees no sandbox and settles
   the job.

Do not edit job rows by hand.

A dedicated `coding-sandbox doctor` command is a follow-on. Until it exists,
periodically compare Daytona sandboxes labelled `lantern.application` against
jobs that are not terminal.

## Credential rotation

- **Daytona key**:
  1. Create the new key in Daytona.
  2. Update the worker secret file.
  3. Restart the worker. Jobs in flight lose their lease and are reconciled by
     label.
  4. Revoke the old key.
- **GitHub token**: tokens are resolved per job and are never persisted.
  Update the env var named by the connection's `secretRef`, then restart the
  worker.

## SDK compatibility

Daytona Cloud uses the 2.x SDK through its `.v0` compatibility client. The
existing snapshot, network, timeout and cleanup contracts still apply.
Configure a custom host with `LANTERN_DAYTONA_API_URL`. Lantern routes that
credential to the 0.244 client because the 2.x constructor rejects custom
API URLs. A failed custom request never falls back to Cloud. Keep
`DAYTONA_V0_API_URL` unset. The adapter rejects that separate SDK override
when using Cloud.

## Refresh the Daytona replay

The replay committed in `packages/adapters/test/recordings/` is **synthetic**
(see its `.provenance.json`). To replace it with a real recording, run:

```bash
LANTERN_DAYTONA_API_KEY=... pnpm record:daytona
```

The recording creates and deletes one small sandbox. Review the sanitized JSON
before committing it. It must contain no key, no token and no account
identifiers.
