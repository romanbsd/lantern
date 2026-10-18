# Queue replay-safe native Apple listing reads

Task 102 exposes native IOS metadata collection in the application listing
workspace. It reuses the existing collector and queue; it does not publish,
approve proposals, capture screenshots, or prove lifetime review/rating coverage.

## Operator workflow

1. Configure the Apple app ID and enable its scoped native App Store Connect read
   connection. ASO Connect publication bindings are separate.
2. Open the listing workspace and explicitly choose a native Apple connection.
   Discovery offers healthy enabled candidates matching the configured app.
   The dropdown is not an authorization certificate: the queue service enforces
   current capabilities, scopes, account binding and credentials.
3. Queue the IOS read and inspect Runs. Acknowledgement means queued, not completed.
   Wait for the immutable native listing snapshot.
4. If publication refused source drift, collect again and review a new proposal
   and approval. Collection never renews approval automatically.

After an uncertain response, keep the form open and retry the original settings.
It retains its UUID through HTTP errors, invalid JSON and mismatching acknowledgements,
and blocks duplicate submissions or changed intent. State is mounted-session only:
after a reload, inspect Runs instead of assuming a replacement is safe.

An unresolved binding stays visible if removed or rebound to another account under
the same connection ID. Retry retains the original account and rechecks server
authority. An unlocked obsolete selection clears. Only a matching acknowledgement
allows a deliberate new operation with a new UUID. Apple and Play forms have
independent state and application/provider keys.

## Authoritative path

The existing `apple_store_listing_collection.queue` command requires a top-level
logical UUID `requestId`, excluded from collector input:

```json
{
  "type": "apple_store_listing_collection.queue",
  "applicationId": "11111111-1111-4111-8111-111111111111",
  "requestId": "22222222-2222-4222-8222-222222222222",
  "input": {
    "connectionId": "33333333-3333-4333-8333-333333333333",
    "expectedAccountIdentity": "apps/123456789",
    "platform": "IOS"
  }
}
```

Payload → `OperatorCommandService` → `CollectionQueueService` → existing canonical
coordinator/run/PgBoss transaction. The actor-bound key reuses one run for the same
application, capability, operator, UUID and normalized input. Changed intent refuses;
another operator cannot reuse that run. Current configured app and connection
authority are checked before replay. A post-enqueue audit failure is recoverable
with the same UUID without another job.

One collection form serves both stores, using the existing shared submission hook.
Connection discovery uses already-loaded setup and passes only ID, display name
and account identity to the client. No extra query, endpoint, table, collector,
credential format or provider permission is introduced. The worker input and
publication authority are unchanged.

## Adverse cases and acceptance

| Case                                       | Required result                                  |
| ------------------------------------------ | ------------------------------------------------ |
| Missing/malformed UUID                     | Refuse before enqueue                            |
| Duplicate click/concurrent retry           | One run, initial message and job                 |
| Lost response/post-enqueue audit failure   | Same UUID recovers the same run                  |
| Changed input/operator/application         | No accidental reuse of another operation         |
| Disabled binding/reconfigured app          | Refuse even for an existing request              |
| Removed/rebound unresolved binding         | Keep original intent, recheck on retry           |
| Binding changed before first submit        | Clear selection, require explicit choice         |
| Wrong acknowledgement app/capability/input | Retain UUID, no false success                    |
| Native command                             | IOS metadata only, no screenshot or write fields |

Tests exercise the actual command relay and PostgreSQL/PgBoss queue, DOM ambiguity,
the shared acknowledgement matrix and secret-free connection discovery. No live
provider calls. Acceptance requires current exports, focused tests, CMS types,
workspace lint, Knip, committed-range OCR, stable full validation and clean master
integration. Parent store-coverage and production gates remain open.
