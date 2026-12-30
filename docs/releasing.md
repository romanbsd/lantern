# Preparing a public source release

Use a clean checkout of the proposed revision. A source release, a working
container build and [production acceptance](g2-production-proofing.md) require
different evidence. Record the commit, platform, commands, outcomes and known
limitations for each claim.

## Before making a repository public

- Review the exact branches, tags, Git history, large files, fixtures, patches,
  product packs and upstream notices being shared. Scan the full outgoing
  history and submodules for secrets. Review matches privately, including test
  recordings and personal data. Rotate any exposed credentials before publication.
  An ignore rule applies only to untracked files.
- Publish from Git-tracked source. A local working directory can include live
  environment files, worktrees, private plans, agent state and database backups.
  Check `git status --short` and `git diff --check`. Keep local evidence and
  unredacted diagnostics out of public artifacts.
- Compare [provenance](../THIRD_PARTY.md) and notices with
  [the pinned repositories](../.gitmodules). In particular, resolve the
  **mcp-factory license** item before distributing the worker. Verify the
  license at the exact revision that an anonymous clone receives. If the pin
  changes, update the provenance table, build references and provider guide.
- Confirm that the repository URL, issue tracker, code owners, private security
  reporting and vulnerability contact work from a non-maintainer account. Check
  the default branch against [CI](../.github/workflows/ci.yml).

## Rehearse outside the maintainer checkout

1. Clone recursively over HTTPS without saved credentials. Check
   `git submodule status --recursive` for missing, conflicting or moved pins.
   Also check the pinned source fetches in the [Dockerfile](../Dockerfile).
   A source archive of the parent alone omits the contents of Git submodules.
2. Run `node scripts/check-doc-links.mjs` and follow the
   [first-run guide](getting-started.md) from scratch. Record the expected
   configuration blockers, then verify the reviewed setup, first login,
   service health and shutdown on disposable data.
3. Follow [the contributor build and tests](../CONTRIBUTING.md). Record skipped
   database suites, advisory findings and provider tests separately. Confirm
   that a fork pull request can run CI without private automation credentials.
4. Check that a second operator can recover the instance from the documented
   [backup procedure](operations-runbook.md). Before publishing binaries or
   images, include the matching source revision, build instructions, license
   and notices. Check [the security policy](../SECURITY.md) for supported versions.

## Describe the release

List the narrowest claim each check supports. For example, a replay exercises
a stored response, a health check reaches a service and a live read verifies a
specific credential and provider operation. A successful read cannot vouch for a
write. Record outstanding evidence with the affected operation and link the
runbook for recovery. Keep live credentials and raw responses private.
