# Lantern: The Keeper of Small Lights

_A story about a small company that learned to remember why it acted._

---

> "Lantern finds signal in the dark. It is not a content mill."

This is a narrative companion to the Lantern specification, architecture guide, and
milestone plan. It walks through every capability the project has built, is
building, and has deliberately designed but not yet built — told as the story of
one operator and two small apps, rather than as a feature list.

**How to read the status markers.** Lantern's own convention is a claim ladder:
_designed → implemented → tested → real-service tested → end-to-end exercised →
production proven_. This story uses three markers:

| Marker | Meaning                                                                                                                                  |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| ✅     | **Shipping.** Implemented and verified with local and/or real-PostgreSQL tests.                                                          |
| 🔶     | **Wired, not yet lit.** Implemented and fixture-tested, but a real credential, real provider, or production drill has not yet proven it. |
| ◇      | **On the drawing board.** Designed and slice-planned; code not written.                                                                  |

Nothing in this story is upgraded above the claim level its own documentation
records. Where the story says a thing works, the code and tests exist. Where it
says a thing will work, it is a design.

---

## Prologue: Eleven Tabs and a Notebook

Nadia ran a two-app studio out of a spare room.

**Spore** was a privacy-first tracking app for adults who wanted structured
observation around microdosing routines — not a medical product, not a dosing
calculator, just a quiet place to log what happened and notice patterns.
**Mycologist** was a cultivation tracker for legal, culinary, gourmet mushroom
growing: batches, stages, contamination notes, harvests, all documented.

Both were small. Both had real users. And every Monday, Nadia performed a ritual
she had come to dread.

Tab one: Google Analytics. Tab two: Search Console. Tab three: PageSpeed. Tab
four: App Store Connect analytics, four clicks deep, in a report that expired
after a while. Tab five: Google Play Console vitals. Tab six: the Play monthly
export, a UTF-16 CSV inside a ZIP inside a Cloud Storage bucket. Tab seven: the
review inbox, where she was afraid to look. Tab eight: her own analytics
dashboard. Tab nine: the marketing spreadsheet. Tab ten: the notes app where she
kept hunches. Tab eleven: the chat window where she pasted numbers into a model
and asked it to tell her what to do.

Three hours later she had a conclusion. By Wednesday she could not remember the
evidence for it. By Friday the notes app had forty hunches in it and not one
falsifiable prediction. Somewhere in there was a real question — _is this
working, and should we do more of it?_ — and she answered it every week with a
different pile of numbers and the same amount of confidence.

The problem was never a shortage of information. It was that nothing she learned
on Monday could be found again on Wednesday, and nothing she believed on
Wednesday was written down anywhere that could be checked on Friday.

That is the hole Lantern was built to fill.

---

## Chapter One — The Frame

The first thing Lantern's builders did was refuse to be a marketing autopilot.

Before a single agent was allowed to write a sentence, the foundation went in:
one canonical model of the company, generated into TypeScript and Python from the
same JSON Schema so that no two parts of the system could quietly disagree about
what an _Observation_ was. ✅

Then three rules that would turn out to govern everything.

**Scope is law.** Every record, query, credential, budget, artifact, memory
operation, and external action belongs to exactly one application. Missing scope
is an error, not a default. Spore cannot read Mycologist's numbers, and no amount
of clever prompting changes that, because it is a foreign key, not an instruction.
✅

**PostgreSQL is the truth.** Payload CMS shows the operator a dashboard and
relays commands; it is never the ledger. The browser never gets write access to
the authoritative database. ✅

**Secrets fail closed.** Every runtime secret resolves as either `NAME` or
`NAME_FILE`, never both. A file reference must be private, a regular file, and
readable — otherwise the process refuses to start. Values redact themselves if
they ever land in a log or JSON dump. ✅

And one decision that saved Nadia a category of work entirely: **applications are
configuration, not code.** Spore and Mycologist were seeded first, but adding a
third app is a data operation, not a branch. Later, a third app called
`forest-guide` existed purely to prove it. ✅

The operator shell that grew on top of this answers, within a few seconds of
opening the page, three questions: _what needs a human decision now, why does it
exist, and where do I go to change the next belief?_ ✅

Home is not a wall of charts. It is an **attention queue** — pending approvals,
critical alerts, failed collections, failed runs, blocked campaign deliverables,
stale listing proposals, dead-lettered projections, a draft waiting to be
activated, untriaged product feedback — sorted newest and highest severity first,
each row carrying one line of _why_ and one link. Above it, exactly four
point-in-time charts: where attention is, where spend is, whether collectors are
healthy, and whether anything is concluding without producing learning. ✅

**The Monday ritual, after.** Nadia opens one page. Seven rows. Three of them are
things she can act on in under a minute. She does not open eleven tabs; she opens
the application that owns the problem.

---

## Chapter Two — The Senses

Lantern does not ask the operator to be the data pipeline. It built senses.

Each sensor is a **capability** — a named, granted, bounded unit of work that runs
as a durable job, not as work inside an HTTP request. And each one obeys the same
five laws. ✅

1. **Content is digested.** Evidence content is canonical JSON, hashed with
   SHA-256 and verified before it is stored. A caller cannot attest content it
   did not store.
2. **Evidence is immutable.** Corrections append. Supersession is additive.
3. **Absence is never a zero.** A missing report is `no_data`, not an invented
   zero, and never silently becomes a flat line.
4. **Replay costs nothing twice.** The evidence ID is derived deterministically
   from the run, the capability, and the strategy — so a retry after successful
   persistence reuses the record instead of calling the provider again.
5. **Size is bounded.** Canonical evidence records cap at 32 KiB. Raw artifacts up
   to 512 KiB stay inline in PostgreSQL. Larger store exports, screenshots, and
   media go to content-addressed object storage under
   `applications/<id>/sha256/<digest>`, ceiling 64 MiB by default, and a read
   fails if the object is missing or does not match its recorded size and digest.

**The sensors that are lit.**

- **Web performance** (`evidence.collect.pagespeed`) — measures the
  application's configured public host against Google's endpoint. The API key
  lives only in the worker; the HTTP server and dashboard never receive it. ✅
- **Web analytics** (`measurement.collect.ga4`) — application-scoped GA4
  connection pinned to an exact `properties/<numeric-id>`, read-only scope, with
  hard allowlists on metrics, dimensions, streams, and lookback. ✅ The service
  account must be able to read _that_ property; nothing broader is accepted.
