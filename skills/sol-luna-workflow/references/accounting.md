# Accounting and the planner feedback loop

Examples use `.sol-luna`; substitute `profile.paths.artifactsDir` when configured differently. All helpers resolve the configured path.
Use `node <skill>/scripts/accounting.mjs ...` from the configured repository root.
No dependencies, daemon, database or raw conversation-log parser is needed.
Accounting is local evidence; kanban remains the only mutable task authority.

## Start before planning

Keep a private ignored directory per task/run (example: `.sol-luna/workflow/`).
Prepare an estimate JSON:

```json
{
  "complexity": "easy",
  "expectedMinutes": 30,
  "disposition": "implement",
  "rationale": "One existing seam and a bounded regression case; expected value justifies implementation and review."
}
```

Allowed complexity: easy/moderate/hard; disposition: implement/split/defer;
expectedMinutes is positive or null. Sol owns this judgment, informed by Jev
advice and existing evidence. Explicitly consider whether extra abstraction,
instrumentation or optimization costs more than its likely benefit. Prefer a
maintained existing tool. Do not add expensive token collection infrastructure
just to fill an unavailable number.

```sh
node <skill>/scripts/accounting.mjs init <profile> <taskId> <absolute-runDir> <estimate.json>
node <skill>/scripts/accounting.mjs record <profile> <runDir> <event.json>
node <skill>/scripts/accounting.mjs summary <profile> <runDir>
```

For ordinary timing, shortcuts generate ids and timestamps automatically:

```sh
node <skill>/scripts/accounting.mjs start <profile> <runDir> planning planning-1
node <skill>/scripts/accounting.mjs end <profile> <runDir> planning planning-1
node <skill>/scripts/accounting.mjs start <profile> <runDir> implementation luna-1
node <skill>/scripts/accounting.mjs end <profile> <runDir> implementation luna-1
node <skill>/scripts/accounting.mjs close <profile> <runDir>
```

Start a run and planning together with one command:

```sh
node <skill>/scripts/accounting.mjs begin <profile> <taskId> <absolute-runDir> <estimate.json>
```

`begin` uses the manifest's actual start time for `planning-1` and returns that
attempt id. It refuses an existing or partially initialized run; inspect a
leftover run manually instead of restarting timing.

Create the run's parent directory first. Timing shortcuts write the same validated
events as `record`; no tracker session or background process must remain alive.
Use `record` for normalized usage, reviews and learning. Explicit normalization
avoids depending on undocumented Codex conversation-log formats.

Initialization records the actual start time and base SHA. Never fabricate
historic planning time: if tracking started late, label the earlier part unknown.
The profile and project must match on every call. Run directories and event ids
are exclusive. A leftover writer lock requires inspection, never automatic removal.

## Events

Each event has a unique safe `id`, `type`, and ISO `observedAt`.
The rest depends on type; extra keys are rejected:

| type                    | Additional fields                                                                                                                                                       |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| phase_start / phase_end | attemptId, phase: planning/implementation/review/validation                                                                                                             |
| task_end                | none; closes timing only, requires no active phase                                                                                                                      |
| usage                   | actor: planner/implementer/reviewer/jev, sourceId, source, tokens: {input,output,cacheRead,total}, optional attemptId                                                   |
| review                  | roundId, attemptId, source, status: clean/findings/incomplete/failed/invalid, counts: {critical,high,medium,low,info,unknown} or null                                   |
| learning                | findingId, cause: spec_gap/implementation_error/missing_context/tooling/test_gap, evidence, prevention, destination: agents/hindsight/planner_memory, disposition, link |

Token numbers are nonnegative safe integers or null. Keep each reported field as
reported: **do not add cache-read tokens to a total** or derive total without
knowing the provider's semantics. Source identifies a session response, receipt
or report; sourceId deduplicates that measurement. Never import a cumulative
session total and its individual responses as independent usage. Use one
nonoverlapping measurement scope, and state missing coverage. Unknown values are
not zeros. Timing measures elapsed wall time, not CPU time or model compute.

For example, start planning:

```json
{
  "id": "planning-start-1",
  "type": "phase_start",
  "observedAt": "2026-10-18T09:00:00.000Z",
  "attemptId": "planning-1",
  "phase": "planning"
}
```

End it with another id, `type: phase_end`, the same attemptId/phase, and the
actual end timestamp. Parallel worker intervals may overlap: summed phase effort
and total task wall time are different metrics. Active phases remain visible.

