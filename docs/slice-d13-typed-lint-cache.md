# D13: invalidate typed lint after workspace exports change

## Outcome and evidence

The cheap development check must stop replaying typed lint errors after rebuilt
workspace declarations change. The current cache is keyed by linted files and
ESLint configuration, while imported declaration files are external inputs.
On `092e808`, cached lint retained unresolved Apple screenshot exports after
the adapter build; identical uncached lint passed. Private evidence is retained
in the task 35 board handoff. These checks never grant slice acceptance.

## Bounded implementation

Reuse ESLint's maintained cache. Give its cache location a deterministic content
identity derived from every discovered workspace's built TypeScript declaration
files (`.d.ts`, `.d.mts`, `.d.cts`), package manifest and TypeScript configuration,
plus root TypeScript/ESLint configuration and the lockfile. Workspace-wide
invalidation is intentionally conservative because typed imports are transitive.
Include stable relative paths and presence/absence so adding or deleting an input
changes the identity. Ignore timestamps; unchanged bytes preserve cache hits.
Do not follow directory symlinks or traverse dependency/cache trees. Retain old
cache files for investigation; never delete another process's cache. Unexpected
filesystem failures remain explicit. No new dependency, provider call, database
operation, acceptance cache, or Turborepo task/command change is required.

Owned files: `scripts/dev-check.mjs` and
`scripts/test/development-workflow.test.ts`. Keep the existing cheap-check phase
order. Current workspace exports still must be built before typed validation.

## Adverse cases and acceptance

Use a tiny temporary workspace with real typed ESLint and an unchanged consumer.
First reproduce stale cached errors after adding a missing exported declaration;
then show the planned cache identity changes and actual lint passes. Reverse a
dependent exported type so uncached lint fails and show the new cache does too.
Assert unchanged declaration/config bytes preserve identity and a real warm cache
hit; a content change, new/deleted declaration or manifest/TS config change must
invalidate. Include symlink exclusion and deterministic traversal order. Fixtures
must satisfy unrelated parser/runtime preconditions and assert actual lint output.
Run focused development-tool tests and formatting/lint, commit scoped source,
complete configured original/fix OCR and full serialized integrated acceptance.
