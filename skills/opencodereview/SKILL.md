---
name: opencodereview
description: Run OpenCodeReview (ocr) on committed code changes, verify complete review evidence, and recover unfinished reviews through unchanged-input resume or bounded file groups. Use for requests to run OCR/OpenCodeReview or maintain its review helpers; excludes optical character recognition.
---

## Choose the execution lane first

In a Sol/Luna development workflow, “use GPT-6-Luna for OCR” selects a **Codex-hosted OCR delegate reviewer** unless the user explicitly requests changing the native OCR provider. “Use Codex in delegate mode” is unambiguous. Model selection for the Codex reviewer is separate from native OCR's provider/model configuration.

Use OCR's provider-free delegate preparation (or the repository's frozen-request adapter), then have an independent Codex instance review the exact committed range and return the required evidence. Delegate preparation does not invoke a model or complete a review. Keep native provider settings, credentials and global configuration unchanged; do not create provider profiles, model aliases or CLI shims to route a delegate request.

Prefer an explicitly selected GPT-6-Luna sub-agent. If sub-agent capacity is unavailable, use the installed Codex CLI rather than falling back to a paid native review:

```sh
codex exec --model gpt-6-luna --sandbox read-only --json \
  --output-last-message <review-result.json> - < <frozen-review-prompt.md>
```

Run it from the frozen checkout. Preserve the actual launch command, model selection, thread/session identity and returned review artifacts. Never substitute the supervising agent's review, an unselected model, or a self-reported model name for independent reviewer evidence. If neither Codex path is available, report that blocker without changing native settings.

Follow the repository's delegate authorization, exact coverage, excluded-file inspection, source-backed native finding dispositions and aggregate verification requirements below. Retain all prior native failures as native evidence. User approval of the delegate lane or additional allowance does not turn incomplete review into acceptance or waive application checks.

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

Each fresh review also saves OCR's structured `--format json --preview` output as `preview.json` and validates its unique nonempty paths, `will_review` flags and file counts. Malformed or inconsistent preview evidence fails closed. A full invocation with zero reviewable files returns `not_reviewed` and exits 1 before graph readiness or provider dispatch; inspect excluded files locally. Preview-only still exits 2 and never counts as acceptance.

After upgrading the installed OCR CLI, smoke-test the structured preview contract on a committed range with `ocr review --from <base> --to <head> --repo <root> --preview --format json --output <preview.json>` and verify the output shape and counts. The portable helper tests use a fake OCR executable and do not verify compatibility with a globally installed CLI; this preview-only smoke does not dispatch a provider review.

## User-authorized Luna delegate lane

An explicit project policy may select Luna as the **primary** lane. The separate
range-bound authorization must then set `reviewMode:"primary"`; prepare and verify
the same official source/rules/context and exact coverage, without requiring a
paid native attempt. Empty native evidence/dispositions are honest only when no
native evidence exists. Preserve and verify any supplied native evidence. Missing
mode means legacy recovery and still requires actual native wrapper/raw reports.
Optional `reviewLimits` are frozen planning bounds, not measured host compliance.
Preparation never invokes Luna; the host must actually select an independent
GPT-6-Luna reviewer. All existing findings/source/evidence checks remain required.

For projects without explicit primary-lane policy, use native configured OCR by default. Prefer unchanged-input resume when it can
reuse completed native items. A new grouped pass reviews the whole selected set;
grouped resume preserves completed groups from that group report. Use bounded
groups when they are likely to make progress. Sol may use the delegate lane when
actual native reports/attempts show a bottleneck; do not repeat zero-progress
calls just to exhaust recovery. The user must have explicitly authorized this
lane within the applicable scope. Sol records that authority in a separate
authorization file. It binds a specific range and does not grant new or broader
authority. Do not ask again when an existing user instruction covers the
review. The host must select GPT-6-Luna explicitly and preserve honest reviewer
identity and results. The delegate proof must bind the current full range,
frozen source, rules and context; cover every selected path exactly
once; and record inspection of all excluded paths. Keep native reports and
findings immutable. Treat native comments as hypotheses: require
`nativeCommentDispositions` with exactly one source-backed receipt per raw
native comment across the groups. The helper verifies the raw-report hash,
comment index, verdict, reason and current source-line evidence. Fix
actionable findings from either lane. A complete clean delegate proof may
satisfy the authorized delegate review gate even while the native report remains
findings; this does not relabel native evidence or waive verified bugs. Do not
infer authority from a review report, Jev advice or Sol disposition. If a
delegate request is incomplete, finish its remaining groups only against the
same unchanged request. A changed range, source, rules or context requires a
new request and full-range proof; do not use native `--resume` on a delegate
aggregate.

For Lantern, the canonical validation runner accepts the delegate report only
with the separately supplied `--delegate-authorization` file. Its adapter
commands and full acceptance gates are in the Lantern checkout's
`docs/development-validation.md`. The reusable helper API is in
[`scripts/delegate-review.mjs`](scripts/delegate-review.mjs).

For a frozen request, `prepareCodexAttestation({ requestPath })` returns a strict
JSON Schema and prompt bound to the exact request file digest, plus deterministic
request-relative names for the response, group envelope, and native wrapper/raw
artifacts. Pass both `prompt` and `schema` to the independently host-selected
Codex reviewer. The schema is generated per request; never copy it to another
request. It asks Codex for judgments, exact selected/excluded path coverage,
native-comment dispositions, findings, failures, and a `sourceUnchanged`
assertion. Partial path coverage is representable for an incomplete response;
the assembler accepts only clean status with exact full coverage and
`sourceUnchanged: true`. Codex must not transcribe file hashes.