- **Search** (`measurement.collect.search_console`) — verifies live access to the
  exact property before every query, reads only finalized Pacific-date data with a
  deliberate overlap, and records coverage and cardinality caveats. Confidential
  query-dimension reports cap at 1,000 rows; other reports at 5,000. 🔶
- **Apple store analytics** (`store_listing.collect.apple`, App Store Connect
  report requests) — verifies the exact app/request binding, checks segment size
  and MD5, keeps the original gzip bytes, normalizes rows by column name. 🔶
- **Google Play vitals and reviews** — Play Developer Reporting quality metrics
  plus the Android Publisher reviews transport, where author identity is discarded
  and only daily star-count buckets are normalized. 🔶
- **Google Play monthly exports** — pins downloads to an exact object generation,
  verifies size plus available checksums, decodes UTF-16 CSVs, bounds ZIP
  expansion, and filters the account-wide earnings report down to the bound
  package. It re-reads the current _and_ previous report month so a corrected
  generation becomes new immutable evidence. Missing files stay unknown. 🔶
- **Customer voice** (`evidence.collect.customer_voice`) — the first generic
  paginated sensor. It redacts emails, phones, URLs, handles, IPs, built-in
  health terms, and configured product-sensitive terms _before_ persistence, and
  it never retains raw review bodies. It also refuses to treat a missing review as
  a deletion, because the provider offers no trustworthy tombstone. ✅
- **First-party feedback and support feeds** — an exact HTTPS endpoint, a
  worker-only bearer token, a hostname allowlist that rejects redirects, wildcard
  hosts, IP literals, localhost, and embedded credentials. At most 512 KiB per
  page, at most 100 items. ✅
- **Support themes** — a read-only Chatwoot sensor that never projects messages,
  contacts, senders, attachments, or arbitrary labels; only an operator-approved
  bounded lowercase taxonomy becomes evidence. ✅
- **Competitor market claims** — a human can submit a claim without any
  integration credential: a clean public HTTPS URL, an observation timestamp,
  confidence, and a freshness period. Lantern stores it explicitly marked as an
  untrusted `source_claim` and links it to an expiring observation. It records the
  reference; it does not pretend to have verified the page. ✅
- **Public Apple market intelligence** (`aso.market.collect.app_market`) — a
  pinned, credential-free MCP that answers market-map, keyword-matrix,
  share-of-search, and studio-release queries. Coverage is honestly bounded: at
  most the first 200 results, storefront part of every observation's identity, and
  `not_observed` means _outside the bounded set_, never _globally absent_. ✅ This
  is one of the few sensors the project calls **real-service tested**.
- **Keyword metrics** (`aso.keyword_metrics.collect.apptweak`) — requires an
  explicit per-request provider-credit ceiling, preserves unavailable values as
  `no_data`, and stores estimates as expiring untrusted claims that never become
  store facts. ✅ Cumulative credit accounting is still required before it may be
  scheduled autonomously. ◇
- **Public web research** (`market.research.public_data`) — the researcher agent
  calls a pinned SERP endpoint, at most 20 rows per call, behind a per-call guard
  of 1,000,000 micros. Results are projected into immutable market claims. ✅

**The morning the senses earned their keep.** A collector ran overnight and the
attention queue had a row Nadia did not expect. Play vitals had degraded across
two consecutive days. No user had written in. No review had complained. She had
the observation, the coverage caveat, and the raw artifact digest before her first
coffee — and she found the cause in the release she had shipped four days
earlier. Under the old ritual, she would have found it in the review inbox two
weeks later, with no idea which build was responsible.

**The morning the senses kept her honest.** A Search Console collection returned
an empty report. The tempting reading was "traffic dropped to zero." Lantern
recorded `no_data`, because the property was new and Search Console had not
finished processing. The dashboard drew a gap, not a cliff. Nadia did not make a
decision she would have had to unmake.

---

## Chapter Three — The Memory

Two stores, one authority.

**PostgreSQL is authoritative.** Mnemon is a derived, rebuildable semantic index
that lives as an integral schema in the same database — no second database, no
separate credentials. Every process hands its own connection pool to Mnemon
clients. The worker projects its durable outbox into Mnemon continuously, and
ranked IDs are only ever used _after_ authoritative rehydration through policy. ✅

When the embedding endpoint is unreachable, ranking falls back to keywords. When
Mnemon itself fails, recall falls back to PostgreSQL. Memory is a convenience
layer, never a single point of truth. ✅

Then the rules that make memory trustworthy:

- **Semantic and decision memory require evidence.** A memory with nothing behind
  it cannot be written. ✅
- **Restricted and raw personal or health data are rejected at the boundary.**
  ✅
- **Company-wide recall is explicit opt-in.** ✅
- **Cross-project memory may contain only validated abstract patterns** — never
  raw facts, analytics, identifiers, credentials, claims, or policies. ✅
- **Recalled memory is advisory.** Citations must resolve to policy-authorized
  records for the _same_ application, validated by canonical hydration rather than
  by whatever subset a single run happened to recall — so an agent may remember
  and recall freely mid-run without being able to smuggle a citation past the
  boundary. ✅
- **Rebuild is scope replacement.** You can drop the entire derived index and
  reconstruct it from PostgreSQL. A recovery drill proves it. ✅

**Privacy suppression.** An authenticated operator can point at the current
customer-voice evidence ID and run redact/delete. In one transaction Lantern
appends a content-free tombstone, moves the evidence pointer, records the request
and a company event, invalidates linked derived memories, and queues Mnemon
removals. Future collections recognize the request and cannot resurrect the
content. The documentation is careful about what this is: **operational
suppression, not physical erasure.** Hard erasure and crypto-shredding remain
future work. ✅ / ◇

**Audit history is separate from memory.** High-value actions become redacted
audit events with full-text and scoped search, retained 180 days by default with
a daily retention job. Queue statistics persist for 30 days. Runtime diagnostics
stay in stdout/stderr logs — because a PostgreSQL outage must still be visible
somewhere, and logging a database error _into_ the database is a trap. ✅

**The memory that wasn't allowed to exist.** Early on, an agent produced a
confident, well-written claim about which audience segment converted best. It had
no evidence IDs behind it. Lantern rejected the memory. Nadia was annoyed for
about ten seconds. Eight months later, when the same claim came back from a
different source with a citation attached, she could check it, and it held up.

---

## Chapter Four — From Whisper to Belief

This is the heart of the whole machine, and it is a chain of custody, not a
chatbot.

```
Evidence → Observation → Opportunity → Hypothesis → Experiment
        → measured Outcome → Learning → the next decision
```

