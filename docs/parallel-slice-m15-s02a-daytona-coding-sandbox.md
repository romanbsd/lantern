# Parallel implementation plan: M15-S02a Daytona coding sandbox

Status: **implemented and tested locally with unit and PostgreSQL tests only**.
The Daytona adapter is tested against a mocked SDK and a **synthetic** HTTP
replay: a hand-authored capture of `@daytona/sdk` 0.217.0 talking to a local
fake server. Nobody has recorded or run it against the real Daytona API. No
Daytona canary, deployed worker run or operator exercise has been performed.

## Outcome

An authorized coding-job request becomes a durable, application-scoped job.
The worker runs it in a Daytona sandbox against an exact repository commit. It
produces immutable transcript, patch and manifest artifacts, then deletes the
sandbox. **This slice produces a reviewable patch artifact only.** It never
pushes a branch, opens a pull request, merges, publishes, releases, or alters
an external repository. The manifest records `pushed: false`.

Production path:

```text
OperatorCommandService coding_sandbox.job.create
  → CodingSandboxJobService (scope, active app, binding, policy, admission)
  → coding_sandbox_jobs (queued, idempotent per requestId)
  → worker CodingSandboxRuntime (lease + heartbeat)
      provisioning → Daytona create (labels, resources, TTL, bootstrap network)
      cloning      → clone exact commit, remove origin, branch lantern/job/<id>
      running      → switch to policy network, bounded commands
      collecting   → hardened git diff, deterministic change validation
  → ArtifactBlobStore transcript/patch/manifest + coding_sandbox_artifacts
  → Daytona delete (verified) → completed | failed | cancelled
```

## Ownership

| Layer         | Module                                                                            |
| ------------- | --------------------------------------------------------------------------------- |
| Contracts     | `packages/contracts/src/coding-sandbox.ts`, `operator.ts`                         |
| Deterministic | `packages/core/src/coding-sandbox.ts`                                             |
| Store         | `packages/db/src/coding-sandbox-store.ts`, migration `0058`                       |
| Adapter       | `packages/adapters/src/daytona-coding-sandbox.ts`                                 |
| Service       | `packages/server/src/coding-sandbox-job-service.ts`                               |
| Worker        | `packages/agent-runtime/src/coding-sandbox-runtime.ts`                            |
| Read API      | `GET /api/applications/:applicationId/coding-sandbox/{policies,jobs,jobs/:jobId}` |

Commands:

| Command                        | Service method                         |
| ------------------------------ | -------------------------------------- |
| `coding_sandbox.policy.create` | `CodingSandboxJobService.createPolicy` |
| `coding_sandbox.job.create`    | `CodingSandboxJobService.createJob`    |
| `coding_sandbox.job.cancel`    | `CodingSandboxJobService.cancelJob`    |

## Trust boundaries and roles

- **Lantern service**: validates, admits, persists and audits. It is the only
  entry point. Callers supply only the strict request schema. Provider config,
  URLs, env maps, volumes, host paths, network settings and branch names are
  rejected by the schema. The server or worker derives them.