Get planner/worker tokens from client-exposed usage metadata when available;
otherwise record unavailable and say why. Never infer from character count or
claim a billed cost from token counts. Jev receipts expose input/output tokens
when returned. Provider-reported usage and repeated cache reads are operational
metrics, not invoices. The accounting helper does not promise native Codex usage
is accessible through every client.

## OCR accounting

Record **every invocation**, including failed/incomplete attempts. Keep a stable
roundId for a fixed range; unchanged-input resumes use the same roundId and a
new attemptId. A committed fix range gets a new roundId. Only the latest attempt
per round contributes cumulative findings counts; prior attempts remain visible.
Record repeated issues across fix rounds honestly; aggregate findings are issue
occurrences, not a deduplicated defect count.

Import an existing wrapper and sibling raw artifact with:

```sh
node <skill>/scripts/accounting.mjs import-review <profile> <runDir> <roundId> <attemptId> <wrapper-report.json>
```

This command does not run OCR or certify coverage. It accepts only a scoped
`ocr-review` wrapper, reads bounded regular files within the profiled repository,
and checks the wrapper/raw range and native session identity when present. It
stores only status, normalized severity counts, reported token fields, and a
digest of both artifact files. Missing raw comments stay unknown; a missing raw
artifact or native session records a failed review with unknown counts. Usage is
recorded only when a native session and reported token fields are present. Identical retries
keep the first timestamps; changed artifacts for the same round/attempt refuse.
The ledger preflights review and usage together, and can append a missing usage
event after a partial write without counting the review twice. Never copy raw
messages, source, or provider bodies into ledger events.

Wrapper `stale` status is recorded as `invalid` after the wrapper and raw
resolved ranges match. The review wrapper can mark a clean result stale when
`inputChanged` is true, even though OCR reviewed the requested range; a raw
range mismatch still refuses. `not_reviewed` is recorded as `incomplete`. Other
explicit wrapper `failed` or `invalid` results stay intact even when raw output
is partial. A wrapper claiming `clean` or `findings` must
have a native session, a complete raw artifact with a comments array, and a
matching count (zero for clean, nonzero for findings). Raw range checks use the
resolved base and head from `manifest.input`; absent or malformed resolved
values refuse. Unknown nonempty raw status strings remain unsuccessful wrapper
telemetry and cannot satisfy a clean/findings claim.

Use wrapper `report.json` and sibling `ocr.json` as evidence. Wrapper
`result.metrics` reports tokens; raw `comments[].severity` supplies counts. Map
unrecognized severities to unknown. Missing/null comments mean unavailable counts,
not zero. Failed or partial review must keep that status even if comments are
empty. Review telemetry never certifies OCR coverage or acceptance; only the
existing wrapper does that. Keep raw content private and record metadata/counts.

## Learning after verified findings

Sol verifies each finding against source and expected behavior before assigning
cause. Separate missing/ambiguous spec, implementation mistakes despite a clear
spec, absent context, test gaps and tool failures. Do not make Luna compensate
for a broken tool with more prompt text. For each real failure, identify the
smallest preventive contract, example, negative case or context reference.

1. Record the finding, evidence, task/spec and intended prevention as a learning
   event. Unverified suggestions and failed-review output remain provisional.
2. Route the lesson: short stable enforceable repository constraints to AGENTS.md;
   durable rationale/context to Hindsight; tentative planning heuristics to a
   project-scoped planner Markdown file using [the template](../assets/planner-memory.md).
   Prefer enforcement in code where feasible and avoid duplicate rules.
3. Review the scoped instruction diff like other source. Model output itself
   never authorizes rewriting permissions, evaluation criteria or safety rules.
   Apply instruction/knowledge changes only within the user's authorized scope.
   Use Hindsight's ingest tool for durable findings when available; otherwise
   preserve a local proposal, state the limitation, and do not claim it was saved.
4. Record the actual destination path/page, not merely the proposal. For global
   Codex memory, follow the environment's explicit memory-write rules; this
   helper only records telemetry and does not write global memory.
5. Before the next relevant spec, retrieve lessons, verify freshness and include
   the preventive assertion in the brief/adverse matrix. Track whether recurrence
   or rework decreased. Promote repeated lessons, retire contradicted/superseded
   ones, and preserve corrections additively in Hindsight.

Report planning time, implementation time, total task wall time, available tokens
by actor and completeness, review rounds versus attempts, findings by severity,
rework and lesson destinations. Compare expected and actual effort. This is a
feedback loop for better specs, not a score used to hide findings or skip OCR.
