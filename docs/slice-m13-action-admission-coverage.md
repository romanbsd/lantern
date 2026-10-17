# Inspect enabled action admission coverage

This is an inventory and registration guard, not additional dispatch authority.
Approval-only adapters still require their existing approvals and execution
checks. Only Mastodon currently has the action-bound transactional policy
profile `mastodon_public_text_v1`; this slice does not extend that profile to
Payload, stores, lifecycle, GrowthBook or Chatwoot.

## Operator use

Inspect the worker's structured `external_action.runtime_started` event. Its
`admissionCoverage` array lists the actual enabled adapters, sorted by capability:

```json
{
  "eventType": "external_action.runtime_started",
  "adapterCount": 2,
  "admissionCoverage": [
    {
      "capability": "payload_content_draft",
      "policyAdmission": "approval_only"
    },
    {
      "capability": "social.publication.publish.mastodon",
      "policyAdmission": "mastodon_public_text_v1"
    }
  ]
}
```

The example is the event's relevant fields, not a claim that both adapters are
configured on every deployment. Disabled adapters are absent. No requests,
credentials, provider responses or application facts are included. This process
configuration diagnostic does not evaluate an application's current policy,
evidence, controls, approval or lease. Use the existing application-scoped
admission history for actual Mastodon dispatch decisions.

## Adding an adapter

`ExternalActionAdapterRegistry.register` requires a third argument explicitly
declaring `policyAdmission`. Ordinary adapters declare `approval_only` alongside
any existing retry/shutdown flags. The Mastodon registration must declare its
existing canonical profile; it cannot downgrade to approval-only, and another
capability cannot borrow that profile.

The registry validates this declaration before inserting the registration. A
missing, unknown or mismatched declaration throws during worker composition,
before that adapter can be claimed or invoked. Metadata is copied into one
registration record; callers cannot mutate it later by editing their options or
the returned inventory. Recovery and shutdown capability lists are derived from
those same records. Their existing opt-in behavior is unchanged.

Declarations are reviewed code, not proof that a callback implements policy.
Adding a real profile still requires canonical request derivation, transactional
current-state admission, durable receipts, provider-boundary enforcement and
adversarial tests. Neither an inventory label nor a policy preview authorizes
execution. Task #67 remains open until the other action families satisfy those
requirements; billed-tool admission is a separate existing path.

## Evidence and acceptance

Authority: [the runtime registry](../packages/agent-runtime/src/external-action-runtime.ts).
The production registration helpers declare their actual coverage. Worker
startup consumes that inventory directly rather than maintaining another
provider catalog or adding a database table for code-owned metadata.

[Coverage regressions](../packages/agent-runtime/test/action-admission-coverage.test.ts)
invoke all ten current production registration helpers and independently expect
the twelve enabled capabilities: one action-bound profile and eleven
approval-only entries. They cover missing/false declarations, downgrade refusal,
defensive ordering and unchanged retry/shutdown metadata. They must make no
database query, resolve no secret and invoke no provider during registration.
[Runtime tests](../packages/agent-runtime/test/external-action-runtime.test.ts)
assert the consumed startup log and preserve execution/retry/reconciliation
behavior. Existing real-SQL Mastodon and Chatwoot suites exercise the production
execution paths after the registration signature change.

Acceptance requires focused tests, the committed-range configured OCR review,
stable production build, serialized real-PostgreSQL suites and full quality
checks. This specification is not a certificate that those gates have run, nor
live-service or production proof. No automatic execution or policy migration is
introduced.