- **Worker**: the only component holding the Daytona API key (from
  `LANTERN_DAYTONA_API_KEY` or `_FILE`) and the repository token (from the
  GitHub connection's `secretRef`). Eve may later call the capability through
  Lantern, but it never receives the Daytona key and cannot bypass the service.
- **Sandbox**: untrusted. Repository content, command output and the objective
  are data, never instructions. Output is redacted before it is persisted.
- **Roles**: `planner`, `implementer`, `reviewer`. Only roles in the policy's
  `mutationRoles` may produce a patch. Any change from a read-only role rejects
  the job (`read_only_role_mutated`).

## Deterministic policy

Policies are immutable per `(application, binding, revision)`. A reused
revision replays only when its digest is identical. Jobs pin
`policyRevision + policySha256`. Admission runs at creation and again at
execution, because bindings or policy may have changed. It checks the
following:

- binding scope and enabled state
- exact 40-hex base commit and allowed base branch
- policy digest
- command count and timeouts
- dependency-install permission
- network domains (the policy's allowlist, or blocked)
- forbidden command patterns: container runtimes, sockets, privilege
  escalation, host namespaces, remote shells, `git push`/`git remote`/`gh pr`,
  credential helpers, environment dumps

Command patterns are **defense in depth, not the isolation boundary**. The
real boundaries are Daytona isolation, the removed git remote, the enforced
network and a token that never enters the sandbox environment.

Change validation checks:

- changed-file count, patch bytes and per-file bytes
- allowed and forbidden path globs
- paths that are always forbidden: `.git/`, `.env*`, private keys, credential
  files
- repository escapes and git-quoted paths
- agreement between the patch and changed-file list. Symlink changes are flagged as warnings

## Lifecycle

`queued → provisioning → cloning → running → collecting → completed`, with
`failed`, `cancelled` and `reconciling` side exits. The database enforces
legal transitions and terminal shape. Every transition appends a
`coding_sandbox_job_events` row.

- **Lease**: `claimQueued`/`claimReconciling` take a lease. Heartbeats extend
  it and return `cancel_requested` or `kill_switch`. The kill switch fires
  when the application is inactive or external actions are disabled.
- **Ambiguous create**: the job moves to reconciling. Reconcile finds the
  sandbox by the `lantern.job`/`lantern.application` labels and deletes it. It
  never creates a second sandbox.
- **Ambiguous command**: the command is recorded `ambiguous` and the job goes
  to reconciling. **It is never rerun.** An expired lease also marks running
  commands ambiguous.
- **Cancel**: sets `cancel_requested_at`. The worker stops at the next
  heartbeat or command boundary, uploads the transcript collected so far and
  deletes the sandbox. A queued job is cancelled without a sandbox.
- **Cleanup failure**: the job moves to reconciling with
  `cleanupStatus: failed` and its intended terminal state in
  `reconcileTarget`. A **critical** operational alert is raised. A later worker
  pass retries the verified delete and settles the job. Retries back off
  exponentially to at most hourly and never stop.
- **Policy pin**: a composite foreign key ties each job's policy id, binding,
  revision and digest to one policy row. A trigger freezes every admission
  fact on the job row.

## Network and secret policy

- Sandboxes are created private: `public: false`, no volumes, `envVars: {}`,
  ephemeral, auto-delete at stop, with a TTL. The worker verifies the observed
  state after create and fails closed on any mismatch.
- The **bootstrap network** allows only `github.com`, and only for the clone.
  The worker then applies the policy network (blocked or allowlist) and checks
  that Daytona reports it before any requested command runs.
- The repository token is passed only as SDK clone credentials. It never
  appears in command text, command env, transcript, artifacts, logs or
  PostgreSQL. Tests assert this for every artifact, row, log line and alert.
  After the clone, `origin` is removed and `.git/config` is checked for the
  token.
- Command env is exactly `CI=true`, `GIT_TERMINAL_PROMPT=0`, `LANG=C.UTF-8`.
- Redaction removes known secret values exactly, plus prefixed token
  patterns. It cannot recognize an unprefixed random secret.

## Artifact layout

```text
applications/<applicationId>/coding-jobs/<jobId>/transcript.jsonl  confidential
applications/<applicationId>/coding-jobs/<jobId>/changes.patch     confidential (patch_ready only)
applications/<applicationId>/coding-jobs/<jobId>/manifest.json     internal
```

The manifest (`CodingSandboxManifestSchema`) records:

- job, application, repository identity and base commit
- branch name and policy digest
- per-command digests and outcomes
- changed files and findings
- artifact keys, SHA-256 and sizes
- `pushed: false`

Rows in `coding_sandbox_artifacts` hold the same digests.

## Validation

- Contracts/core: schema strictness, admission and change-validation fixtures,
  including an injected-instruction security fixture.
- Store: 11 real-PostgreSQL tests (idempotency, leases, transitions, cancel,
  recovery).
- Adapter: 15 mocked-SDK tests, plus a nock.back replay that runs offline
  without a key.
- Worker: 20 runtime tests with a fake provider. They cover each lifecycle
  and failure path above, prompt injection, redaction and token leaks.
- Service: 11 tests (scope, admission refusals, schema rejection of
  caller-supplied provider fields, replay/conflict, cancel, command bus
  routing, HTTP mapping).
- End-to-end: 4 real-PostgreSQL tests of service → store → worker runtime,
  using a fake provider.

## Honest capability status

**Tested only.** None of the following have been proved:

- The replay proves the adapter drives the pinned SDK's HTTP calls. It is not
  current evidence of the provider's behavior.
- No real Daytona sandbox has run a job.
- A successful future canary would still not prove the sandbox secure in
  production.

## SDK version and API assumptions

- `@daytona/sdk` **0.217.0**, pinned exactly. The obsolete `@daytonaio/sdk`
  is not used.
- The adapter is exported only as `@lantern/adapters/daytona`, not from the
  package root, so Eve and other bundles never include the SDK.
- `create` accepts `labels`, `ephemeral`, `autoDeleteInterval: 0`,
  `autoStopInterval`, `networkBlockAll` / `domainAllowList`, `public` and
  `volumes`. Resources apply only to image-based sandboxes; snapshots carry
  their own.
- `list({labels})` omits network and volume fields, so the adapter refreshes
  each result.
- The daemon enforces `executeCommand` timeouts and kills the process before
  replying. This is assumed, not verified against a real sandbox.
- `downloadFile` buffers the whole file. The collection script therefore
  truncates each output to its limit plus one byte inside the sandbox, so
  downloads stay bounded and oversize is still detected.
- `delete(sandbox, 120, true)` waits for deletion. The worker then confirms it
  with `get`. The lease minimum (180 s) exceeds this wait.

## Follow-ons

- Record a real replay (`pnpm record:daytona`) and run a credentialed canary.
- Add a `coding-sandbox doctor` that lists label-matched sandboxes with no
  live job. Until then, see the operations runbook.
- Stream the transcript to durable storage, so a lost lease keeps partial
  output.
- Add Eve invocation through the service, reviewer/planner orchestration, and
  PR creation behind exact approval.
