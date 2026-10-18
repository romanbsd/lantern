# Recover and verify the coding graph

D07 restores the existing graph rather than adding another memory database or
symbol server. The graph remains advisory; source and tests establish behavior.
Never change application-owned Mnemon state to repair coding-agent retrieval.

## Require a fresh OCR connection before review

OCR already has a `lantern_graph` MCP entry backed by
`scripts/development-graph-mcp.mjs`. It exposes only the six read-only graph
tools, bound to Lantern. Do not add an unrestricted duplicate graph server.

```sh
node scripts/configure-development-tools.mjs --check
node scripts/development-graph-readiness.mjs
```

The readiness command reads OCR's actual global configuration and opens a fresh
connection using that command, arguments and environment. It checks initialization,
the tool allowlist and all six read-only operations: project status, a known
symbol, its caller trace, its source snippet, file outline and path coverage.
Backend initialization has a bounded 15-second deadline and the enclosing bridge
connection allows 20 seconds. A measured fresh backend on October 18 needed 10.3
seconds to initialize successfully, exceeding the former five-second startup
limit. After initialization, requests keep five-second deadlines and a fresh
shared 15-second abort deadline; transport cleanup has its own five-second
deadline. Slow startup cannot consume the query budget. Cleanup failures are logged
without replacing a primary failure; a cleanup failure after successful queries
still refuses readiness.
The bridge also bounds backend startup and closes its child if initialization
fails. Configuration uses `node` on PATH, not a versioned Homebrew Cellar path.

Both `review-slice.sh` and `development-review-groups.mjs` use the shared readiness
and startup-log guards before paid review, including a resumed review.
An unavailable graph refuses dispatch. A preview alone is still allowed. If OCR
reports graph startup failure after preflight, the wrapper refuses a clean result
even when OCR's native manifest says complete. Provider, model and review limits
are unchanged. Logs and graph access do not prove that a reviewer actually used
the tools or that token consumption improved.

`ready` means the configured bridge can retrieve useful structure now. It is not
freshness certification for the reviewed range: continue checking every relied-on
path and reading any stale or incomplete ranges as described below.

### Recover a missing daemon socket

On October 16, existing coding connections worked while fresh OCR connections
timed out. The shared daemon held established Unix connections but its named
socket was absent from the filesystem. A fresh CLI reported that an active daemon
could not accept the client within 30 seconds; `daemon status` misleadingly said
not running. The process was alive, so deleting locks or starting competitors was
not a safe remedy. The cause of the socket removal was not established.

Inspect process identity, named socket existence and daemon logs. Do not infer a
healthy fresh connection from an existing client's success. If the shared daemon
must restart, obtain approval before interrupting other clients, gracefully stop
only the verified daemon PID, then use:

```sh
codebase-memory-mcp daemon start
codebase-memory-mcp daemon status
node scripts/development-graph-readiness.mjs
```

Do not delete indexes, lock files or credential directories, weaken permissions,
or automatically kill shared clients in a preflight. Existing sessions may need
to reconnect. The approved restart restored fresh connections; three independent
readiness runs completed in approximately 2.1–2.7 seconds. This is local retrieval
evidence, not a token-savings benchmark or an upstream permanent socket repair.

## Recover without terminating shared clients

The October 3 stale index and earlier coordination refusal were historical
blockers. On October 10, `codebase-memory-mcp 0.11.0` completed a normal refresh
of canonical Lantern at `fb242d8`: 16,988 nodes and 68,393 edges. No client was
killed, no configuration or provider/model was replaced, and no index was deleted.

```sh
codebase-memory-mcp cli index_status --project Users-roman-projects-lantern
codebase-memory-mcp cli index_repository --repo-path /Users/roman/projects/lantern
node scripts/development-doctor.mjs HEAD~3
```

The fresh read-only reviewer bridge reported `best_effort_current` for all 27
D06 changed paths, zero omissions, `exhaustive: false`. An already closed session
MCP transport did not recover automatically. Use a fresh CLI/bridge or new coding
session. If the shell denies private-cache coordination permissions, use the
normal authorized tool execution; never weaken directory permissions or kill
unrelated clients as a shortcut.

## Verify exact scope before relying on structure

CLI scalar arguments use flags. Pass array-bearing arguments as JSON stdin (or
an args file); a JSON-looking value passed to `--paths` can be one literal path.
Inspect the returned requested paths, counts, freshness, and pagination—not just
the command's successful exit status.

```sh
printf '%s' '{"project":"Users-roman-projects-lantern","paths":["scripts/slice-context.mjs","scripts/development-doctor.mjs"]}' \
  | codebase-memory-mcp cli --json check_index_coverage
codebase-memory-mcp cli search_graph --project Users-roman-projects-lantern \
  --name-pattern 'sliceContext|assessGraph' --limit 10
codebase-memory-mcp cli trace_path --project Users-roman-projects-lantern \
  --function-name Users-roman-projects-lantern.scripts.slice-context.sliceContext \
  --direction both --depth 1
codebase-memory-mcp cli get_code_snippet --project Users-roman-projects-lantern \
  --qualified-name Users-roman-projects-lantern.scripts.slice-context.sliceContext
```

Search → trace → snippet must agree with current source. Check every relied-on
path and read any missed ranges. Coverage freshness is a best-effort signal,
not proof of complete TypeScript relationships. Refresh again after this slice
lands; the `fb242d8` proof must not certify later edits implicitly.

## Adverse cases and honest limits

- Closed transport: fresh CLI/bridge, not repeated calls to the broken handle.
- Restricted cache: authorized execution, not permission weakening.
- Stale or incomplete coverage: scoped source fallback; never infer absence.
- Truncated scope: inspect remaining pages; never label it exhaustive.
- Handoff packets retain `not_checked` until an actual check is performed.
- Whole-repository indexing still reports 145 partial parses and one unusable
  SQL parse. Clean coverage of the touched scripts does not erase those gaps.
- Read-only bridge access and useful retrieval do not prove OCR used it or
  reduced token consumption. Benchmark the same task/diff before such claims.

No graph writes are added to the reviewer allowlist. Regressions cover CLI flag
syntax, scoped forwarding, startup cleanup, unavailable/wrong-project/empty graph
responses, refusal before provider dispatch and post-preflight startup failure.
They preserve `not_checked` states and bounded source context.