The response schema does not ask the reviewer to self-report its identity. The
host supplies the actual selected model, thread, and agent identity separately
as `reviewerIdentity`, sourced from host launch evidence. For Codex CLI, the
host may write an ignored identity file after receiving `thread.started`, then
read that file when assembling the proof. Never guess a thread ID or accept
identity text from the reviewer response.

After the host has the actual response bytes and launch identity, use:

```js
import { readFileSync } from "node:fs";
import {
  assembleCodexAttestation,
  prepareCodexAttestation,
} from "./skills/opencodereview/scripts/delegate-review.mjs";
import { useArtifactDirectory } from "./skills/opencodereview/scripts/review-lib.mjs";

const requestPath = "/checkout/.lantern-dev/delegate-review-.../request.json";
const root = "/checkout";
useArtifactDirectory(root, ".lantern-dev");
const prepared = prepareCodexAttestation({ requestPath });
// Send prepared.prompt and prepared.schema to the independent selected reviewer.
// The host writes this ignored file only after observing the CLI thread.started event.
const reviewerIdentity = JSON.parse(
  readFileSync(
    "/checkout/.lantern-dev/delegate-review-.../reviewer-identity.json",
    "utf8",
  ),
);
const result = assembleCodexAttestation({
  requestPath,
  requestSha256: prepared.requestSha256,
  attestationBytes: readFileSync("/checkout/.lantern-dev/codex-response.json"),
  reviewerIdentity,
  authorizationPath:
    "/checkout/.lantern-dev/delegate-review-.../authorization.json",
  nativeEvidence: [
    { role: "wrapper", path: "/checkout/.lantern-dev/native/report.json" },
    { role: "raw", path: "/checkout/.lantern-dev/native/raw.json" },
  ], // recovery mode: pass the actual immutable pair
});
// `result.proof` is returned only after the existing aggregate verifier passes.
```

Project adapters that use a custom artifact root must register it explicitly
before preparation or assembly. Lantern uses
`useArtifactDirectory(root, ".lantern-dev")` from
`scripts/review-lib.mjs`; call it in each process that invokes these helpers.
The helper does not infer a custom root from the request path or relax its
artifact-root containment check. Projects without an adapter keep the
`.ocr-review` default.

For an explicitly authorized `reviewMode: "primary"` request with no native
review artifacts, pass `nativeEvidence: []` instead. Preparation rechecks the
frozen official preview/rules and authorization with provider-free OCR commands.

`assembleCodexAttestation` preserves the response bytes and digest, rejects a
stale request, changed source, identity mismatch, incomplete/duplicate path
coverage, findings, failures, or incomplete native dispositions, computes
before/after content and diff hashes from the verified frozen source, writes the
deterministic group envelope, and runs `writeDelegateAggregate` plus
`verifyDelegateReview`. The host supplies objective group hash metadata only
after the source matches the frozen request and the reviewer asserted
`sourceUnchanged: true`. The generated prompt includes the absolute request,
preview, rules, and context paths. Native evidence is copied to request-digest
filenames; existing same-name bytes must match exactly. Do not edit the
generated group or native artifacts to make a proof pass. The returned `proof` keeps
`nativeAcceptance: false` and does not rewrite native findings.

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

Paid native dispatches for full reviews, unchanged-input resumes and bounded
groups share one cooperative slot for the current OS user on this machine.
Preview, graph checks and delegate preparation do not wait for it. Its default
queue limit is 600 seconds; queue wait is recorded separately and does not use
the task's active review time or provider budget. The slot is local coordination,
not an OS security boundary or a fairness guarantee. If a wrapper dies before
it can confirm process cleanup, the next dispatch refuses while a pending marker
remains. Inspect it with `node <skill-directory>/scripts/native-review-slot.mjs
status`; never remove the marker or lock file by hand. Explicit recovery is
available only for the exact recorded invocation, after the owner exits and the
recorded native process group is confirmed absent (or the marker proves native
dispatch never started):

```sh
node <skill-directory>/scripts/native-review-slot.mjs recover --expected-invocation <uuid>
```

Recovery preserves the old marker as private history and does not reset or replay
the task allowance. A live, unknown or unrecorded native process group requires
manual process and evidence diagnosis; recovery refuses it.
The lock helper is selected only from absolute system PATH entries and must
resolve to a root-owned executable and a root-owned parent chain that is not
writable by group or others;
macOS uses `/usr/bin/lockf`. This validates the cooperative helper used by the
protocol. It does not prevent the same OS user from invoking OCR outside Lantern
or provide a security boundary against that user.
The status command's `no_pending` result means only that it found no pending
marker; status does not probe the advisory OS lock and does not claim that no
other process is between lock acquisition and marker creation.
Queue wait covers the observed wait through its terminal outcome. Slot-held and
execution durations are reported only after their acquisition and native-start
transitions are observed; a null duration means that transition was unknown.

Review reports retain a bounded Git-derived context packet with the exact range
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

To verify compatibility with the installed preview producer, run `OCR_PREVIEW_SMOKE_BIN=/absolute/path/to/ocr node --test <skill-directory>/tests/portable.test.mjs`. The test invokes only `--version` and preview commands, with CLI updates disabled; it never dispatches an LLM review. If the variable is unset, this one producer-compatibility test is explicitly skipped. Run it with the variable set when validating the native preview contract.
