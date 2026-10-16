# Shared local development board

One canonical board: `/Users/roman/projects/lantern/kanban`, initialized with
installed `kanban-md 0.39.0`. No account, server, MCP or background process is
needed. The board's configuration and Markdown tasks are local operational data,
ignored by Git so lease/progress updates cannot change a reviewed source range
or invalidate a validation run. Never create another live board in a worktree.

## View progress

```sh
kanban-md tui --dir /Users/roman/projects/lantern/kanban
kanban-md board --dir /Users/roman/projects/lantern/kanban
kanban-md list --dir /Users/roman/projects/lantern/kanban --status todo --unblocked --unclaimed
kanban-md context --dir /Users/roman/projects/lantern/kanban
```

The TUI auto-refreshes task changes. Commands can add `--json` for agent-readable
output. Gates G1–G6 are tasks 1–6; outcomes W01–W08 are tasks 7–14; task 15 is
accepted W02k; task **16 is W02l**, with separate review (#19) and integration
(#20) tasks. Its actual-worker local proof and current review evidence are in
[the W02l closeout](slice-w02l-deployed-worker-bootstrap.md#current-local-delivery--2026-10-16).
Do not infer a live-provider/systemd certificate from its local delivery.
Task #18 is accepted D12 review-context
tooling; #21 tracks [W03a delivery proof](slice-w03a-public-delivery-proof.md). Backlog
contains outcomes requiring further implementation planning or operational
authorization; it is not an unattended execution queue.

Initial accepted evidence is linked from task bodies, not inferred from status
totals. W01 is the one closed delivery target; W02k is an accepted local slice.
None of the six production gates has a closure certificate. These denominators
must remain separate. Historical slice details remain in their specifications;
the board is not a retrospective task for every old commit.

## Agent protocol

### Serialize writes on this Mac

A real concurrent smoke test of installed 0.39.0 produced two successful claims
for one task. Therefore **all CLI mutations must use the same OS lock**. Use
macOS's installed `/usr/bin/lockf`, keeping the lock file inode with `-k`:

```sh
export LANTERN_KANBAN_DIR=/Users/roman/projects/lantern/kanban
lantern_tasks() {
  /usr/bin/lockf -k -t 10 "$LANTERN_KANBAN_DIR/.lantern-cli.lock" \
    kanban-md --dir "$LANTERN_KANBAN_DIR" "$@"
}
```

Use `lantern_tasks` for create, pick, edit, move, handoff, archive, delete and
configuration changes. Never delete the persistent lock file, bypass the wrapper
or put a long-running TUI under this lock. `lockf` times out without executing the
command and releases the OS lock when the command exits. Read-only CLI views and
TUI observation may run directly. **Do not edit through the TUI while agents are
working**: TUI writes do not participate in this external lock. Human edits use
the same function. Three repeated locked two-process races produced one claimant
each; foreign-owner edits, renewal and handoff were also checked.

This workaround is specific to this computer. On another OS, verify an equivalent
shared filesystem lock before parallel use. An upstream upgrade is not proof
the race is fixed: repeat the same test before removing this rule.

### Claim and checkpoint

Use a unique session name, not a shared account name. For example, run
`kanban-md agent-name`, retain its result for this session, then:

```sh
export LANTERN_AGENT_SESSION="$(kanban-md agent-name)"
lantern_tasks pick --claim "$LANTERN_AGENT_SESSION" --status todo --move in-progress
```

Define the function above first. Picking under the shared lock claims and moves
one available task. The function's explicit `--dir` is
mandatory from all worktrees; automatic board discovery can select a different
directory. Do not blindly retry a mutation after an ambiguous response: inspect
`show`/`list --claimed-by` first.

For an explicitly assigned task or review handoff, claim that task with
`edit <id> --claim <session>` before editing. If another live claimant owns it,
stop; do not clear their claim or overwrite their files. Check the task's spec,
dependencies and parent exit. Missing dependency IDs are treated as satisfied
by upstream: verify every named dependency exists before declaring work ready.

At the start, append a timestamped note with the base commit, owned files,
worktree/branch, adverse cases and next action. At each phase boundary, record
what actually passed, failed or remains unrun, with accepted commit/report paths.
Do not put raw logs, provider responses or credentials in task bodies.

Claims expire after one hour. Renew at least every 30 minutes and before/after
long gates using `edit <id> --claim <session>`. Use a separate terminal for renewal
while a foreground check runs. If ownership expired or changed, stop source edits
and verify ownership before continuing. File claims coordinate cooperating local
agents; they are not security locks or distributed-transaction guarantees.

Active in-progress/review/validation columns require claim-aware mutations.
Review can be left unclaimed by an explicit handoff; a reviewer claims it before
work. These commands illustrate task 16 after it has been claimed:

```sh
lantern_tasks edit 16 --claim "$LANTERN_AGENT_SESSION" --append-body 'Checkpoint: record current commit, checks, blockers and next action here.' --timestamp
lantern_tasks edit 16 --claim "$LANTERN_AGENT_SESSION" --status validation
lantern_tasks handoff 16 --claim "$LANTERN_AGENT_SESSION" --note 'Record worktree/commit, completed checks, unresolved findings and exact next action.' --release --timestamp
```

Do not run the illustrative edits without recording the real checkpoint. For a
blocked handoff, add `--block` with a concrete reason. The next owner must inspect
that reason and clear it explicitly only when resolved.

### Closure

Implementation tasks close only after their stated exit: source integrated to
the intended branch, configured OCR complete with findings addressed, required
stable validation passed, and evidence linked. Docs-only setup needs CLI smoke
tests and formatting/diff inspection, not a fabricated full application test run.
After recording the evidence, use `lantern_tasks edit <id> --claim <session>
--status done`, then `lantern_tasks edit <id> --release`. Installed 0.39.0 rejects
`edit --claim` combined with `--release`; explicit handoff accepts both. Release
only your own completed task, never someone else's claim.

Outcome/gate tasks have independent exits. A child being done, all children being
done, or a good test count is not a live deployment certificate. Gate tasks also
require operational evidence and operator sign-off; a task claim grants no live
write, publication, spend or deployment permission.

## Maintenance and backup

- Add/change tasks through CLI; avoid hand-editing files held by another agent.
- Refine backlog into coherent operator outcomes and bounded specs before `todo`.
- Reconcile task evidence after merges. Keep docs as specifications and periodic
  readiness summaries; do not maintain another mutable status list in memory.
- Board changes are not synchronized through Git. Another machine needs an
  explicit transfer; copied boards are not a distributed claim authority.
- Back up the board with local computer backups or a quiescent archive:

```sh
cd /Users/roman/projects/lantern
mkdir -p var/development-backups
/usr/bin/lockf -k -t 10 kanban/.lantern-cli.lock \
  tar -czf "var/development-backups/kanban-$(date +%Y%m%d-%H%M%S).tgz" kanban
```

Pause board writers while taking/restoring an archive. Restore only after checking
for existing data and active agents; never overwrite a live board blindly. A new
checkout may have no board because it is ignored: restore the backup or explicitly
reinitialize/reseed once, then update the canonical path if this computer changes.

Hindsight retains decisions; the code graph supplies structure; Lantern's own
PostgreSQL/Mnemon/Payload remain runtime components, not this development tracker.
