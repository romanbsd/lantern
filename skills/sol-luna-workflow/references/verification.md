# Verification and handoff receipts

The helpers run declared local checks and verify an existing independent delegate
proof. They do not invoke a model, change global toolchain settings, merge,
publish, delete worktrees or declare the project's delivery complete.

## Apple native preflight

Read the last accepted run's toolchain receipt and verify the intended toolchain
before building. Keep host paths and version diagnostics in private run evidence.
A project-owned spec is:

```json
{
  "taskId": "42",
  "developerDir": "/absolute/path/to/Xcode.app/Contents/Developer",
  "expectedXcodeMajor": 27,
  "deviceId": "00000000-0000-4000-8000-000000000000"
}
```

Omit `deviceId` for macOS. The helper checks the process-selected Xcode major and
that exact booted simulator when requested. It records readiness;
`nativeTestsPassed` stays false. Use the same `DEVELOPER_DIR` for the actual drive.

```sh
node "$workflow_skill/scripts/verification.mjs" apple-preflight \
  "$PWD/workflow.project.json" "$PWD/.sol-luna/apple-spec.json"
```

If compilation makes no progress, inspect the owned process and logs before
retrying. Do not stop unrelated builds or change global `xcode-select`. Retain
failed attempts, actual exit status and the successful toolchain receipt.

## One resumable check and review command

The artifact directory from `profile.paths.artifactsDir` must be Git-ignored.
Use an absolute profile and spec path, from the profile's repository root:

```json
{
  "taskId": "42",
  "inputs": ["/absolute/project/.env.test"],
  "flutterCheckIndex": 0
}
```

`inputs` declares files used by checks but excluded from source. The profile,
root `.env` when present, source, runtime, command recipes and process environment
are fingerprinted. Receipts contain hashes rather than environment contents.
Choose check recipes that do not print credentials or private payloads.

```sh
node "$workflow_skill/scripts/verification.mjs" verify \
  "$PWD/workflow.project.json" "$PWD/.sol-luna/handoff-spec.json"
```

When configured, `checks.handoff` is the bounded pre-review recipe; otherwise
the helper uses `checks.acceptance` for backward compatibility. Both recipes
are validated as nonempty bounded command lists, and unknown check keys are
rejected. The selected recipe name and commands are bound into check-cache and
handoff receipts. Legacy check receipts without this binding are not reusable.
The command runs the selected recipe sequentially, stops at failure and records
absolute log paths, exit codes, timings and hashes. Successful checks are reused
only when their inputs and retained logs match. Source changes during checks
invalidate the receipt. A commit with identical source can reuse checks. Each
scoped invocation preserves a handoff receipt, including typed evidence/review
failures. Invalid profile/scope or an unwritable artifact directory fails before
a receipt can be created. The cache pointer references an immutable `checks.json`
and exact `check-N.log` regular files in its original task-owned run directory;
receipt, recipe, path and hash mismatches force checks to run again. Retain that
original checks bundle when a later handoff reuses it.

With checks complete it reports `review_required`. Prepare the official frozen
delegate request and dispatch an independent reviewer using the user's authorized
model/lane. Add the completed proof to the same spec and rerun:

```json
{
  "taskId": "42",
  "review": {
    "base": "<full-base-commit>",
    "head": "<full-current-commit>",
    "reportPath": "/absolute/path/to/delegate-aggregate.json",
    "authorizationPath": "/absolute/path/to/authorization.json"
  }
}
```

The command uses the official OpenCodeReview delegate verifier against the exact
current source and range. Errors fail closed with a typed failure receipt.
Malformed Flutter evidence invalidates check reuse; a review-only failure can
reuse otherwise valid checks after its proof is repaired. Success is
`verified_for_handoff`, with `acceptance:false`. Keep input/test-report fields
when adding `review`.

`flutterCheckIndex` is the zero-based acceptance check running Flutter with
`--reporter json`. Counts come from its captured, source-bound log; the receipt
records the absolute report path and hash. Hidden loader/setup events
are excluded; zero, skipped, failed, incomplete, duplicate or concatenated runs
are rejected. A native build/preflight is not a passing native test.

## Integration exit

Use the generated receipt as the worker handoff: exact SHA, source fingerprint,
commands, actual outcomes and absolute artifact paths. Before cleanup, archive
the receipt, raw request/review evidence and native manifests/logs outside the
worktree. Verify accepted ancestry and clean worktree state, then remove only
owned merged branches/worktrees. Follow the project's integration/closure command
when present. The handoff helper cannot substitute for these observable exits.
