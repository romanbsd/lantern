# Give OCR bounded, read-only context

OCR's configured provider/model and review limits stay unchanged. These MCP
servers improve retrieval, not review acceptance. Review only trusted repositories:
tool allowlists are not an operating-system sandbox for language servers or plugins.

## Install and verify

Prerequisites: Node, npm/npx, Git, installed `serena` and `codegraph`, the local
Hindsight coding-agent plugin, and Lantern's working codebase-memory daemon.
The installer pins its independent MCP SDK and Context7 versions. Other backends
use the existing machine installations.

Run from Lantern's primary checkout or a linked worktree:

```sh
node scripts/install-ocr-mcp-tools.mjs --check
node scripts/install-ocr-mcp-tools.mjs --prepare
node scripts/check-ocr-mcp-tools.mjs --staged
node scripts/install-ocr-mcp-tools.mjs --apply
node scripts/check-ocr-mcp-tools.mjs
```

`--prepare` installs the runtime without activating its MCP entries. `--apply`
replaces only six owned entries in `~/.opencodereview/config.json`, preserves other
servers and all non-MCP settings, and retains an owner-only
`config.json.before-review-tools-*` backup. Concurrent config changes refuse
overwrite. The runtime lives in `~/.opencodereview/mcp-tools`, not a temporary
worktree. Reapply after changing launcher source.

The checker performs real MCP retrieval, including an independently expected
TypeScript symbol and Context7 documentation lookup. It makes no OCR model calls;
network-backed services retain their own access/cost policies. Its pass does not
prove OCR used a tool during review: inspect OCR's tool-call evidence separately.
Oversized gateway responses use optional cursor pages over a bounded in-memory
snapshot. The checker reconstructs pages only up to its own page and byte limits,
then verifies the original JSON digest. Agents should inspect the first fragment
and narrow evidence queries before continuing; page retrieval does not add review
coverage. OCR's built-in file-read and code-search tools do not pass through this
gateway and are not covered by its response bound.

## Available capabilities

| Server                 | Purpose                                                         | Scope                                                                                                      |
| ---------------------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `review_serena`        | Symbols, references, declarations, implementations, diagnostics | Current checkout; six read operations. No editing, shell, project switching or memory writes.              |
| `review_codegraph`     | Complementary source/call context                               | Current checkout, forced `projectPath`, at most ten files; installed server exposes `codegraph_explore`.   |
| `review_docs`          | Resolve and query dependency documentation                      | Context7; returned material is external evidence.                                                          |
| `review_memory`        | Search, list and read knowledge pages                           | Canonical Lantern Hindsight bank; same Git identity only. No reflection, capture, retention or page edits. |
| `lantern_graph`        | Index status, coverage, search, trace, snippets, outline        | Lantern canonical index, same Git common directory only. No indexing/deletion.                             |
| `lantern_dependencies` | Bounded installed-source retrieval                              | Existing Lantern dependency allowlist, same Git common directory only.                                     |

OCR starts MCP children in the reviewed repository. Git root/common-directory
identity scopes all six gateways: linked worktrees qualify, an unrelated repository
named `lantern` does not. For foreign reviews all six gateways advertise no
tools and reject direct calls without starting their backends. OCR lacks native
repository filters, so lightweight gateways remain globally registered but inert
outside Lantern. Hindsight resolves from the canonical Lantern checkout: project-name
bank naming alone would not isolate an unrelated same-name repository.

Serena, CodeGraph and Context7 are also Lantern-only in this installed toolset.
Their general usefulness does not enable them globally: unrelated reviews receive
no schemas, retrieval results or backend startup from these gateways. Reusing
Hindsight in another project requires a separate explicit integration whose
repository context and memory bank belong to that project; do not repoint the
Lantern memory gateway or share its bank.

Serena and CodeGraph analyze the reviewed checkout. Lantern's canonical graph,
installed dependencies and Hindsight history may differ from a worktree: verify
current source and coverage. Explicit path parameters reject parent, Git-internal,
environment-file and symlink escapes. This is not a comprehensive secret scanner
for searches or transitive language-server reads. No business mutation, database
write, browser session, application API or deployment tool is exposed.

## Serena isolation and failures

OCR keeps a separate Serena home/cache per real checkout under
`~/.opencodereview/serena/repositories`, leaving project `.serena` files alone.
Serena infers the primary language; optional secondary-language prompts are
declined. No active language server means no advertised Serena capabilities.
Multi-language projects may need secondary servers configured in this OCR-only
cache. Starting TypeScript does not prove complete cross-package references.

The generated config requires `trusted_project_path_patterns: []`, disabling
trusted project activation commands. Do not loosen it to resolve startup issues.
These tools still run as your user and write their own analysis caches.

Missing binaries, closed graph sockets, failed queries and incomplete tool lists
are not successful review evidence. Backend semantic failures become protocol
errors; cancellation is forwarded and owned clients close on connection/startup
failure. The gateway never restarts the shared graph daemon. Smoke-test before
paid OCR; keep stderr private because backends may emit local paths/context.

Remove an optional server entry to disable it; reapplying restores all six.
Before restoring a saved config backup, compare it with current settings so newer
unrelated changes are not lost.

## Review context packets

The portable review wrapper records a deterministic packet derived from the exact
resolved Git range: changed paths, hunk line locations, declared-name candidates,
related tracked tests and bounded lexical references. These are discovery hints,
not verified callers or evidence that a test ran. Large or unsafe paths are
reported in omission counts; packet generation does not read untracked files,
environment files, ignored build output or symlink targets. A compact packet
summary joins the user brief within the existing 8,000-character context cap.
The full packet, range and digest stay in the owner-only report and are reused on
native resume and grouped recovery. New packet-bearing reports validate that
metadata before review evidence can be accepted; legacy packet-free reports keep
their original behavior.