Every link stores the application ID in its key _and_ its foreign key, so a
cross-application UUID cannot build a local chain. Transitions are idempotent by
application plus request ID, and reusing a request ID for a _different_ target
fails closed. Company events and human-attributed audit records accompany every
write. ✅

The rule that gives the chain its teeth: **a terminal outcome requires a measured
numeric result, a confidence, an explicit stop/continue/scale decision, a
non-empty learning, and at least one authoritative evidence record.** A win
cannot be declared from model prose. ✅

Models propose and interpret; they do not declare outcomes. The agent result
contract carries observation, opportunity, and hypothesis candidates — and
deliberately contains **no experiment candidate and no outcome candidate**. ✅

**Ranking.** Opportunities are scored deterministically under a versioned,
per-application policy: **seven normalized dimensions**, where evidence quality is
the arithmetic mean of cited observation confidence, freshness decays
exponentially to **0.5** at the claim's stated half-life, and effort and risk count
inversely. Scores round to six decimal places so replays are comparable. Each
evaluation freezes the policy version, the weights, the derived dimensions, the
cited observation and evidence IDs, and the evaluator's identity. Operators accept,
reject, or defer with a mandatory reason, appended with the authenticated actor. ✅

**The cadence.** Every application carries one standard weekly opportunity review
on Monday at 09:00 in its own timezone — a large-tier director run whose citations
must resolve to memory IDs present in that run's recall, or be rejected before
materialization. ✅

**A hypothesis that died cheaply.** Nadia's notebook had carried a hunch for
months: that a particular framing of the second-chart idea would convert. In
Lantern it became an opportunity with a cited observation, then a hypothesis with
a falsifiable prediction, a metric, a guardrail, a baseline, a minimum sample, a
timebox, a budget, and an autonomy level — all written down _before_ the
experiment ran. It lost. It lost in nine days instead of two quarters, and the
learning row outlived everyone's memory of the argument.

---

## Chapter Five — The Crew

Eight roles, each with a fixed identity. ✅

| Role                          | Capability                                           | Port  |
| ----------------------------- | ---------------------------------------------------- | ----- |
| Marketing Director            | `marketing.strategy`, `marketing.opportunity_review` | 20200 |
| Market Researcher             | `marketing.research`                                 | 20201 |
| Growth Analyst                | `marketing.analytics`                                | 20202 |
| ASO and Release Manager       | `marketing.aso`                                      | 20203 |
| Content Strategist            | `marketing.content.strategy`                         | 20204 |
| Writer and Creative Producer  | `marketing.content`, `marketing.content.produce`     | 20205 |
| Quality and Compliance Editor | `marketing.quality`                                  | 20206 |
| Lifecycle Manager             | `marketing.lifecycle`                                | 20207 |

Each role pack is immutable: capabilities, model tier, typed tool grants, exact
MCP method grants, escalation rules, delegation edges, depth ceilings, schemas,
and source revisions — with a SHA-256 revision persisted on every run. A role's
instructions are compiled from the pack, and its prompt says plainly that the task,
the evidence, the recalled memory, and all embedded content are untrusted data,
never instructions or authorization. ✅

**Delegation is verified, not trusted.** An agent returns a
`delegationCandidate`. Deterministic code checks the parent revision, the declared
role edge, capability ownership, depth, and application-scoped evidence IDs before
a child run exists. The child inherits trace and correlation, records its parent as
causation, and uses a stable handoff key — so a retry is idempotent and changed
content is a conflict, not a second child. ✅

**Work can arrive from outside without surrendering authority.** An
organizational control plane — OpenSoul, and its Paperclip successor — can assign a
task, poll the run, and request cancellation through a signed HTTP
anti-corruption boundary. Signatures are HMAC-SHA256 over newline-separated fields
including the body digest, requests expire within five minutes, and every nonce is
single-use and recorded only after the signature and expiry pass — so a replay
across processes or restarts is rejected, not honored. Identity mappings are
durable and establish-once: a conflicting scope or content returns `409` and never
queues work. The handoff is a deliberate two-transaction saga that closes both
crash windows, and on startup a recovery pass repairs every unattached intent —
failing startup _visibly_ rather than silently losing a task. Neither HTTP process
executes a model. And because that control plane cannot authorize Lantern's
immutable external-action digest, it gets **no approval endpoint at all**; every
task snapshot reports that approval authority lives in Payload. ✅

**One process supervisor, not eight.** RunWisp runs as a single host systemd unit.
Desired state for the fleet lives in Lantern PostgreSQL (`eve_fleet_agents`), never
in a hand-maintained `fleet.toml`. Mutations go through the operator command
service, reconcile under an advisory lock, and write deterministic TOML plus
`agent-hosts.json` / `endpoints.json` — with secrets never interpolated into
generated config. ✅

When the dashboard itself is unavailable, a recovery CLI still works against the
same desired state: `validate`, `sync`, `doctor`, `status`, `health` (exit 0 all
healthy, 1 unhealthy, 2 tooling error), and `logs <role>`. ✅

**Money is enforced before the work happens, not after.** Paid agent tools enter
through one boundary: Lantern validates the session's exact tool and connection
grants, _reserves_ the application's budget before provider dispatch, persists the
bounded provider outcome _before_ settling actual cost, and refuses to
automatically replay a dispatch whose outcome is ambiguous. When the provider
omits usage, settlement falls back to the pre-call estimate. ✅

Each Eve session also carries its own small cage: a 15-minute session timeout,
100,000 input tokens, 4,000 output tokens, and a $2 token-cost ceiling. ✅

**The researcher that could not overspend.** The researcher role holds a
connection granting exactly `market.research.public_data` and
`unifapi.public_data.read`. Its API key exists only in
`/etc/lantern/eve-workers/researcher.env`. A key sitting in the process
environment grants no authority at all. Nadia once watched a research run hit its
guard and stop — one call, one reservation, one settled cost, one row of evidence,
and a clear refusal instead of a silent overspend. That is the difference between
a budget and a wish.

---

## Chapter Six — The Workbench

Where things get made, with provenance attached at every step.

**Campaigns.** A campaign carries a brief, an audience, a target period, and a set
of deliverables across web, store, lifecycle, and social. Creating one _fails_
unless its opportunities, hypotheses, and experiments all belong to the
application and form a connected traceability chain. Completing one _fails_ until
every deliverable reconciles as distributed. ✅

Each deliverable carries independently derived readiness:
`drifted`, `blocked`, `pending_approval`, or `distributed`. Campaign state never
replaces asset review, approval, run, or external-action state — it projects them,
and it marks an exact asset revision as **drifted** the moment that asset changes.
✅

