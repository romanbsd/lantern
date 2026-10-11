# Bounded OCR review groups

An incomplete group is not acceptance. No source file is waived. Provider/model,
medium effort, concurrency 3, timeout 4 minutes, and the one-million-token bound
per provider invocation are unchanged. One command dispatches at most one group
of two files; aggregate cost can exceed one invocation and is retained in the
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

Completed groups with findings retain their coverage while the remaining files
are reviewed, enabling one correction batch. They never grant clean acceptance.
Every group has its own exact native preview before provider dispatch; widened
or narrowed exclusions refuse without a model call. Literal dynamic-route
brackets are escaped and verified against the installed CLI. Commas and unsafe
relative paths cannot be encoded and refuse explicitly.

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
