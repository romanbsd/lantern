# Pilot measurement continuity

Lantern must distinguish an operational collector from a measurable experiment.
A successful fetch does not establish coverage, and missing observations are not
zero activity. Existing experiment criteria, source meaning and approval remain
authoritative when a provider changes its reporting surface.

## Verified source boundary

On November 5, 2026, Mycologist's retained acquisition export and its canonical
observations ended on October 28. Independent checksum verification and CSV
parsing found 26 source rows, none from the experiment's October 30 start or
later. The signed-in Play Console's **legacy Store listing acquisitions**
Statistics report also ended October 28, although the selected report window
extended through November 4. This supports a source-data gap; it does not
establish a Lantern parsing defect or prove the provider permanently stopped
reporting. Other Statistics metrics had newer dates and are separate evidence.

Private, sanitized verification receipts are retained under
`.lantern-dev/measurement326/`; they are not application configuration or a
second task-status store. Recheck the current source before relying on this
dated finding. The original acquisition experiment keeps its metric, baseline,
window, sample requirement, target and original publication binding. Its
reporting deadline still governs its eventual outcome; UI improvements do not
complete that outcome or restart the experiment.

## Reporting refresh and operator understanding

The existing listing-intent importer remains the sole mutation path. A scoped
batch UI may orchestrate up to three independent preview/import commands, with
one explicit application/package and unfiltered-report confirmation. Each file
retains its own bytes, preview digest, request identity, receipt and audit.
There is no combined synthetic CSV or implicit population join. The CSV itself
does not certify application or filter identity; the operator attests them.

Import sequentially and stop at a failed or ambiguous response. An explicit
retry recovers the same request identity and skips confirmed successes. Block
duplicate submissions and prevent an application change from continuing an old
queue or displaying old receipts in the new application's view. Batch import is
a usability improvement, not an automated data collector.

Measurement cards show familiar counts, percentages, reporting dates and source
freshness, retaining exact provenance in expandable details. Current-cycle
progress must describe unlinked stages as unlinked; absence from that list does
not prove historical work never happened. Keep existing saved proposal,
experiment and run links without inventing historical completions.

## Next independent feature: prospective intent proposal

The saved intent observation protocol is descriptive evidence, not an approved
experiment. Install clicks are not acquisitions. A separate prospective proposal
must be recorded before its action and measurement window. It must not rewrite
the old experiment, backdate success criteria or claim causal lift from an
observational pre/post comparison.

The bounded next slice should consume the current, application-authorized
protocol through the canonical lifecycle service and produce one reviewable
draft with:

- A falsifiable hypothesis, the exact proposed listing change, baseline source
  IDs and a clear explanation of why the change follows from that evidence.
- Explicit metric meaning, reporting timezone and population; no summing daily
  unique visitors into period-unique users or mixing filtered series.
- A justified target, traffic requirement, duration, failure conditions and
  decision method. If the evidence cannot support these, record the missing
  evidence and next collection step rather than inventing statistical power.
- Separate approval binding the exact proposal and predeclared parameters.
  Draft preparation must not publish, launch, spend or expand controls.
- Deterministic measurement of eligible closed reporting days, honest missing
  coverage, and an outcome that preserves attribution uncertainty. Feed the
  resulting evidence into the next decision instead of merely scheduling more
  agent activity.

Before implementing that slice, inspect the existing statistical and lifecycle
seams and bound the owned paths. Test stale/superseded protocol refusal,
cross-application isolation, proposal replay, approval mismatch, low traffic,
missing days and preservation of the original acquisition experiment. Supported
read-only reporting should run automatically; when a Console-only export is
required, proactively request that specific refresh through the existing
operator-request path. Do not imply that a public API provides private Console
metrics.