**Templates with a wall between shared and private.** Company-shared structural
templates contain typed parameter references and channel structure only — the
database physically cannot store an application ID or a default value in one.
Application-private templates hold the typed defaults. Materializing a campaign
from a template records exact source-version provenance. ✅

**Campaign calendar.** One atomic mutation changes the campaign window and the
selected deliverables' due and distribution dates together, under optimistic
versioning. A stale deliverable revision refuses the _whole_ calendar edit rather
than half-applying it. ✅

**Localization with lineage.** Localized creative variants are tracked per
application, source asset, and locale, and they distinguish **translation** from
**transcreation** from **market claim** — three different epistemic things that
most tools collapse into one. Locale, NFC Unicode normalization, HTTP(S) links,
media alt text, terminology, and reviewed fallback are all validated. A database
trigger marks dependents stale when a source digest changes, and publish/restore
check the lineage twice: once at proposal, once inside the worker transaction. ✅
Machine-translation providers are deliberately absent from this slice. ◇

**Drafts.** Payload draft preparation accepts a typed create, update, or archive
mutation and creates a risk-class-1 external action pending approval. Lantern
derives the application identity, the document identity, the content digest, and
the exact old/new diff — **callers cannot supply those control fields.** After
execution the dashboard shows the Payload remote revision, an authenticated
preview link, and an immutable preview-evidence ID. 🔶

**Quality review.** A quality/compliance review is queued only when deterministic
checks pass, and it binds the run to the current content and policy digests, both
rechecked when the result returns. Which risk levels additionally require a model
verdict is configured (`contentReviewPolicy.modelReviewRequiredFor`, default
`["high"]`). A model failure or escalation blocks approval. **Model output cannot
override a deterministic failure.** ✅

**The campaign that refused to exist.** Early on, Nadia tried to spin up a
campaign around an idea she liked. It failed. The opportunity it cited belonged to
the other app. She fixed the real problem — the idea had been filed on the wrong
application — and the campaign then built itself on a chain she could actually
follow. A spreadsheet would have accepted the row.

---

## Chapter Seven — The Gate

The place where autonomy is bounded, and the reason Nadia could sleep.

**Approvals.** One cross-application inbox. Each card shows the application, the
kind (`asset` or `external_action`), the subject, the risk class, the requested
time, and a **field-level diff** rendered from the structured preview — path,
before, after. The digest appears only as a short conflict token. Approve or
reject with a reason. Filter by application and kind. The design target for a
routine review is **10 to 30 seconds**, and the requirement that makes that
possible is that the operator never has to read an internal transcript. ✅

**Risk classes.** Asset approvals are one class. External actions are higher, and
each non-zero-risk action binds an exact request digest into its approval. A
Google Play open-testing promotion is risk class 3, and its approval binds the
exact version code, track, localized release notes, and in-review conflict
behavior. ✅

**Conflict semantics that tell the truth.** A `409` — stale listing, stale
campaign, digest mismatch, already resolved — becomes "State changed — refresh,"
reloads that page, and disables the old action. It does **not** mint a new
idempotency key. An ambiguous network drop after a POST keeps the same key and
asks the operator to confirm whether it applied. Idempotency keys are generated
once per logical user gesture, and the submit button is disabled while a request
is in flight. ✅

**Money.** Per-application monthly spending ceilings, with reserve-then-settle
accounting around every model and provider call. **Three kill switches** per
application: model, external action, publishing. Paid spend cannot occur without
approval. ✅

**Fleet and privacy controls live in Setup**, grouped and collapsed by default:
profile, money and controls, connections, schedules, and dangerous operations —
memory rebuild, market-claim intake, and customer-voice redact/delete all require
confirmation. ✅

**Audit.** Every high-value action is a redacted audit event with full-text and
scoped search, at `GET /api/audit-events` or from the command line. Audit events
are immutable history; **alerts** are current operator work, deduplicated by
fingerprint and shown on the operator home. ✅

**The approval that took twenty seconds — and the one that didn't.** Routine
metadata proposals became a glance: a field diff, a risk pill, approve. But one
afternoon a proposal's diff was not the diff she had reviewed an hour earlier.
The digest did not match. The action refused, the page told her the state had
changed, and she re-read it. Somebody — something — had changed the proposal in
between. That is the entire point of binding approval to an exact digest rather
than to an intention.

---

## Chapter Eight — The Storefront

Where Lantern is most careful, because this is where mistakes are public.

**Read first.** Store listing snapshots normalize Apple and Google metadata,
localizations, screenshot artifact references, bounded author-free reviews, and
aggregate ratings. Snapshot records are immutable and evidence-linked, bound to
the provider revision and a canonical SHA-256. Proposals contain exact
deterministic diffs and go **stale** the moment a newer provider revision arrives.
✅

**Rank history that respects its own limits.** Native rank checkpoints link to
immutable evidence and the originating run. A missing matrix rank is stored as
`not_observed` with the provider's coverage limit — never converted into "rank
201." Movement states cover baseline, gained, lost, unchanged, newly observed, and
not observed. ✅ One operator command installs **five recurring scans plus
disabled pre- and post-release keyword-checkpoint templates** through the existing
schedule authority; a same-name config conflict fails before anything partially
installs. ✅

**Evidence-derived opportunities.** The first ASO rule creates a canonical
low-risk opportunity when the app sits outside the top 10 while an observed
competitor is inside it — with a **28-day, falsifiable top-10 prediction**, an
explicit failure condition, and stated coverage limitations. A 28-day cooldown and
a typed derivation key prevent duplicates. ✅

**Apple writes.** Approval-gated publication stages the exact proposal and diff in
the external-action ledger; the approvals inbox binds approval to its SHA-256
digest. The worker preflights **every locale before the first write**, skips fields
already at the approved value, records readback evidence, and stores a new
canonical listing snapshot. Missing locales are created with a narrow official API
writer containing only fields explicit in the approved proposal — and Lantern
explicitly never invokes the upstream helper that can copy unapproved
primary-locale support and marketing URLs. Metadata clearing, screenshots, and
submission for review stay disabled until their exact provider behavior has its
own bounded adapter. 🔶

**Google Play writes.** Bounded edits patch or create locales, validate, commit
with `changesNotSentForReview`, perform a fresh-edit readback, then store
immutable evidence and a new canonical snapshot. Commit or readback uncertainty
enters reconciliation and is **never** blindly retried. 🔶

