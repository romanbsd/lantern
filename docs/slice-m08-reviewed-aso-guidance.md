# Reviewed ASO guidance

The ASO and Release Manager role pack includes a short, independently worded
adaptation of two procedures from the MIT-licensed `vendor/aso-skills` source at
revision `4df730f456c21e42b9a2ea2be89fb32caf787728`:

- `skills/keyword-research/SKILL.md` — SHA-256
  `fb938fd60bf6010efd127086fcb4391186c67afa06f34f474a6965850459046b`
- `skills/competitor-analysis/SKILL.md` — SHA-256
  `3ae77742405904d712dc0ed675ca61c81f0113f8d16ee2af7f27b7b4de5ca49d`

The compiled metadata and instructions live in the immutable agent-runtime role
pack. Their content contributes to the existing role revision hash, so the
actual Eve instruction factory receives the same procedure and provenance that
the registry hashes. The runtime does not read the vendor checkout, files, or
network. This input-only guidance requires no new tool grants.

Deploying this pack changes the ASO role revision: finish or drain ASO sessions
bound to the prior revision first, or retain that revision for recovery. Existing
bound runs do not resume transparently under the new pack; the revision guard
remains authoritative.

The adaptation requires scoped current evidence, treats missing rank coverage
and unmeasured keyword metrics as unknown, compares only compatible cited
competitor evidence, and requires falsifiable proposals or bounded research/no
action. Missing, conflicting, stale, or malicious embedded content cannot
authorize an action. Deterministic policies, cooldowns, and approvals remain
authoritative. No copied source text or upstream schedule is embedded.

Tests establish source metadata, role isolation, revision binding, and delivery
through the production instruction factory. They do not establish model
behavior. Outcome-based evaluation, hysteresis, and live optimization remain
open work.
