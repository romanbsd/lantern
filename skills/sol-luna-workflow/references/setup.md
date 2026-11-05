# Set up a project

Keep one canonical profile and task board for each project. The skill is portable;
project paths and check/review recipes belong to that profile.

## Profile v2

Copy `assets/profile.example.json` into the project as `workflow.project.json`.
Set absolute `repositoryRoot` and canonical `boardDir`, plus the project's real
focused/acceptance checks and chosen review adapter commands. Execute helpers
from the profile's repository root; a mismatched cwd is refused.

`paths` is required:

```json
{
  "paths": {
    "artifactsDir": ".sol-luna",
    "boardLockFile": ".sol-luna-cli.lock"
  }
}
```

`artifactsDir` is a relative directory inside the repository. Ignore it and
`.worktrees/` in Git. The lock is a basename inside `boardDir`; every writer of
that board must use the same lock. If a board already has a lock convention,
configure that existing filename explicitly. Do not rename an active lock or
run writers with different locks. Helpers reject unsafe paths and symlink escapes.

The profile schema is version 2. Update existing profiles and generated worker
profiles before using the new helpers. There is no implicit old-path fallback.
For example, the Lantern project explicitly configures `.lantern-dev` and
`.lantern-cli.lock`; those are project choices, not generic runtime assumptions.
Keep an active run's paths unchanged until its closure.

## Check and use the profile

Resolve `workflow_skill` to the actual directory of the skill being used:

```sh
workflow_skill=/absolute/path/to/sol-luna-workflow
node "$workflow_skill/scripts/workflow.mjs" doctor "$PWD/workflow.project.json"
node "$workflow_skill/scripts/workflow.mjs" board "$PWD/workflow.project.json" board --compact
```

Use the locked board helper for mutations; it supplies the configured board
location. Do not pass a second `--dir`. Claim before editing and renew with
`edit <id> --claim <session>` at checkpoints. Keep the lock file.

The host selects the model. Instructions cannot switch the running model.
Use GPT-6.1-Sol for supervision and explicit GPT-6-Luna/high for bounded workers.
A review also needs an independent host-selected reviewer and the user's
applicable lane/model authorization. Profile configuration is not new permission
for publication, external messages or provider calls.

For parallel work use [parallel worktrees](parallel.md); for native preflight,
resumable checks and exact delegate proof verification use [verification](verification.md).
Follow the project's cadence for full acceptance; focused check receipts do not
claim integration, resource cleanup or release acceptance.

## Install or update

The initial installer copies the skill into a skills directory and refuses an
existing destination or recursive source/destination overlap:

```sh
node "$workflow_skill/scripts/install.mjs" /absolute/path/to/skills
```

For an update, first verify and review the source and identify all consumer
profiles. Preserve their actual artifact and shared-lock paths explicitly in v2.
Compare the installed copy with its recorded source before replacing it, preserve
unrelated edits, and verify the installed helpers against the project profiles.
Do not overwrite a concurrently changed installed skill or switch an active
project's coordination paths during the update.