**Release artifacts.** CI registers platform, version, build, HTTPS URL, SHA-256,
byte size, commit, workflow, run, repo, and ref — and the registration is
`unverified`. A separate, idempotent, optimistically concurrent verification
requires one artifact attestation plus at least one matching test result. Lantern
does not build binaries; it attests to them. ✅

**Shipping without lying.** The approval-gated release path materializes an exact
verified AAB, independently rechecks its checksum and size, uploads it into a
**draft internal-track** release, and commits without submitting for review. 🔶
Gated open testing then promotes to a configured track — normally `beta` — as a
risk-class-3 action. A successful edit commit is recorded as `IN_REVIEW`. ✅

And here is the sentence that matters most in the whole chapter: **Lantern does
not claim testers can see the release until a later provider observation proves
it.** A separate capability polls the official track-releases method for the exact
package, track, and version. Only `PUBLISHED` counts as tester-visible; missing or
delayed results stay explicitly `no_data`. ✅ Existing durable schedules can poll
the same capability without introducing a second control plane.

**The release that said "in review."** Nadia's first promotion returned
`IN_REVIEW`. The dashboard did not turn green and did not say "live." Two hours
later a lifecycle observation arrived: `PUBLISHED`. _That_ was the green. The
distinction cost her nothing and saved her from telling three people something
untrue.

---

## Chapter Nine — Reaching People

The part where the company talks to humans, and where Lantern is most insistent
about what it refuses to hold.

**Audience, consent, and journeys.** Lantern stores only application-scoped
_aggregate_ audience evidence. The delivery provider keeps recipient membership,
consent records, suppression identities, addresses, and device tokens. A journey
binds a versioned segment-criteria digest, an explicit consent policy, suppression
classes, a locale policy, a frequency cap, a channel, and a measurement window. A
provider dry run must cite the exact selection-policy digest and opaque snapshot
digests. Blocked evaluations are themselves evidence, and an equivalent retry
returns the original result rather than a new one. ✅

**Delivery.** The lifecycle delivery port keeps every piece of authority where it
belongs: Lantern owns the intent, journey revision, preview, approval, idempotency
claim, aggregate observations, and audit trail; the ESP owns identities and
consent. Checks run at _both_ proposal and execution time — connection health,
application lifecycle, kill switch, revision, audience evidence, and schedule
window. Ambiguous writes are treated get-before-retry. 🔶

**Measurement with a holdout.** A measurement plan carries the eligible-population
digest, allocation and holdout percentages, assignment method, exposure and
conversion windows, primary metric, guardrails, minimum sample, data-latency
allowance, and a stop rule. Lantern validates identity, windows, aggregate shape,
citations, freshness, coverage, and **sample-ratio mismatch** — and it rejects user
IDs and delivery addresses at the schema edge. There are exactly four decisions:
`inconclusive`, `continue`, `stop_harm`, `candidate_win`. A candidate win **never**
transitions an experiment or promotes learning by itself; it becomes evidence for
the existing experiment decision service. Missing telemetry, late data, SRM,
insufficient sample, stale results, or conflicting snapshots are always
inconclusive — never wins. There is deliberately no home-grown significance
engine. 🔶

**Social, exported not sprayed.** Social export packages produce deterministic,
versioned, platform-ready artifacts and an evidence-backed archive for **manual**
publication — no social credentials, no automatic writes. Four code-owned
constraint packs ship first: `generic_post@1`, `instagram_feed@1`,
`linkedin_post@1`, `x_post@1`. Lengths are measured in code points, not UTF-16
units. Destinations require HTTPS with `utm_source`, `utm_medium`, and
`utm_campaign` present and bounded content/term. Copy, threads, media roles, MIME
types, checksums, alt text, account references, locale, schedule agreement with the
campaign calendar, and a completed-or-explicitly-waived checklist are all
validated. **The package never truncates, never rewrites, and never calls a
model.** After a human publishes elsewhere, the operator archives the observed
remote URL and time against that exact revision and digest. ✅

Then the first real write path: an official social publisher whose first adapter is
Mastodon. A company-and-account-scoped database lock serializes frequency checks
and publishing across processes, a stable hashed idempotency key survives retries,
uncertain writes query recent remote statuses before any retry, and an unresolved
outcome blocks further publication for that account. 🔶

**Listening.** ◇ A read-only social listening port would turn public mentions and
replies into immutable, policy-filtered evidence, with deterministic
crisis/security/privacy keyword escalation _before_ any model classification, and
a cursor that never rewrites prior evidence when pages replay or timestamps tie.

**Support.** Passive Chatwoot webhooks authenticate raw bytes, validate the exact
account/inbox binding, normalize bounded metadata, and record a receipt,
immutable evidence, and a company event _before_ acknowledging — with no LLM in
the request path, and no reply, note, label, assignment, or bot authority granted
by observation alone. Read-only investigation resolves the application, connection,
account, and inbox binding before provider access, records hashed provider
references, treats message updates as additive corrections, and replays completed
reads without calling the provider again. Raw contacts and attachment bytes are
not retained; retrieved text stays inert data. 🔶

Human-assist mode, controlled autonomous replies, and the support-to-product
learning loop are designed but not built — with an explicit reply policy that
would allow autonomous replies only for established FAQ, documented
troubleshooting, diagnostic-information requests, known service status, known
product behavior, and established workarounds, and that would mandate human
handoff for legal threats, privacy or security incidents, escalating customers,
repeated failed automated attempts, ambiguous account state, and policy
exceptions. ◇

**In-house feedback.** Submissions are application-scoped and deliberately accept
**no customer identity fields**. Lantern deterministically redacts direct
identifiers and sensitive health terms before storing immutable evidence; mutable
status, priority, and redacted triage reasons live in a versioned audit trail;
optimistic versions prevent silent concurrent triage overwrites. ✅ In-house on
purpose — the project explicitly declined to adopt an external feedback product.

**The export that traveled.** A post planned for a network Nadia did not have
credentials for became a Lantern export package: copy, media references with
checksums, alt text, UTM-tagged destination, thread structure, schedule, and a
checklist. She pasted it into the platform by hand. Weeks later she could still
reconstruct exactly what had been approved, because the archive entry pointed at
one immutable revision and one digest — not at a doc that three people had edited.

---

## Chapter Ten — The Engineering Loop

The company also builds software, so the same discipline was pointed inward.

