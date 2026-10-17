# Enforce the approved Google Play metadata delta

Task 100 corrects a reproduced safety defect: fresh provider text was compared
with the entire target, so a title-only approval could also overwrite a description
changed independently since the snapshot. The private fake-transport probe
dispatched `title` and `fullDescription` although only the title was approved.
No live request was made.

## Bounded design

1. Hydrate the exact application-scoped immutable base snapshot by the proposal's
   existing ID. Keep PostgreSQL authoritative; no provider payload in the domain
   and no new action ledger or approval path.
2. Share one canonical integrity check: base ID/application/platform/package and
   revision hash, target content digest, and the complete deterministic base-to-
   target diff must agree. A forged, missing or unsupported delta cannot reach
   an external mutation. The check is not an authorization certificate; the
   existing connection, controls, current-proposal and approval checks remain.
3. Pass that base to the existing publication adapter. Inside its temporary edit,
   normalize and compare all owned localized title/short/full-description fields
   and locale membership against the approved base before patching. Provider
   order is irrelevant; duplicate locale identities refuse. An exact target is
   a no-op, not a new commit. Other drift refuses before listing mutations,
   validation or commit; temporary edit cleanup remains mandatory.
   Whole-localization creation also rejects nonempty unsupported fields (subtitle,
   keywords, promotional text and release notes); it cannot claim values that
   the Google text actuator never writes.
4. Preserve field-limited patches, staged validation, fresh readback, intent and
   immutable resulting-state evidence. Lost or failed post-commit confirmation
   stays uncertain and is never automatically replayed.

This validates **localized text**, not current screenshot bytes, reviews, videos,
default-language changes, or all app state. Those fields remain outside this
actuator's write authority. Current screenshot metadata checks still apply;
historical assets are not claimed as newly observed by a text-only readback.

Google documents an edit as a deployed-state copy; competing commits or Play
Console changes invalidate other edits. Lantern's comparison must happen inside
that same edit, not against an earlier collection. That provider contract does
not replace credentialed verification or establish a production canary.
[Official edit semantics](https://developers.google.com/android-publisher/edits),
[localized listing patch](https://developers.google.com/android-publisher/api-ref/rest/v3/edits.listings/patch).

## Failure matrix and acceptance

| Case                                                             | Expected result                                                  |
| ---------------------------------------------------------------- | ---------------------------------------------------------------- |
| Title-only approval plus independently changed description/title | Refuse before patch/update/validate/commit                       |
| Extra, missing, or duplicate provider locale                     | Refuse; never recreate or overwrite unexpected state             |
| Provider array reordered                                         | Same comparison, no false drift                                  |
| Fresh metadata already exactly target                            | Clean up edit; report no new commit                              |
| Mixed partially applied target                                   | Refuse; not automatic recovery authority                         |
| Missing/foreign base or mismatched digest/diff                   | Refuse before provider mutation                                  |
| Valid approved update/new locale                                 | Dispatch exact supported delta, verify staged and resulting text |
| Invalidated edit or lost post-commit readback                    | Keep existing failure/uncertainty classification; no blind retry |

First reproduce the defect in the actual adapter. Add generic integrity cases,
scoped PostgreSQL hydration and worker/action tests using the production seams.
Run current exports, focused tests, committed-range OCR and stable serialized
acceptance, then merge and verify master. This slice grants no live publication,
deployment, new provider scope or production gate closure.
