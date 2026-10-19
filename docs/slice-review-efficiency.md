# Bounded review retrieval and automatic context packets

## Outcome and boundaries

Reduce repeated review discovery and accumulated context using existing read-only
MCP gateways and the versioned OpenCodeReview helper. The user approved this first
slice after inspection of saved sessions. Savings remain an unmeasured hypothesis.
Keep provider/model, per-group ceiling, total budget, effort, timeout, concurrency,
repository identity/path restrictions, graph readiness and exact coverage unchanged.
No machine-wide queue, OCR fork/compaction, new dependency, blanket exclusion or
production runtime change. Work is isolated from the active primary integration.

Moderate effort, initially estimated 90 minutes including review/validation. One
Luna implementation under Sol's task138 claim; Sol owns source verification,
commits/review/acceptance. One deliberate Jev planning call; failure falls back to
Sol without retry. Installed SDK 1.32.1 and the current Git/Node APIs suffice.

## Existing seams and selected design

scripts/review-mcp-server.mjs readOnlyHandlers is the single allowed backend-call
seam; install-ocr-mcp-tools.mjs copies that runtime. Preserve self-contained runtime
or explicitly include any added module in installation. Shared review-slice.mjs
persists validated reviewContext and grouped recovery reuses it. Extend this seam,
not a second CLI/review pipeline. Existing slice-context.mjs is advisory workspace
context; prefer small Git-only reusable packet logic over importing Lantern into
the portable skill. Relevant planner lesson: negative tests must satisfy unrelated
preconditions and assert dispatch/output effects, not merely rejection.

## Retrieval contract

All successful oversized read-only backend results use explicit, bounded response
pages. Small responses retain their exact shape. Advertise a reserved optional
_reviewCursor argument and continuation instructions on every allowed tool;
strip it before backend dispatch. First call validates existing scope and backend
success, serializes the complete MCP result to JSON, and returns a bounded JSON
fragment envelope with digest, offsets, total length and next cursor. Reconstruction
of ordered fragments must equal the original result exactly. A cursor reads the
same immutable in-memory snapshot, never dispatches the backend again. Bind it to
tool name and handler/repository instance. Reject mixed cursor/backend args, invalid
or expired/evicted cursor, wrong tool, cancellation and failures. Repeating a valid
cursor is deterministic. Do not consume a cursor on read. No backend failures may
be converted to successful pages.

Use a <=12000-character serialized response ceiling, e.g. <=4000-character JSON
fragments to account for escaping. Bound snapshot retention (e.g. 8 entries, 2 MiB
per result, five minute TTL), evict oldest and explicitly refuse larger results
with narrowing guidance. Continuation is untrusted retrieval, not review coverage.
Do not add tools or widen configured allowlists. Keep errors free of raw content.

## Automatic packet contract

Create a deterministic compact packet from the exact resolved base/head in a clean
checked-out target before paid dispatch. Persist version, exact range, digest and
bounded metadata with the wrapper report. Packet content: changed paths and hunk
locations/symbol context, related tracked test candidates, and bounded lexical
caller-reference candidates where feasible. Label candidates as advisory rather
than verified callers/test execution. Preserve explicit requirements from
--background-file; no automatic memory/provider calls. Use existing Git helpers,
never shell interpolation, and do not read .env/.git/secrets, untracked/dist files
or symlink targets for packet generation. Avoid raw source bodies where metadata
suffices. State omissions with counts and inspection guidance. Include a compact
packet summary in effective background, respecting the existing combined 8000-char
limit; allocate remaining space after the user's brief and preamble, never discard
requirements. If none fits, mark packet omission explicitly or refuse before paid
work. Do not silently claim complete context.

Persist the effective context and reuse it exactly for unchanged-input native
resume and grouped recovery. Persisted packet metadata must validate digest and
range when used. An explicit repeated brief on resume must reproduce the original
effective context, not regenerate against mutable inputs. Retain documented legacy
reports without packets and their exact original reviewContext; do not require
re-review or silently attach a packet to an existing native session. Altered packet,
context, range or dirty/drifted source refuses before provider dispatch. Preview
remains non-billed; no-source behavior must preserve current project contracts.
Native acceptance validates the context's own digest before canonical packet
binding. Standalone workflow accounting accepts the new report version while
preserving its existing raw-status, session, range and provenance checks.

## Adverse cases and independent expectations

| Trigger                                                             | Required observable result                                                          |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Oversized Unicode/escaped JSON from each backend kind               | Every envelope bounded; all fragments reconstruct exact original with valid digest  |
| Continuation after backend source changes                           | Same snapshot; backend called once; replay identical                                |
| Wrong tool/handler, malformed/mixed/unknown cursor, expiry/eviction | Explicit refusal; no backend call                                                   |
| Backend isError/throw or cancelled request                          | Failure remains failure, never successful evidence                                  |
| Small result                                                        | Original exact content/structured data preserved                                    |
| Fresh real temporary Git range                                      | Packet exact SHAs, locations and known test candidates; no provider/memory lookup   |
| Large/deleted/renamed/binary files or unsafe/symlink paths          | Metadata bounded, explicit omissions; no unsafe content read                        |
| Native resume and grouped recovery                                  | Original packet/context retained, no regeneration or loss of requirements           |
| Changed context/packet/range/source                                 | Refusal before paid call with unrelated gates otherwise valid                       |
| Legacy packet-free report                                           | Existing unchanged-input behavior preserved                                         |
| New report imported into standalone accounting                      | Sourced metrics retained; contradictory raw status and unsupported versions refused |

## Ownership and acceptance

Luna owns scripts/review-mcp-server.mjs, its focused tests, any minimal installer
copy support; skills/opencodereview/scripts review packet helper and review-slice /
group integration plus portable tests; concise docs/development-review-tools.md and
skills/opencodereview/SKILL.md documentation. Do not edit unrelated source/config,
primary checkout, AGENTS.md, provider configuration or global installed skills.

Run portable node tests and focused Vitest workflow/gateway/group tests; format and
lint affected source. Sol independently reads tests/docs and diff, commits scoped
work, freezes SHAs, completes configured OCR for implementation and each fix range,
then serialized canonical build/PostgreSQL/quality acceptance. Keep source stable
through each run. Real MCP paging smoke may use local fixtures; no token-saving
claim without matched-range provider comparison. Installer activation/global skill
sync comes only after accepted source and recoverable backup; report limitations.