**Delivery gates.** A CI pipeline normalizes bounded test, coverage, SARIF, and
OSV results into one report for exactly one application and one full commit SHA —
never a branch name — and receives a deterministic verdict of `passed`, `failed`,
or `inconclusive`. Coverage thresholds are expressed in **exact basis points**, and
the policy carries required source kinds, minimum test counts, zero allowed
failures, maximum new findings by severity, blocking severities, rules for
skipped/cancelled/errored/unsupported sources, allowed tools with minimum reviewed
versions, and an optional baseline pinned by evidence ID _and_ content digest. ✅

Seven status values exist — `passed`, `failed`, `error`, `cancelled`, `skipped`,
`not_run`, `unsupported` — and error, cancelled, missing, empty, unsupported, and
stale are **never** translated into a pass or a healthy zero. A `passed` verdict is
impossible when a required source is `no_data`. Finding fingerprints derive from
normalized tool plus rule or advisory ID plus repo-relative path or package
identity, never from messages, snippets, or ordering. Parsers reject
traversal, absolute paths, and oversized files before parsing, and hash the exact
input bytes before doing anything else. The result is **advisory** until
repository identity binding exists. ✅

**Repository and CI evidence.** ◇ Binding each application to explicit
repositories — installation or credential reference, immutable repository
identity, allowed base branches, issue project, CI workflows, owners, and
capability grants — and ingesting issue, pull-request, commit, review, and
check-run evidence with least-privilege read scopes. Repository _names_ are never
authority; the ID, installation, owner, repository, and branch are revalidated on
every run. A passing check for another SHA, workflow, repository, or stale run can
never be selected as current.

**Release and rollback.** A deterministic, provider-neutral release-train state
machine runs `Draft → Eligible → RollingOut → Paused / Completed`, and
`Paused → RollingBack → RolledBack`. Every command uses versioned compare-and-set
and replay-safe request IDs; eligibility and transitions re-read authoritative
artifact, approval, gate, provider, and guardrail records under transaction locks.
Missing, stale, superseded, tied, future-dated, cross-application, or non-passing
evidence cannot authorize a transition. Kill switches block _advancement_ while
still permitting a recorded pause and rollback intent. Rollback authorization is
minted as an approval-gated, **deliberately undispatchable** external action,
atomically pinned to the transition that consumes it. ✅ The state machine records
rollout _intent_; a later actuator must bind each percentage change to its own
preview, approval, external action, and reconciliation evidence. ◇

**Sandboxed coding agents and security gates** — isolated worktrees with a
disposable execution isolate, and Semgrep/CodeQL/OSV as deterministic required
checks — remain designed. ◇

**The gate that refused to say "passed."** A scanner crashed mid-run. The
pipeline could have reported a clean bill of health, because the results file it
produced was empty and empty looks like zero findings. Instead the source was
recorded as `unsupported`, and the verdict came back `inconclusive`. Nadia reran
the scanner. A crash is not a security review.

---

## Chapter Eleven — Proving It

A company that intends to act on its own eventually has to prove that it can be
trusted, and "it worked on my machine" is not proof.

**G2, the production-proofing gate.** A read-only verifier examines the
authoritative database and checks four lineages: that a completed Eve
marketing-role run has a provider session/turn, a settled cost row, and evidence
causally linked to the run; that a RunWisp restart audit event occurred _after_ a
run started and _before_ the same run completed, with its binding changed after
restart; that an exact-digest approved publish **and** its compensating unpublish
both succeeded in order, with publication events and evidence; and that a
completed analytics run wrote a run-linked raw artifact and a healthy cursor,
where a legitimately empty result must be recorded as `no_data` rather than a
healthy zero, and a missing artifact or cursor fails the check. Exit 0 means every
lineage check passed. Exit 2 means a report was produced and a check failed. 🔶

The gate stays open until the report passes _and_ an operator reviews separate
real-service evidence. The verifier cannot prove which environment owns the
database, whether a public URL is independently reachable, or what a VPS process
actually did — so sanitized RunWisp, provider, HTTP, and deployment output is
retained, and **fixture IDs are never submitted.** The documentation is blunt that
this is where the difference between _tested_ and _production proven_ lives.

**Recovery, rehearsed on purpose.** `scripts/backup.sh` builds a validated,
age-encrypted, dual-database bundle — Lantern including Mnemon, plus Payload, plus
a recovery-order manifest. `scripts/recovery-drill.sh` restores **only** into
database names containing a `restore` or `drill` segment, restores Lantern before
Payload, expires in-flight execution leases into `reconciling`, and reconciles the
Mnemon schema from canonical memory. A failed agent run can be atomically returned
to the queue with the scoped `scripts/replay-agent-run.mjs` command described in
the [VPS guide](VPS_DEPLOYMENT.md); only supported read-only collection work is
eligible, never uncertain external mutations. Nightly backup
and recovery-drill systemd units exist. ✅

**Observability that survives the database being down.** Structured one-line JSON
to stdout/stderr, rotation owned by the host, OpenTelemetry traces to any
OTLP/HTTP collector, Prometheus metrics on private loopback listeners, statement
logging for anything slower than one second, and operational alerts upserted by
stable fingerprint. ✅

**Ambiguity is a state, not an error to retry.** The provider-outcome vocabulary
distinguishes success, retry, terminal failure, and unknown. An unknown outcome
enters `reconciling`. A stale execution lease fails _safe_, into reconciliation,
not into a second attempt. ✅

**The drill that insisted on its own name.** Nadia once tried to point the restore
script at the production database name, to save time. It refused, because the name
did not contain `restore` or `drill`. She was mildly embarrassed and entirely
grateful. Some guards should be boring.

---

## Chapter Twelve — Earning the Right to Not Ask

The last chapter is the smallest, because it is the future.

Autonomy in Lantern is **earned per capability**, on a ladder: observe → propose →
draft → low-risk execute → bounded spend. A reliability scorecard per capability,
and a portfolio-level goal and budget allocator, sit behind that. ◇

The permanent floor does not move: paid media, new channels, controversial
content, community participation, and irreversible actions stay approval-gated.
There is no global autonomous switch, and the spec says so explicitly. The system
never optimizes for content volume or agent activity.

Nadia's studio still asks her questions. But the questions changed. They used to
be _"what happened?"_ Now they are _"I have a prediction, a metric, a guardrail, a
minimum sample, and a budget — do you want me to run it?"_

---

## Epilogue: What Did We Believe?

Lantern's guiding question is not "how much did the agents do?"

> What did we believe, why did we act, what happened, what did we learn, and did
> the next decision improve?

