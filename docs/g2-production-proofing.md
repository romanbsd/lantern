# G2 production-proofing drill

## Disposable Ubuntu native-host rehearsal

Before using a real VPS, run `bash scripts/vps-e2e.sh`. The harness pulls the
current official `ubuntu:latest` image, builds Lantern for Linux, starts one
privileged Ubuntu container with systemd and PostgreSQL on that same host,
provisions roles and schemas, and starts the same four native
systemd units used by the VPS deployment. It checks the migrated local
database, private health, the Eve fleet endpoint map, rendered CMS admin HTML,
disposable first-user registration/login and persisted user record, and recovery
after PostgreSQL and RunWisp restarts followed by a 30-second stability check. Test
passwords are generated per run; no live provider key is needed or used.

Docker with enough free space for the release build is required. `--skip-build`
reuses locally tagged images during debugging; `--keep` retains only that
uniquely named Compose project for diagnosis. Without `--keep`, the harness
removes its disposable container and database. This is an end-to-end
native-process **rehearsal**, not proof of a real VPS, public proxy/TLS,
backups, live integrations, or the G2 operator drill below.
Run only one rehearsal at a time: each one starts eight Eve roles, and parallel
full fleets can exhaust a small Docker VM's memory. If using `--keep`, stop and
remove that disposable project before starting another.

Status: verifier implemented; no live drill has passed yet.

This drill is the release gate between the locally implemented owned-content
loop and store mutation work. It requires one application's real records from
one bounded drill window. A green test database is not evidence for this gate.

## Native VPS preflight (read-only)

After deploying the native systemd units, run this **on the Linux VPS** from
`/opt/lantern/current`:

```bash
pnpm preflight:g2
```

The JSON report checks that the four Lantern units are active and enabled;
the server, worker, and schema-backed CMS readiness endpoints respond on
loopback; the generated Eve endpoint map contains the first eight marketing
roles with credential-free loopback URLs; every Eve health endpoint responds;
and all expected TCP listeners are bound only to loopback. Set
`LANTERN_EVE_ENDPOINTS_JSON` only if the generated endpoint map is installed
outside its default path. The script only reads systemd, `ss`, the generated
map, and private HTTP endpoints. It does not load or print credentials, change
service state, or call external providers. Exit `0` means preflight passed;
exit `2` returns a failed report. A failed report must be repaired before the
live drill, but even a passing report is **not** G2 evidence: retain it beside
the separate VPS/process, provider, public-URL, and database-lineage records.

## What the verifier proves

`pnpm proof:g2` reads Lantern's authoritative PostgreSQL database and checks:

1. A completed Eve marketing-role run has a provider session and turn, a
   settled cost row, and evidence causally linked to the run.
2. A RunWisp `agent.runtime.restarted` audit event occurred after a run started
   and before the same Eve run completed; its binding changed after restart.
3. Exact-digest approved Payload publish and compensating unpublish actions
   both succeeded in order, with publication events and evidence. Both events
   must refer to the same draft and provider document.
4. A completed GA4 or Search Console run wrote a run-linked raw artifact and a
   healthy cursor. Zero observations is accepted as `no_data`; absence of the
   artifact or cursor fails.

Every lookup is constrained to `applicationId` and records created after
`startedAt`. A missing or mismatched reference fails the report.
Fleet restart audits may be global (unscoped), but an audit explicitly scoped
to another company, application, or run is rejected. Its recorded RunWisp
service name must match the Eve role binding.

The verifier cannot prove which environment owns the database, independent
public URL reachability, or the VPS process event by itself. Retain sanitized
RunWisp, provider, HTTP, and deployment output beside its JSON report. Never
submit fixture IDs.

## Run the drill

Use a low-risk application and content item. Record the UTC start time first.

1. Run a small credentialed Eve marketing task through Lantern. Record its run
   ID after completion and confirm the dashboard shows cost and evidence.
2. Start another bounded Eve run, restart its role from Agents while active,
   and wait for the same run to complete. Record its run and restart-audit IDs.
3. Publish a reviewed Payload draft through the normal preview and approval
   flow. Verify its public URL independently, then approve the compensating
   unpublish. Record both action IDs.
4. Queue one configured GA4 or Search Console collection from Measurement and
   wait for completion. Record its run ID. Empty upstream data is `no_data`, not
   an invented zero.
5. Create a reference file outside the repository:

```json
{
  "applicationId": "11111111-1111-4111-8111-111111111111",
  "startedAt": "2026-09-07T10:00:00.000Z",
  "eveRunId": "22222222-2222-4222-8222-222222222222",
  "restartRunId": "33333333-3333-4333-8333-333333333333",
  "restartAuditEventId": "44444444-4444-4444-8444-444444444444",
  "restartAgentKey": "researcher",
  "publishActionId": "55555555-5555-4555-8555-555555555555",
  "compensationActionId": "66666666-6666-4666-8666-666666666666",
  "collectorRunId": "77777777-7777-4777-8777-777777777777"
}
```

6. Run the read-only verifier against the control database:

```bash
pnpm build
DATABASE_URL='postgresql://...' pnpm proof:g2 -- /secure/path/g2-references.json
```

Exit `0` means all PostgreSQL lineage checks passed. Exit `2` means a report
was produced but a check failed. Parse, configuration, connection, and query
errors remain errors.

## Gate decision

The [W03a delivery checks](slice-w03a-public-delivery-proof.md) require persisted
public-page observations tied to the approved canonical URL and provider document.
Publication must be indexable HTML; compensation must confirm 404 or 410, not an
outage or access denial. Missing or malformed observations fail closed. These
adapter observations do not replace the independent public-URL inspection above.

G2 remains open until the report passes and an operator reviews the separate
real-service/VPS evidence. Record the result as `real-service tested` or
`end-to-end exercised`; do not call it `production proven` until production
history supports that claim.
