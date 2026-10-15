# W04a — Recover an uncertain measurement submission

GA4 and Search Console queue controls now retain a logical request UUID. A lost
response no longer requires a new collection request: retry the same settings
in the same mounted form to recover the original run.

## Operator behavior

- All controls are disabled during submission; a synchronous guard also blocks
  duplicate events before React updates the button.
- A network failure, non-2xx response, malformed acknowledgement, or mismatched
  application/capability/input retains the original request. The UI displays its
  UUID and warns against reloading or queuing a replacement. Arbitrary error
  bodies are not presented as authoritative recovery instructions.
- Changing unresolved settings refuses locally without dispatch. Restore the
  original settings and retry. A changed application or provider command also
  refuses rather than silently discarding an unresolved operation.
- Only a matching run acknowledgement clears the retained request. The next
  deliberate submission then gets a new UUID. An acknowledged queue request is
  not a completed collection, observed zero, `no_data`, or measured outcome.

Retention is **in-session, while the form stays mounted**. It is not durable
browser storage, cross-tab coordination, or page-reload recovery. After losing
that local context, inspect existing runs/audit before queuing a replacement.
No automatic provider replay is added.

## Canonical admission and transports

The GA4/GSC Payload operator commands require a top-level `requestId` UUID. This
is a command identity, not a provider input field. `CollectionQueueService`
normalizes application scope and collection input, validates the UUID/operator,
and derives a bounded actor-bound key. It uses the existing run coordinator,
transactional run/message/pg-boss enqueue, and canonical input comparison.

| Repeated request                                                  | Result                                                                                             |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Same application, capability, operator, UUID and normalized input | Same original run; no second job                                                                   |
| Same namespace/UUID with changed input, stream or connection      | Existing coordinator refuses conflicting intent                                                    |
| Different operator or application                                 | Independent namespace; no foreign run is returned                                                  |
| Different capability                                              | Existing capability namespaces remain independent; the UI refuses changing an unresolved operation |
| Disabled, unauthorized or foreign connection                      | Existing current-state authorization refuses                                                       |

Current connection authorization is still checked before replay. A previously
queued run is not permission to collect after a connection is disabled. If audit
fails after enqueue, retry reuses the committed run and attempts the normal audit
again; it does not insert another job. Audit metadata includes the logical UUID,
with the existing application/actor/run attribution.

Source verification found no dedicated direct GA4/GSC queue HTTP routes. The
Payload command relay consumes the new UUID through the same service; the generic
run HTTP API already requires an idempotency key and is unchanged. Existing
collector schemas, provider windows, worker handlers and other collector controls
are unchanged. No new table, queue or global request ledger is introduced.

## Adverse cases and acceptance

Contract tests require UUIDs for both command types and keep identity out of
provider input. DOM tests exercise ambiguous responses, synchronous duplicate
clicks, changed unresolved intent, acknowledgements with foreign scope/capability
or input, invalid settings, and deliberate identity rotation after success.
Existing authenticated relay and measurement-form tests cover production wiring.

The real PostgreSQL regression uses the production coordinator/run store and
real pg-boss transport with isolated schemas. Concurrent first submissions and
retries must yield one run, command message and job. Additional cases cover
changed-input refusal, actor/application isolation, disabled connections,
invalid UUIDs, and a post-enqueue audit failure followed by recovery.

Kanban #26 tracks configured OCR and serialized build/PostgreSQL/quality
acceptance. No live provider collection or observed business outcome is proven.
W04 remains open; fixed delivery wave remains **1/8 (12.5%)**, production gates
**0/6**. W03's live publish/verify/compensate task #25 still needs explicit scoped
approval and configured credentials.
