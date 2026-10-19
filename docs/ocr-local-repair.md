# Recover OCR thinking-gateway reviews

The local repair is not an upstream release or clean review certificate.
[Upstream draft PR #1747](https://github.com/alibaba/open-code-review/pull/1747)
contains the fix and regression tests. A package upgrade may replace the local
binary; verify its version before relying on it. Provider/model remain configured,
not overridden by Lantern.

## What failed and what changed

OCR 1.13.0 discarded present-but-empty native `reasoning_content` in streaming
and non-streaming responses, then omitted empty values from the next request.
Thinking gateways can reject that tool round with HTTP 400. The repair preserves
presence and exact nonempty text. When typed native reasoning exists in history,
assistant turns without their own native payload receive an empty replay field.
Ordinary histories without native reasoning remain unchanged; no model-name
heuristic or invented reasoning is used.

The pinned patch is
[`ocr-v1.13.0-empty-reasoning.patch`](../patches/development/ocr-v1.13.0-empty-reasoning.patch).
It targets upstream commit `1672852136fc87748249d22bce0819f33419ea79` (v1.13.0).
In a clean checkout of that exact commit:

```sh
git apply --check --unidiff-zero /absolute/path/to/ocr-v1.13.0-empty-reasoning.patch
git apply --unidiff-zero /absolute/path/to/ocr-v1.13.0-empty-reasoning.patch
make check
make test
make coverage
go build -ldflags '-X main.Version=v1.13.0+lantern.2 -X main.GitCommit=1672852+reasoning-replay' \
  -o dist/opencodereview ./cmd/opencodereview
```

Resolve the patch path to this repository before running. The zero-context patch
requires `--unidiff-zero`; do not apply it to an unverified different source tree.
The PR commit `f81c806e4b4c1c4105d004c919b9b720730199ad` is rebased on upstream main
`d73c9d3`, with the same repair. Full race tests and checks passed on both bases;
coverage was 91.4% against the upstream 90% threshold. The regression matrix has
16 streaming/non-streaming, field-presence, and mixed-history cases.

## Verify or restore the installed binary

The verified local native executable is:

```text
/opt/homebrew/lib/node_modules/@alibaba-group/open-code-review/node_modules/@alibaba-group/ocr-darwin-arm64/bin/opencodereview
```

The cached repaired binary should report
`v1.13.1+lantern.1 (8eb8334+reasoning-replay)`. Its SHA-256 is
`196ae2b7e62d9a7eaedd987f256aa1f5ea70d1a1f36148f9432bfce559caf4cd`.
The previous 1.13.0 original executable is retained locally at
`.lantern-dev/d12-local-ocr/original-ocr-v1.13.0`, SHA-256
`ccc1f3c14395313332451cb1c6a7c91616a9f36058412ac502eada7394d3c5ec`.
That private artifact is not distributed with Git.

During task 98, the installed binary was stock v1.13.1, not the repaired 1.13.0.
An unchanged review resume reproduced the same HTTP 400 reasoning replay failure.
The existing PR repair applied cleanly to upstream tag v1.13.1 (`8eb8334`), with
`make check`, full `make test` and `make coverage` passing (91.5%, threshold 90%).
The replacement was built with
`-X main.Version=v1.13.1+lantern.1 -X main.GitCommit=8eb8334+reasoning-replay`.
The stock v1.13.1 backup is `.lantern-dev/d12-local-ocr/original-ocr-v1.13.1`,
SHA-256 `0813c8d41309e00018c28c94a6979280dfb53fae805cc927df0f530941d378b5`;
the repaired binary is retained beside it as `patched-ocr-v1.13.1-lantern.1`.
The global configuration was byte-identical before and after installation.
The unchanged task-98 resume then completed all ten selected source files with
zero failed tools; its six findings still required application fixes. This is
local recovery evidence, not upstream acceptance of the draft PR. No new PR or
upstream submission was needed for the unchanged repair.

To restore, verify the backup hash and exact installed target, copy the backup to
a sibling temporary executable, preserve executable permissions, then atomically
rename that sibling over the target. Do not replace the JavaScript wrapper or
modify credentials. A `-lantern.1` prerelease label was automatically replaced by
the npm updater during an earlier probe; build metadata (`+lantern.2`) avoids that
same-version replacement without disabling future upstream updates.

### Verify before dispatch

A prior local check observed stock v1.13.1 after the updater replaced the cached
repair. Lantern now runs a bounded local `ocr --version` check after a valid
nonempty preview and before graph readiness or review dispatch. It refuses stock
v1.13.0 and v1.13.1 unless the version carries a recognized `+lantern.<n>` or
`+pr1747-eval` repair label. Empty ranges and previews with no selected source
still stop before this check. This runtime guard is diagnostic only: newer and
other parseable versions are not certified by it, and every review still needs
the normal coverage and acceptance checks. The repository-private trial binary
is not an upstream release.

Before using the cached binary, verify both its hash and its reported version:

```sh
cached_ocr="/Users/roman/projects/lantern/.lantern-dev/d12-local-ocr/patched-ocr-v1.13.1-lantern.1"
test "$(shasum -a 256 "$cached_ocr" | awk '{print $1}')" = \
  "196ae2b7e62d9a7eaedd987f256aa1f5ea70d1a1f36148f9432bfce559caf4cd"
"$cached_ocr" --version
```

To use it for one review command without changing the global install or config,
create a temporary command-scoped PATH entry. The absolute `cached_ocr` path
below points to the primary checkout, so it also works when the command runs
from a worktree. Set `BASE_SHA` and `HEAD_SHA` to the intended frozen endpoints
first; `OCR_NO_UPDATE=1` keeps this selected runtime fixed for the command. The
same PATH approach works for grouped review commands.

```sh
(
  cached_ocr="/Users/roman/projects/lantern/.lantern-dev/d12-local-ocr/patched-ocr-v1.13.1-lantern.1"
  ocr_override="$(mktemp -d)"
  trap 'rm -f "$ocr_override/ocr"; rmdir "$ocr_override"' EXIT
  ln -s "$cached_ocr" "$ocr_override/ocr"
  OCR_NO_UPDATE=1 PATH="$ocr_override:$PATH" node scripts/review-slice.mjs \
    --from "$BASE_SHA" --to "$HEAD_SHA"
)
```

## Interpret the measurements

The verified patched CLI completed one selected W02l source file with exact
coverage, no findings and no tool failures: 353,963 total tokens in 126 seconds.
The controlled 16k context-ceiling comparison also completed: 353,472 tokens in
133 seconds. This does not establish a meaningful speed or cost improvement.
The apparent earlier post-fix failure ran stock v1.13.0 after updater replacement;
it is not valid evidence against the patched binary.

Automated review of the Go repair itself was incomplete: repeated context
cancellations, then explicit interruption after 5m47s; zero completed selected
files and 415,130 tokens. The draft PR discloses this and AI assistance, and needs
personal contributor inspection before requesting maintainer review.

Global `max_tokens` is a **per-group context ceiling**, not cumulative review
spending. The user changed it from 1,000,000 to 500,000. Compression starts around
60% of that ceiling (300,000 context tokens), while Lantern separately uses
`--max-tokens-budget 5000000` for cumulative tokens per invocation (raised by the
user in `1fec26f`). A prior costly
review reached only about 54k context, so halving the global ceiling is not proof
of halved spending. Preserve the user's setting; budget exhaustion and timeout
remain incomplete review.

This tooling repair and single-file probe do not complete W02l review, close W02,
or increase production readiness. Finish exact remaining source coverage and
stable acceptance gates separately.
