# Read installed dependency context during OCR

This tool does **not** close W02e or waive review failures. It gives OCR a safe
way to obtain the installed dependency context that Git-backed `file_read`
cannot retrieve. Reviewer compliance and clean terminal coverage must still be
verified in the actual review report.

## Configure and use

```sh
node scripts/configure-development-tools.mjs --check
node scripts/configure-development-tools.mjs --apply
node_modules/.bin/vitest run scripts/test/development-dependency-mcp.test.ts
```

The existing configuration utility registers the local stdio server under
`lantern_dependencies`, with exactly one tool, `lantern_read_dependency_source`.
It preserves configured provider/model, credentials and unrelated MCP servers;
changes are backed up with owner-only permissions. Configuration is global to
OCR, but this tool always reads Lantern's installed dependencies, not whichever
repository a separate OCR invocation happens to review. Treat that distinction
as provenance, never proof of another checkout's dependency version.

Example tool arguments:

```json
{
  "packageName": "@workflow/world-postgres",
  "path": "dist/index.js",
  "startLine": 1,
  "endLine": 100
}
```

Only `@workflow/world` and `@workflow/world-postgres`, both version `5.0.3`, are
allowlisted. Reads resolve the actual installation used by `@lantern/eve-world`,
including installed patches. Package identity/version must match. Adding a
dependency or changing versions requires a reviewed allowlist change, not an
environment override.

Each response includes package name, installed version, package-relative path,
SHA-256 of the entire file, exact line bounds, total lines and `hasMore`. It is
labelled untrusted installed-dependency context, **not reviewed Git source**.
Use tracked lockfiles/manifests/patches to verify how that installation relates
to the committed target. Keep dependencies stable during a review; there is no
installation-to-commit certificate or hostile-local-filesystem isolation here.

## Refusals and limits

- Only `package.json` and `dist/` JavaScript or declaration files are readable.
  Maps, arbitrary JSON, hidden paths, nested `node_modules`, traversal and
  backslashes are refused.
- Canonical module/package/file paths must stay within this checkout's modules
  and selected package. Symlink escapes and mismatched manifest identity refuse.
- Files must be regular, at most 1 MiB, and unchanged during the bounded read.
  No-follow/nonblocking opens refuse special files without waiting for a writer.
- A request selects 1–200 consecutive lines, at most 24,000 UTF-8 bytes. Oversized
  windows refuse rather than silently truncating; request fewer lines.
- Refusals are explicit MCP errors with a sanitized message. No absolute paths,
  credentials, arbitrary commands, network fetches or filesystem writes are
  exposed by the tool. Like every tool error, a refusal is not clean acceptance.

Refusals also emit `development.dependency_source.refused` JSON diagnostics on
stderr, never protocol stdout. Stable reason codes distinguish invalid arguments,
identity drift, path/window/file refusals and filesystem failures. Raw errors,
paths and source content are not logged. A terminal newline does not invent an
extra source line; empty files refuse a line request explicitly.

The FIFO regression uses the OS-provided POSIX `mkfifo` command on native Linux
or macOS. Root-workspace Knip configuration declares it as an external test
binary; no application dependency or unused-package check is disabled.

Review wrappers direct Workflow dependency reads to this tool. They still require
exact committed coverage, terminal completion, zero findings and zero failed
tools. The [upstream OCR MCP documentation](https://github.com/alibaba/open-code-review/blob/main/pages/src/content/docs/en/mcp.md)
describes registration and allowlists; supplying a tool does not guarantee that
the reviewer will use it.

## Resume W02e after this tooling change

W02e's old incomplete reports remain incomplete. Do not mutate or relabel them.
Review the current fixed range with the new context tool, inspect corrections and
excluded tests/docs, then run serialized build/PostgreSQL/quality acceptance.
If the reviewer repeats the same failed Git dependency read, stop and report it;
do not silently waive tool failures or repeat a zero-progress loop.

## Accepted D11 evidence — 2026-10-13

Accepted source: `c5e7ae6`. Implementation `6a097db`; verified corrections
`aa0d5de`, `e35b16b` and `c5e7ae6`. This accepts the tooling slice, **not W02e**.

The original review required one unchanged timeout resume; its completed report
covered all four selected source files with no failed tools. OCR made two
successful `lantern_read_dependency_source` calls. Findings about a duplicated
allowlist, terminal-newline accounting, safe diagnostics and readability were
fixed. The suggestion to share runtime log identifiers with test expectations
was rejected: those expectations intentionally check the emitted schema
independently; each identifier occurs once in runtime emission.

Private review chain:

- Completed original: `.lantern-dev/review-2398bc3e-c8ef-4e55-af2b-ccc1d23bd8be/report.json`.
- Clean source correction: `.lantern-dev/review-64361089-328e-472e-a363-10c7401f8a44/report.json`.
- Clean Knip correction: `.lantern-dev/review-27ffec1b-20d8-4d1a-8a28-c722af480ad6/report.json`.

Final serialized certificate:
`.lantern-dev/validation-suite-a50d71ec-5c60-4a85-a13c-eaefad1a4ec7/report.json`
records `acceptance: true`: build passed; all 519 PostgreSQL tests across 76 suites
passed; quality passed 4,085 unit tests (99 explicitly skipped) and 23 VCR tests.
Coverage: statements 86.84%, branches 80.89%, functions 85.31%, lines 88.04%.
Build/PostgreSQL/quality took about 74/109/231 seconds. The previous run was not
accepted because Knip required the OS FIFO binary declaration; the final run
links that failure and executes every gate again rather than reusing phases.

Process lesson: after adding an external executable to a test, run workspace
Knip as well as lint before OCR. Passing lint alone does not declare a binary.
No provider/model overrides, review waivers, production world enablement or live
service certification were introduced. Delivery wave remains 1/8; live gates 0/6.