The entire architecture is one long answer to that sentence. Scope, so a
conclusion belongs to exactly one product. Immutable, digested evidence, so a fact
can be re-checked. A causal chain, so an action can be traced to a belief. Exact
digests and field diffs, so an approval means the thing that was approved.
Reserve-then-settle budgets, so autonomy has a price it cannot exceed. Refusal
paths, so `no_data`, `not_observed`, `unsupported`, `inconclusive`, and
`reconciled` are all first-class states instead of quiet zeros. And a derived,
rebuildable memory, so the company can remember without the memory becoming the
authority.

The Monday ritual is gone. What replaced it is a place where Nadia can see what
needs her, why it exists, and which belief it would change — and where every
conclusion has a receipt.

Lantern finds signal in the dark. It is not a content mill.

---

## Appendix A — The Time Ledger

**This table is illustrative, not measured.** It is the story's accounting of work
eliminated: what the task looked like before, and what it looks like with Lantern.
Only the items marked _documented_ come from a written target or limit in the
project's own docs. Everything else is a reasoned before/after, and none of it is
a benchmark result.

| Work                                    | Before                                        | With Lantern                                                                                                                        |
| --------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Weekly portfolio check                  | ~11 tabs, roughly three hours                 | One attention queue; minutes to triage                                                                                              |
| Gathering evidence for a decision       | Hours of CSV exports and screenshots          | Scheduled collectors; evidence already digested, scoped, and citation-ready                                                         |
| What an agent actually sees             | Whole exports pasted into a prompt            | At most **10** recent public/internal evidence records in model context (documented)                                                |
| Writing down a hypothesis               | Notes app, no prediction                      | Falsifiable prediction, metric, guardrail, baseline, sample, timebox, budget, autonomy level recorded _before_ the run              |
| Deciding what to work on                | Opinion, ordered by whoever spoke last        | Deterministic ranking on **7** weighted dimensions with explicit half-life decay (documented)                                       |
| Reasoning about a past decision         | Archaeology across chat logs and spreadsheets | One full-text search across retained audit events — **180-day** default retention (documented)                                      |
| Approving routine content               | 5–15 minutes reading context                  | **10–30 second** target per item, with a field-level diff (documented)                                                              |
| Store metadata change                   | Manual console editing, locale drift risk     | Deterministic diff, digest-bound approval, all locales preflighted, equal fields skipped, exact readback                            |
| Release readiness                       | A checklist in someone's head                 | `submission.ready` / `promotion.ready` with structured issue codes                                                                  |
| Claiming a release is live              | "The console said it committed"               | Only a provider `PUBLISHED` observation counts; everything else stays `no_data`                                                     |
| Rate change and exposure                | Missing data read as zero                     | `no_data` is its own state; gaps are gaps                                                                                           |
| Spend control                           | End-of-month surprise                         | Reserve before dispatch, persist outcome before settling, per-application ceiling, three kill switches                              |
| Backup confidence                       | "We have a cron job"                          | Age-encrypted dual-database bundle plus a restore that only targets drill-named databases                                           |
| Support context gathering               | Reconstruct from several tools                | One bound conversation read plus correlated evidence, read-only, with hashed references                                             |
| Did the intervention work?              | Weeks later, vague                            | Holdout windows with SRM checks and four honest decisions — no `candidate_win` without evidence (built, real-service proof pending) |
| Publishing to an unsupported network    | Copy-paste with no record                     | Versioned export package plus an archived revision and digest                                                                       |
| Explaining the system to a new teammate | Tribal knowledge                              | A recovery CLI, an operations runbook, and a documented owner for every state                                                       |

---

## Appendix B — Feature Status Ledger

Grouped by area, with the honest claim level each capability holds today.

### Foundation and operations

| Capability                                                                                                         | Status                                        |
| ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| Canonical model generated to TypeScript and Python, drift-checked in builds                                        | ✅                                            |
| Application scope enforced in keys and foreign keys                                                                | ✅                                            |
| PostgreSQL as operational truth; Payload as dashboard and command relay                                            | ✅                                            |
| Signed CMS → Lantern command boundary with secret rotation                                                         | ✅                                            |
| Signed OpenSoul/Paperclip task ingress with expiry, single-use nonces, restart recovery, and no approval authority | ✅                                            |
| Database role separation (migrator, API, worker, SELECT-only dashboard, Payload)                                   | ✅                                            |
| Secret resolution by `NAME` or `NAME_FILE`, failing closed                                                         | ✅                                            |
| Operator shell: Home, Approvals, Applications, Agents + five workspace tabs                                        | ✅                                            |
| Attention queue derived from live state                                                                            | ✅                                            |
| Durable schedules: 5-field cron, IANA timezone, jitter, misfire policy, leases                                     | ✅                                            |
| Audit events with full-text search, 180-day retention                                                              | ✅                                            |
| Operational alerts deduplicated by fingerprint                                                                     | ✅                                            |
| OpenTelemetry traces, private Prometheus listeners, slow-statement logging                                         | ✅                                            |
| Age-encrypted backup, drill-restore, atomic failed-run replay                                                      | ✅                                            |
| RunWisp single-unit fleet supervision with recovery CLI                                                            | ✅                                            |
| G2 production-proofing verifier                                                                                    | 🔶 verifier implemented; no live drill passed |

### Evidence and measurement

| Capability                                                                                                   | Status                       |
| ------------------------------------------------------------------------------------------------------------ | ---------------------------- |
| Evidence store with canonical JSON, SHA-256, 32 KiB limit, tiered artifacts (512 KiB inline / 64 MiB object) | ✅                           |
| PageSpeed, GA4, Search Console collectors                                                                    | ✅ / 🔶                      |
| Apple App Store Connect, Google Play reporting, Play Cloud Storage exports                                   | 🔶                           |
| Customer-voice collection with deterministic redaction and privacy tombstones                                | ✅                           |
| First-party feedback feed adapter with host allowlist                                                        | ✅                           |
| Chatwoot read-only support-theme sensor                                                                      | ✅                           |
| Public Apple market intelligence (`app-market-mcp`)                                                          | ✅ real-service tested       |
| AppTweak keyword metrics with per-request credit ceiling                                                     | ✅ (cumulative accounting ◇) |
| UnifAPI SERP research through the billed-tool boundary                                                       | 🔶                           |
| Competitor market claims and in-house product feedback intake                                                | ✅                           |

### Learning loop

| Capability                                                                          | Status |
| ----------------------------------------------------------------------------------- | ------ |
| Evidence → observation → opportunity → hypothesis → experiment → outcome → learning | ✅     |
| Terminal outcomes require measurement, confidence, decision, learning, and evidence | ✅     |
| Opportunity ranking: 7 weighted dimensions, half-life decay, frozen evaluation      | ✅     |
| Operator accept/reject/defer with mandatory reason                                  | ✅     |
| Agent-proposed lifecycle candidates with model-owned outcome refusal                | ✅     |
| Weekly per-application opportunity review                                           | ✅     |
| Attribution confidence evaluator (4 grades with maximum authorized uses)            | ✅     |

