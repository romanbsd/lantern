# Recover and verify the coding graph

D07 restores the existing graph rather than adding another memory database or
symbol server. The graph remains advisory; source and tests establish behavior.
Never change application-owned Mnemon state to repair coding-agent retrieval.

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

No graph writes are added to the reviewer allowlist. The only code change is
handoff CLI flag syntax; regressions assert the exact project and repository
arguments while preserving `not_checked` states and bounded source context.
