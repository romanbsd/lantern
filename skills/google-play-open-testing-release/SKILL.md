---
name: google-play-open-testing-release
description: Build, verify, and submit a signed Flutter Android App Bundle with user-facing release notes to a Google Play open-testing track through the Google Play MCP. Use only when the user explicitly requests an Android open-testing release.
---

# Google Play open-testing release

Release a Flutter AAB through the native Google Play MCP tools. Uploading and
committing are external mutations: inspecting release status or invoking this
skill does not authorize them.

When working on Lantern itself, treat this skill as a reviewed procedure, not a
second control plane. Lantern's application service remains authoritative for
scope, artifact identity, policy, approval, idempotency, reconciliation, and
evidence. Do not bypass Lantern with direct MCP calls in production.

## Preflight

- Confirm the exact checkout, branch, worktree state, package name, Flutter
  version, signing configuration, and intended open-testing track.
- Inspect existing release automation and preserve unrelated changes.
- Query Play before editing. A version code is globally unique within an
  application and cannot be reused. Compare the proposed code with all existing
  bundles; stop for a newly approved code if it conflicts.
- Keep credentials outside the repository and never print their contents.
- Require genuine release signing. Never publish an artifact that silently
  falls back to debug signing.

## MCP media upload boundary

The registered Google Play MCP may read only the intended build-output
directory. Prefer repository-scoped Codex configuration:

```toml
[mcp_servers.google-play.env]
MCP_FACTORY_MEDIA_ROOT = "build/app/outputs/bundle/release"
MCP_FACTORY_TIMEOUT = "120"
```

Keep executable and credential configuration user-scoped. Large bundle uploads
need the two-minute timeout. Restart the Codex/MCP session after changing MCP
environment configuration. Use `edits_bundles_upload`; do not create an ad-hoc
MCP client.

## Build and release notes

1. Apply the approved version value in `pubspec.yaml`.
2. Resolve dependencies and confirm that no unintended tracked files changed.
3. Commit only the intended release and configuration changes.
4. Run `flutter build appbundle --release`.
5. Record the AAB byte size and SHA-256. Treat warnings separately from build
   failures.
6. Derive concise, user-facing release notes from changes since the previous
   published version. Exclude internal tooling, infrastructure, and commit
   jargon; verify that every claim describes shipped behavior.

## Play edit transaction

1. Create an edit with `edits_insert`.
2. Read the target track and list existing bundles inside that edit.
3. Upload the AAB with `edits_bundles_upload`, using a path relative to
   `MCP_FACTORY_MEDIA_ROOT` and `application/octet-stream`.
4. Require the returned version code and independently retained SHA-256 to match
   the approved local artifact.
5. Update the open-testing track with the new version code, `completed` status,
   and localized release notes. Preserve existing releases only when the
   approved release plan requires it.
6. Read the track back and require the version, status, and release-note text to
   match before validation.
7. Run `edits_validate`.
8. Commit with `changesInReviewBehavior=ERROR_IF_IN_REVIEW` unless the user
   explicitly authorizes replacing changes already in review; that separate
   intent maps to `CANCEL_IN_REVIEW_AND_SUBMIT`.
9. Verify the committed release through a fresh read-only query. If exact
   release-note verification requires an edit, open a temporary edit, read the
   track, and delete that untouched edit.

If an upload response is ambiguous, list bundles in the same edit before
retrying because the server may have accepted the artifact. On failure, delete
only the new uncommitted edit created by this workflow.

Report `IN_REVIEW` as submitted but not yet available to testers. Never claim
publication until a later query reports the published lifecycle state.
