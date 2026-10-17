# Bounded OCR review groups

An incomplete group is not acceptance. No source file is waived. Provider/model,
medium effort, concurrency 3 and timeout 4 minutes remain configured. The current
cumulative bound is five million tokens per provider invocation (raised by the
user in `1fec26f`); this is separate from the 500,000-token context ceiling.
One command dispatches at most one group
of two files by default, or one file with `--group-size 1`; aggregate cost can exceed one invocation and is retained in the
attempt artifacts. Inspect progress before continuing; stop zero-progress loops.

## Complete a review incrementally

Use the existing committed-range OCR report as the seed, at its exact clean
checkout. Its full native selection supplies opaque item IDs and fingerprints.
An unfiltered live preview must match this selection, including at acceptance.
The seed is only a selection witness: its incomplete review is not counted clean.

```sh
node scripts/development-review-groups.mjs --seed .lantern-dev/review-SEED/report.json
node scripts/development-review-groups.mjs --seed .lantern-dev/review-SEED/report.json \
  --resume .lantern-dev/review-groups-PREVIOUS/report.json
```

Replace the report paths with the actual emitted artifacts. `--repo CHECKOUT`
allows the reviewed checkout to differ from the tooling checkout. Exit 0 means
all groups clean, 2 means completed progress with more files remaining, and 1
means failure, findings, stale inputs, or malformed evidence. A failed unchanged
group resumes its native session; completed groups are not reviewed again.
Source changes require a new seed, never a stale resume. Existing OCR defaults
still exclude tests/docs; inspect those locally.

### Preserve the requirement brief

New seed reports retain the effective `reviewContext.background` and its SHA-256
digest. Every group inherits that exact background; a native resume cannot silently
drop or replace the requirements. Group reports retain the same context, and
acceptance checks it again alongside the existing exact source coverage checks.
The digest detects inconsistent artifacts; it is not a signature or authorization.

Older seeds did not retain the brief. Supply it explicitly when starting recovery:

```sh
node scripts/development-review-groups.mjs --seed .lantern-dev/review-SEED/report.json \
  --background-file docs/review-brief-w02l-deployed-worker-bootstrap.md
```

Use the actual seed path. This adopts context for **new** groups; it does not prove
that an old native session used that brief. Grouped reports and unfinished native
attempts without recorded context cannot be resumed by this version. Keep their
artifacts and inspect them before an explicit recovery; never label them clean
merely because the new context is supplied. A mismatched brief, changed digest,
missing context, or oversized combined background refuses before provider dispatch.
The combined built-in guidance and brief remains limited to 8000 characters.
Do not put secrets or credentials in briefs; private artifacts contain their text.

Completed groups with findings retain their coverage while the remaining files
are reviewed, enabling one correction batch. They never grant clean acceptance.
Every group has its own exact native preview before provider dispatch; widened
or narrowed exclusions refuse without a model call. Literal dynamic-route
brackets are escaped and verified against the installed CLI. Commas and unsafe
relative paths cannot be encoded and refuse explicitly.

## Recover a budget-incomplete pair

Inspect the failed report and try its unchanged native resume first. If it makes
no progress, explicitly narrow the remaining work rather than repeatedly spending
the same pair's budget or writing a private recovery script:

```sh
node scripts/development-review-groups.mjs --seed .lantern-dev/review-SEED/report.json \
  --resume .lantern-dev/review-groups-FAILED/report.json --group-size 1
node scripts/development-review-groups.mjs --seed .lantern-dev/review-SEED/report.json \
  --resume .lantern-dev/review-groups-SPLIT/report.json
```

Use the actual report paths printed by each command. Only `1` and `2` are valid.
The report retains `groupSize`; subsequent resumes inherit it when the flag is
omitted. Older reports without this field retain the two-file default.
Completed groups and all failed attempt artifacts remain in the history. The new
single-file group receives a fresh native session, not the pair's session ID;
an unchanged unfinished single-file group resumes its own session normally.
Widening an unfinished group is refused before provider dispatch. Once that group
finishes, an explicit `--group-size 2` may restore pair batching for remaining files.

Splitting does not count a partial pair as completed coverage, waive a file,
raise the token budget, change provider/model or guarantee lower total cost. Exact
full-selection coverage remains the acceptance gate. Stop repeated zero-progress
attempts and inspect their errors; a smaller group is not permission to bypass
failed tools or unresolved findings.

## Fail-closed acceptance

The consolidated validation runner accepts the final grouped report through
`--review-report`. It rereads every raw child report, verifies clean native
terminal coverage, process success, scope/range/source fingerprint, and the exact
union against the full seed selection. Unknown IDs, altered fingerprints,
duplicate/overlapping files, omitted groups, findings, waivers, and tool failures
refuse. Symlink escapes outside the reviewed checkout's private artifacts refuse.
Live unfiltered preview is repeated before and after acceptance validation, so
editing the saved preview cannot silently narrow required coverage.

Adverse-case matrix: missing/foreign/duplicate file; changed source/range/diff
fingerprint; stale seed; process/tool failure; unresolved findings; null comments;
malformed raw output; artifact escape; failed-group resume; no completed-group
redispatch. These are developer evidence checks, not application authority.

## Pilot findings

The M13-S01ad pilot covered all 11 native-selected production files using six
bounded groups. Seven findings were retained for one correction batch. A group
whose reviewer read an invented filename was rejected despite completing both
files; only that invalid group was reviewed afresh, preserving the eight files
already covered by valid groups and all failure artifacts. Native resume is the
default for unfinished groups; a fresh invalid-group review is an explicit
recovery action, not permission to restart completed valid groups.

The tooling's last correction review (`4fd01de..9f6baa5`) completed both selected
files with zero findings in 50.8 seconds. Focused tests passed 50/50, including
real installed-CLI exclusion conformance. These observations do **not** establish
the proposed elapsed-time or token savings. Full gates also exposed an existing
recovery-test timeout and a privacy-test assertion colliding with a safe UUID;
failed runs remain failed evidence. The integrated source still requires its own
stable build, PostgreSQL, quality and correction-review reports.