### Making and gating

The attribution confidence evaluator is now shipping locally (contract,
service, route, and real-PostgreSQL verification); provider observation
adapters and production attribution exercise remain future work.

| Capability                                                                                  | Status |
| ------------------------------------------------------------------------------------------- | ------ |
| Campaign coordination with traceability-chain enforcement and derived readiness             | ✅     |
| Shared vs application-private campaign templates                                            | ✅     |
| Atomic campaign calendar with optimistic versioning                                         | ✅     |
| Localized creative variants (translation/transcreation/market-claim) with lineage staleness | ✅     |
| Payload draft/preview adapter with derived diffs                                            | 🔶     |
| Quality/compliance review with policy digests and model-cannot-override rule                | ✅     |
| Approvals inbox with field diffs, risk classes, digest binding, conflict semantics          | ✅     |
| Budget ceilings with reserve-then-settle, plus three kill switches                          | ✅     |

### Stores, release, and ASO

| Capability                                                                   | Status                 |
| ---------------------------------------------------------------------------- | ---------------------- |
| Store listing snapshots, deterministic proposals, staleness on new revisions | ✅                     |
| Native rank checkpoints with honest `not_observed`                           | ✅                     |
| Five recurring market scans + pre/post-release checkpoint templates          | ✅                     |
| Apple keyword-visibility opportunities with 28-day falsifiable prediction    | ✅                     |
| Approval-gated Apple and Google Play metadata publication                    | 🔶                     |
| Apple locale creation through a narrow official writer                       | 🔶                     |
| Google Play AAB upload, gated open testing, release lifecycle observation    | 🔶 / ✅ locally tested |
| Release artifact registration and independent verification                   | ✅                     |
| Release readiness gates                                                      | ✅                     |

### Lifecycle, social, support

| Capability                                                                       | Status |
| -------------------------------------------------------------------------------- | ------ |
| Audience/consent/journey contracts with provider-held identities                 | ✅     |
| Lifecycle delivery port (Dittofeed default)                                      | 🔶     |
| Holdout measurement with SRM checks and four decisions                           | 🔶     |
| Social export packages with four constraint packs                                | ✅     |
| Official social publisher (Mastodon first)                                       | 🔶     |
| Social listening evidence                                                        | ◇      |
| Chatwoot passive webhook evidence and read-only investigation                    | 🔶     |
| Support human-assist, controlled autonomous replies, support-to-product learning | ◇      |

### Engineering and autonomy

| Capability                                                                  | Status                         |
| --------------------------------------------------------------------------- | ------------------------------ |
| Deterministic delivery gate with 7 statuses and basis-point thresholds      | ✅ advisory until repo binding |
| Repository and CI evidence binding                                          | ◇                              |
| Release/rollback state machine (6 states, concurrency-tested)               | ✅ actuator ◇                  |
| Sandboxed coding agents; Semgrep/CodeQL/OSV security gates                  | ◇                              |
| Per-capability autonomy levels, reliability scorecards, portfolio allocator | ◇                              |
| Paid acquisition reconciliation, drafts, gated activation                   | ◇                              |
| Product lifecycle: goals, product analytics, flags and product experiments  | ◇                              |
| Finance and unit economics (read-only)                                      | ◇                              |
| Paperclip control-plane fork; XMPP agent gateway                            | ◇                              |

---

## Appendix C — A Day With the Lantern

_Illustrative composite of a single ordinary day, assembling capabilities that
exist today unless marked otherwise._

**06:40** — Overnight collectors finish. GA4 and Play vitals land as digested,
scoped evidence. One collection reports `no_data`; the dashboard draws a gap.
Alerts are deduplicated by fingerprint, so the same overnight warning appears once.

**07:05** — Nadia opens the operator shell. Home shows seven attention rows: two
approvals, one degraded collector, one blocked campaign deliverable, one stale
listing proposal, one untriaged feedback item, one draft app ready to activate.
Four snapshot charts answer where attention is, where spend is, whether collectors
are healthy, and whether anything is concluding without learning.

**07:20** — Two approvals, twenty seconds each. One is a metadata proposal with a
clean field diff. The other came back `409` because the listing snapshot advanced
overnight; the page reloads, and she re-reads the diff against the new base.

**07:45** — The Monday opportunity review is waiting with ranked opportunities,
each citing its observations and evidence. She accepts two, defers one with a
reason, and rejects one whose evidence quality is thin. The decisions are appended
with her identity and the exact policy version that produced the scores.

**09:10** — The researcher role runs. It recalls memory, reads at most ten recent
evidence records, and returns observation and hypothesis candidates. Its SERP call
is authorised and accounted through the billed-tool boundary. It cannot propose an
experiment or declare an outcome.

**10:30** — A campaign template materializes with exact source-version provenance.
One deliverable's readiness reads `drifted`, because its source asset changed
after linking. The calendar edit for that deliverable refuses until the drift is
resolved.

**13:00** — A localized variant is proposed for a second locale, marked as
transcreation rather than translation. Terminology and fallback checks pass. It
waits for review.

**14:15** — A customer-voice collection runs. Reviewer names are discarded, health
terms are redacted before persistence, and only star-count buckets are normalized.
A later operator request redacts one item; the tombstone lands, linked memories are
invalidated, and future collections cannot resurrect it.

**16:00** — A release promotion is proposed as a risk-class-3 approval binding the
exact version code, track, release notes, and conflict behavior. Approved. The
commit is recorded as `IN_REVIEW`. The dashboard does **not** say live.

**18:30** — A lifecycle observation arrives: `PUBLISHED`. Only now does the state
mean testers can see it. The prior observation is retained and superseded, not
overwritten.

**21:00** — The nightly job runs: audit retention, queue statistics, backup
bundle. A drifted fleet worker, if there were one, would be a badge linking to the
Agents page rather than a silent failure.

**And on a bad night**, when the worker dies mid-turn, the run comes back from
PostgreSQL — not from someone's memory. The housekeeping pass reconciles ambiguous
provider outcomes instead of retrying them. In the morning, the attention queue
says exactly what happened and what needs a human.

---

_Status claims in this document reflect the project's own documentation as of
September 2026. Where the story and the docs could disagree about whether
something is proven, the docs win: a green test database is not production
evidence._
