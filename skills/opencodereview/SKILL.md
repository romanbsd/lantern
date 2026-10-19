---
name: opencodereview
description: Run OpenCodeReview (ocr) on committed code changes, verify complete review evidence, and recover unfinished reviews through unchanged-input resume or bounded file groups. Use for requests to run OCR/OpenCodeReview or maintain its review helpers; excludes optical character recognition.
---

Use the bundled scripts from the target Git checkout. Do not copy their implementation into each project. If the project has an adapter enforcing additional requirements (for example Lantern's graph preflight), use that adapter; it delegates to this skill.

Prerequisites: Git, Node.js 24+, configured `ocr` on PATH, and the skill's pinned dependencies. If absent, run `npm ci --ignore-scripts --prefix <skill-directory>`. Keep the configured provider/model; these helpers intentionally reject overrides. Do not rewrite credentials, MCP configuration, or provider settings to make a review run.

## Review a fixed slice

1. Inspect the target checkout, instructions and committed scope. Use an isolated clean checkout if work is in progress. These scripts never commit for you. Check `ocr review --help` if the installed CLI rejects a flag; report incompatibility instead of bypassing evidence checks.
2. Keep `.ocr-review/` ignored in the target checkout (prefer its local `.git/info/exclude` when it is purely local). Reports contain source/context and are owner-only. Lantern's adapter retains `.lantern-dev/`. Never stage review artifacts or include secrets in a brief.
3. Set a concise requirements brief when context matters. Run preview, inspect its file selection, then review:

```sh
node <skill-directory>/scripts/review-slice.mjs --from <base> --to <head> --preview
node <skill-directory>/scripts/review-slice.mjs --from <base> --to <head> --background-file <brief>
```

Capture full base/head SHAs once and reuse the same values for preview and review, including resume. The wrapper rechecks source and HEAD immediately before paid dispatch, after preview and graph readiness. Run from any directory inside the repository. Legacy calls may omit `--to` (it defaults to HEAD), but they do not freeze endpoints across separate invocations. The target must be checked out. The range uses the merge base of `--from` and `--to`; inspect the preview. For one ordinary commit use its parent as `--from`. Root commits need an explicit supported range. Preview exit 2 means preview only, never acceptance. Review exit 0 means complete and clean; findings, failures and stale inputs exit 1. The default total-token budget is 5,000,000 per full-review invocation or group invocation, including cache-read tokens; effort is medium, concurrency 3, timeout 4. A full review can override the limit with `--budget TOKENS`. Change it deliberately after inspecting cost/coverage; do not loop automatically on zero progress or provider/auth failures.

The JSON stdout includes `reportPath`; raw OCR output and logs are siblings. Check the result and actual findings. Clean requires complete status and terminal state, nonempty exact selected identities/path/fingerprints completed or reused exactly once, no failed/waived items, no failed tools, no findings, zero process exit and unchanged source/HEAD. Malformed/missing fields and null comments fail closed. Tests/docs excluded by OCR still need local inspection. Validate suggested findings against current source before changing code.

Full review, resume, grouped recovery and fixes share a persistent allowance:
5,000,000 reported tokens and 20 active review minutes by default. The default
file stays in the checkout's ignored artifact directory across commit changes.
Use `--allowance FILE` under `.ocr-review` or `.lantern-dev` to share it across
worktrees or explicitly fund a different task; fix reviews must retain the same file. `--task-budget TOKENS` and
`--task-minutes MINUTES` set limits on creation, not a reset on every invocation.
The native per-call budget is capped by the remaining task allowance. Existing
limits cannot silently change. Missing usage consumes the reserved tokens;
unfinished reservations/locks require inspection before any recovery. Historical
attempts before this tracking began are not retroactively counted. Preview is
free. An identical continuation that adds no coverage blocks the next identical
dispatch; changed source/group scope can replan within the remaining allowance.
Exhaustion/no progress never means clean review or permission to waive coverage.

New reports also retain a bounded Git-derived context packet with the exact range
and digest. Its hunk locations, declared-name candidates, related test paths and
lexical references are advisory discovery hints. Inspect the first result from a
gateway and narrow queries before optionally fetching more pages. Cursor pages are
not review coverage, and built-in OCR file/search tools are outside the gateway
response bound. The packet summary shares the existing context limit with the
full user brief; an overlong required brief refuses before provider dispatch.

## Resume and bounded recovery

Resume the wrapper report, not raw `ocr.json`, against identical source, range and context:

```sh
node <skill-directory>/scripts/review-slice.mjs --from <base> --to <head> --resume <reportPath>
```

Omit `--background-file` to inherit its recorded context. A supplied brief must recreate it exactly. Never combine preview/resume. Finish unfinished review before edits when practical, then batch verified fixes, test them and review the new committed fix range.

Keep related findings in one fix batch and review that committed fix range once.
Do not run a separate OCR round for each comment or automatically re-review an
already covered original range. New combined source still needs its integration
review. Preserve the same allowance through every round of the task.

Packet-bearing reports reuse their saved packet and context; they do not rebuild
discovery metadata during resume. New-format reports missing a packet or with a
packet/context digest mismatch refuse. Older packet-free reports retain their
recorded context and resume behavior.

For budget-incomplete work, use one bounded group invocation at a time:

```sh
node <skill-directory>/scripts/development-review-groups.mjs --seed <slice-report> --group-size 1
node <skill-directory>/scripts/development-review-groups.mjs --seed <slice-report> --resume <group-reportPath> --group-size 1
```

Group size defaults to 2; 1 is explicit recovery. The seed supplies the selected range and context; a new grouped pass reviews that whole selected set and does not import completed items from a partial native review. Use native unchanged-input resume first to reuse those items. Grouped `--resume` preserves completed groups from its previous group report. Each command performs at most one provider review. Group exit 2 means incomplete, 1 means failure/findings, 0 means exact combined clean coverage. Resume with the latest group report until complete or a concrete blocker occurs. Do not restart the whole review to recover one timed-out item, hand-edit artifacts, waive files or accept a partial result. Legacy seeds lacking context require an explicit brief for new groups; native sessions lacking recorded context cannot acquire it retroactively.

Report reviewed range, coverage, findings addressed, failed tools and limitations. A local helper test proves mechanics, not an actual provider review. A clean review does not replace the project's test/build/acceptance gates.

For helper changes, run `npm test --prefix <skill-directory>`. The portable CLI fixture checks preview, clean completion, malformed/duplicate coverage and unchanged-input resume without contacting a provider. Run project adapter tests too when changing repository hooks.
