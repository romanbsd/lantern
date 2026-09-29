# L00-S02 — Supervised Mycologist first-use pilot

Status: drill exercised through `5dac72e`, with closeout required. Payload sign-in, the Mycologist
ceiling, the public US market map, the evidence-linked opportunity and
hypothesis, and a researcher turn that cites the market observation were
completed. This is not a passed pilot and
not a claim that G2 production proofing is complete. Evidence:
[l00-s02-supervised-mycologist-pilot](pilot-evidence/l00-s02-supervised-mycologist-pilot.md).
The remaining work is scoped in [L00-S02b pilot closeout](parallel-slice-l00-s02b-pilot-closeout.md).

## Outcome

An operator starts the current stack from a clean checkout, signs in to the
database-backed Payload dashboard, configures Mycologist with a small
application-specific ceiling, collects one public App Store market observation,
and records one evidence-linked opportunity and falsifiable hypothesis. One
bounded, credentialed Eve marketing-role turn must leave a visible run, settled
or explicitly estimated cost, and traceable evidence. The operator records
friction and fixes only defects that prevent this path or violate an invariant.

The pilot uses public market data and a private dashboard. It must not publish,
change store listings, send messages to users, spend on ads, or enable
unattended external mutations.

## Preconditions and ownership

- Use a dedicated disposable Compose project and database volumes. Do not
  reset or remove the existing `lantern-local` volumes. Preserve the modified
  `vendor/mcp-factory` submodule.
- Use the pinned pnpm version, initialize submodules, and run a clean-checkout
  install/build/quality gate before blaming runtime failures on the product.
- The operator supplies local secrets and an `OPENAI_API_KEY` outside Git.
  Confirm model availability and current token prices before a billable turn;
  do not log or paste credentials into evidence.
- The operator chooses the Mycologist pilot ceiling (the runbook suggests
  USD 5–20) and explicitly approves the bounded model call. Keep Spore and
  other applications inactive for this exercise.
- The implementer owns a new sanitized evidence report under `docs/pilot-evidence/`,
  corrections to `docs/operational-pilot-launch-plan.md`, and narrowly scoped
  application/test fixes revealed by the drill. Do not redesign the fleet,
  domain model, or integrations merely to make the report look green.

## Execute one vertical path

1. Run `pnpm install --frozen-lockfile`, the documented production build, and
   `./scripts/quality.sh` on the exact commit under test. Record their exit
   codes and commit hash. If the bootstrap order is unreliable on a clean
   checkout, fix and test that order.
2. Start the disposable stack with `./scripts/docker-local.sh` using a unique
   Compose project name. Verify Payload migration success, CMS
   `/internal/readyz`, first-user creation or existing-user sign-in, and an
   authenticated dashboard read. A health badge or `/admin` HTTP 200 alone
   does not pass this step.
3. In Mycologist Setup, review the product profile, store identifiers and
   locale. Set a low per-application ceiling; leave publishing, paid media,
   releases, and other consequential mutation controls disabled. Verify that
   the dashboard displays the saved controls and budget.
4. Verify RunWisp and the responsible Eve role are healthy and reachable using
   the operator Agents view and the documented `eve-fleet` diagnostics. Start
   one tightly scoped research/growth turn. Record run ID, role, model,
   reservation/settlement or explicit estimate, status, and evidence IDs.
   Cancellation/failure must remain visible; do not silently replay an
   ambiguous provider call.
5. Create an application-scoped `app-market-mcp` public connection with no
   secret reference. Collect one `US` market map for `mushroom growing` (or
   another recorded Mycologist term). Verify source, observation time, raw
   artifact/digest, application scope, and visible evidence in Payload.
6. From that observation, record one opportunity citing evidence and one
   hypothesis with target audience, proposed change, metric direction,
   measurement window, assumptions, and failure condition. If the workflow
   lacks a necessary operator action or validation, implement the smallest
   shared-service fix and add a behavior-rich regression test.
7. Inspect the run, evidence, opportunity, hypothesis, cost ledger, and audit
   trail independently of the UI where practical. Record any discrepancy as
   a defect; do not infer persisted domain state from a toast or HTTP status.

Do not fabricate a measured outcome. If no real post-action metric exists yet,
end with a pending measurement and name the later G2 evidence required to close
the loop. A market observation is not an attributable outcome.

## Verification and evidence

The sanitized report must include the exact checkout commit, Compose project
identity, image IDs, database provenance, command/exit summaries, operator UI
steps, record IDs, and redacted log references. Separate **passed**, **failed**,
and **not attempted** checks. Include at least these negative checks:

- a missing or failed Payload migration prevents CMS readiness;
- another application cannot see or use Mycologist's connection, run, evidence,
  budget, opportunity, or hypothesis;
- a proposed consequential action cannot execute with pilot mutation controls
  disabled;
- budget exhaustion or absent model pricing refuses a new billable turn;
- no secret, raw provider payload, or sensitive user data appears in logs or
  the committed report.

Run focused tests for any fix, then `./scripts/quality.sh`, production build,
and relevant real-PostgreSQL suites. Run `ocr review` after code changes with
the repository's configured provider/model and address actionable findings;
obtain the required authorization before sending private source to an external
review provider. A documentation-only evidence update may use `ocr review
--preview` to establish whether there is a reviewable diff.

## Exit and handoff

This slice passes when an actual operator completes the path above and the
committed, sanitized report supports each claim. A credential or local Docker
daemon blocker is reported as **blocked**, not replaced with fixtures. If a
step fails, deliver the smallest reproducible fix plus a rerun; do not mark
the pilot passed until the production-shaped path works.

L00-S02 does **not** close G2-S00. The subsequent live-proof slices still need
mid-turn/clean-VPS RunWisp recovery, approved Payload publish and compensating
unpublish with public-URL evidence, and a live GA4 or Search Console ledger
write. See [G2 production proofing](g2-production-proofing.md).
