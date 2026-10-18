# Setup and use

Requires Node.js 24+, Git, Codex signed in with access to GPT-6.1-Sol and
GPT-6-Luna, kanban-md, OpenCodeReview with its configured provider, and a local
macOS or Linux filesystem with the appropriate OS lock utility. The helpers have
no npm dependencies. Jev uses `TYPESAFE_API_KEY` from the launching environment;
never put it in a file, prompt, command argument or board card.

## Install once

From the bundle's repository:

```sh
node skills/sol-luna-workflow/scripts/install.mjs
```

Default destination is `$CODEX_HOME/skills/sol-luna-workflow` or
`~/.codex/skills/sol-luna-workflow`. For project-local discovery use an absolute
path to `<project>/.agents/skills` as the installer argument. Existing installs
are refused; inspect/diff and deliberately replace an old version for an upgrade.
Start a new Codex session to load the skill. Installation does not change Codex
configuration, authentication, permissions or any other skills.

Install/reuse `kanban-md`, `typesafe-ai`, `codebase-memory` when available and the
mandatory `opencodereview` skill through your existing trusted skill sources. OCR
must be configured, not merely present on PATH. Its bundled helper dependencies
may require `npm ci --ignore-scripts --prefix <ocr-skill>`. Follow that skill's
instructions; do not copy its implementation or change provider/model settings.
Lantern already has a project wrapper and must use it.

## Project profile

For Lantern use `workflow.lantern.json` at its main checkout. For another project,
copy `assets/profile.example.json` to a versioned local project profile, replace
projectId, repositoryRoot, boardDir, focused/acceptance and OCR argv arrays.
Commands are documented check recipes; the helper does not execute check arrays
or interpret shell strings. Replace `<base>` with the fixed commit in each OCR
invocation. Checks must implement the project's actual acceptance, including
relevant SQL/service suites; the generic example cannot infer those.

Absolute paths intentionally prevent accidental board discovery in worktrees.
For each worktree use a local profile copy with its own repositoryRoot and the
same canonical boardDir. Do not commit another machine's local profile changes.
Unknown/malformed configuration and wrong checkout must fail before mutation.

On an existing project reuse its board. For a new project explicitly select the
canonical directory and initialize once with `kanban-md init --dir <board>
--name <project>` under the same OS lock protocol. Never initialize over an
existing board. On Linux the persistent lock filename remains
`.lantern-cli.lock` for compatibility with the wrapper; every writer must use
`flock` on that same file. Do not mix lock protocols across OS/network mounts.
This workflow does not synchronize boards across computers.

```sh
cd /Users/roman/projects/lantern
node skills/sol-luna-workflow/scripts/workflow.mjs doctor workflow.lantern.json
node skills/sol-luna-workflow/scripts/workflow.mjs board workflow.lantern.json board --compact
```

Doctor is offline, detects presence/configuration prerequisites and key presence
without exposing values. It does not prove model access, provider connectivity,
claim-race correctness on another OS, or passing acceptance commands. Verify those
separately. A worktree mismatch requires fixing the profile, not weakening the check.

## Start a feature

Select GPT-6.1-Sol in Codex, or launch:

```sh
codex -m gpt-6.1-sol -C /Users/roman/projects/lantern
```

Prompt:

> Use $sol-luna-workflow with workflow.lantern.json to implement <outcome>. Research
> existing tools first. Sol writes the spec and supervises fresh GPT-6-Luna high
> workers. Track work on the canonical kanban board; use Jev for advisory routing.
> OpenCodeReview is mandatory for every committed implementation and fix range.
> Complete the project's acceptance and integration exit before marking done.

Model names are explicit, not aliases. A client that cannot choose Luna must
surface the limitation. Do not silently execute the worker on the parent model.
Profiles document the expected routing; the skill's explicit spawn enforces it.

## Parallel implementation

For concurrent workers, follow [parallel worktrees](parallel.md). Sol establishes
shared contracts and ready child cards, then uses `worktrees.mjs create` to
provision a separate branch, checkout and profile per claimed child. Every worker
uses its generated profile with the same canonical board. Build/install per
checkout, serialize shared fixtures and integrate reviewed branches one at a time.

## Synthetic Jev probe

Create a private ignored directory, copy the decision example and change its
projectId to match the profile. Keep synthetic content for an initial probe.

```sh
node <skill>/scripts/workflow.mjs decide <profile> <state.json> <new-receipt.json>
```

This is one billed request with four independent questions; there are no retries.
Exit 0 means valid advice or a deterministic local review route was recorded;
review phase writes `skipped`/`deterministic_review_route` without a provider call
or API key. It does not grant OCR acceptance. Exit 2 means Sol escalation (inspect the
receipt), exit 1 means refusal/setup failure. No receipt or exit status accepts a
slice. Receipts are owner-only and exclusive: do not delete/reuse one to recover
an uncertain call. Service failure leaves ordinary supervised work possible,
with the missing advice stated explicitly and all gates intact.

## Validate and maintain

```sh
node --test <skill>/tests/*.test.mjs
```

Run the skill-creator validator when editing the skill. Evaluate representative
real tasks with Sol dispositions before tuning Jev thresholds/model/question
definitions. Keep records scoped to the project. Compare reuse/rework, elapsed
time and cost against an ordinary supervised slice before claiming improvement.
