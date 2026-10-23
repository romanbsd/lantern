# Make the supervised pilot easier to start and repair

The pilot remains paused. Tomorrow is a planning date, not permission to call
providers, enable schedules, publish, or spend. Preparation and diagnostics must
not grant that permission implicitly.

## Lessons from the first onboarding

- Service health did not establish application readiness, usable provider access,
  or permission to run. Show these separately; an aggregate budget is not a new
  workspace spending limit.
- Editing the entire application profile as JSON required internal schema and
  policy knowledge. Offer ordinary fields, with advanced JSON retained. Do not
  manufacture policy revisions just to make a checklist green.
- A connection had to be created enabled and then disabled for preparation.
  Saving a staged connection should not authorize its use.
- Relative overview links dropped the application ID. The existing UI branch
  already fixes these links and improves confirmations and ambiguous retries;
  reconcile it rather than implement competing controls.
- Direct automated navigation redirected to login, while in-app navigation and
  browser back reused a valid session. The cause is unproven. Reproduce before
  changing authentication; never disable CSRF to make an automation check pass.
- The proxy lost the forwarded port, and concurrent Compose restart broke the
  shared RunWisp network namespace. Those bugs are fixed in the accepted baseline.
  Keep port/origin and ordered-restart regression checks.
- Fake backup command success did not prove real CLI compatibility. The encrypted
  backup and isolated two-database restore were exercised locally. Keep testing
  actual deployment paths, not only command snapshots.
- Git HEAD and running images can differ. A private diagnostic snapshot should
  identify both, remain available when CMS is down, and never dump credentials.

These are verified onboarding observations, not evidence of live-provider or
production success. The task board owns current delivery status.

## Delivery slices and seams

### Reconcile the existing UI

Review the exact branch containing task 216, preserve its work and claim, and
integrate through the parent delivery batch. Check confirmations, stale controls,
application-scoped links and retained ambiguous-retry identities together. Do not
close another agent's card without its handoff and acceptance evidence.

### Guided profile

Reuse `ApplicationConfigurationSchema` and the canonical
`application.configuration.update` command. Add a component and pure conversion
helper, then replace only the old JSON form after UI reconciliation. Ordinary
fields cover lifecycle stage, package identifiers, the first goal, and explicit
product-policy/marketing-role references. Explain what references mean. Preserve
additional goals, version references, repositories, analytics and unknown UI fields
that the canonical schema permits. Advanced JSON stays available and synchronized;
invalid JSON must not be discarded by switching views. Never activate, enable a
control, create a connection, call a provider or schedule work from profile save.

Own paths: `apps/cms/src/components/ApplicationProfileForm.tsx`,
`apps/cms/src/operator-ui/application-profile.ts`, dedicated profile tests; parent
owns the small `OperatorSetup.tsx` wiring after reconciliation.

### Private local diagnostic snapshot

Add `scripts/pilot-diagnostics.mjs` and a dedicated test suite. Reuse the Compose
project/env conventions and offline doctor. Allowlist metadata: source commit,
known service state, health, restart count and immutable image ID. Use bounded
process timeouts and output sizes, no shell interpolation, no raw logs, env,
labels, inspect objects, provider bodies or arbitrary command errors. Unknown or
failed checks remain explicit fixed reason codes and make the result incomplete.
Create a new owner-only artifact exclusively, refuse symlinks/overwrites, and do
not mount the Docker socket into the dashboard. This is a host repair tool, not
another control plane or an assertion that provider access works.

### Prepare-only connection, auth drill and local patch procedure

Separate follow-ons cover disabled initial connection creation, a reproducible
authenticated navigation drill, and safe code-only maintenance. Freeze each exact
service/contract seam before promoting its card from backlog. Reuse existing
integration commands, ordered `docker-local.sh restart`, encrypted backup
rehearsal and deployment safeguards instead of another orchestrator. Treat DB
migrations as a separate irreversible-risk boundary, never an automatic rollback.

## Adverse cases to prove before release

| Trigger                                      | Expected behavior                                                     | Evidence                                        |
| -------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------- |
| Edit first goal or platform                  | Other profile fields/goals preserved                                  | Independent conversion and component assertions |
| Malformed advanced JSON                      | Visible validation error; no mutation or silent replacement           | UI refusal test                                 |
| Ambiguous submission                         | Same logical request identity retained; duplicate submission disabled | Transport failure/retry test                    |
| Missing policy reference                     | Explain missing input, never invent an approved policy                | Validation/refusal test                         |
| Secret-bearing Docker output or error        | Only allowlisted metadata/static reason codes saved                   | Hostile-output diagnostic test                  |
| Timeout, malformed output or missing service | Incomplete receipt and nonzero result, not ready                      | Failure-path diagnostic tests                   |
| Existing or symlink output target            | No overwrite or secret exposure                                       | File-system refusal and permissions tests       |
| CMS unavailable                              | Host diagnostics still work; no application-provider call             | Local CLI drill                                 |
| Runtime repair                               | Existing controls/caps remain unchanged; no ambiguous action replay   | Readback and ordered-restart regression         |

## Operating feedback and incident handling

During the supervised run, create a canonical kanban story for recurring friction
or an independently useful improvement, with sanitized scope, reproduction,
impact and acceptance. Do not interrupt every run for cosmetic refactoring.
Verified bugs/crashes take priority: contain unsafe work using existing controls,
preserve request/run/application IDs and safe evidence, fix and test the real
production path, review the committed patch, then perform a bounded repair.
Never retry an uncertain external mutation simply to clear an error.

For a repair record source and image IDs, symptoms, affected scope, backup and
validation receipts, and remaining uncertainty. Do not put credentials, raw
provider/customer content or full logs on the board. If authority or a safe
recovery path is missing, leave work paused and ask the operator.

## Acceptance and limits

Use two isolated GPT-6-Luna implementation workers at most. Sol owns shared seams,
review, integration and operational authority. Use focused checks per slice,
independent committed-range review with excluded tests/docs inspected, and one
stable combined build/serialized PostgreSQL/quality gate before deployment.
Record actual checks, review findings and unavailable usage honestly. A passing
local drill is not live-service testing. Jev advisory budget: at most one bounded
sanitized planning request for this batch; no automatic retries.
