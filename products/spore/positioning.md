# Spore Product Pack — Positioning

## Product ID

`spore`

## Product Positioning

Spore is a privacy-first tracking product for adults who want structured observation around microdosing routines.
Spore is built around two boundaries:

- the local app can store richer local context for UX continuity,
- Lantern analytics and content systems ingest only privacy-safe normalized fields and never collect forbidden clinical or procurement data.

## Activation Definition

Meaningful activation in Lantern analytics is:

- `onboarding_completed`, and
- a later or associated first privacy-safe record event from
  `dose_logged`, `mood_logged`, `journal_entry_created`, `cognitive_test_completed`, `tab_viewed`, or `screen_viewed`.

The activation condition is enforced as a product-level guard before lifecycle analysis and experiment inclusion.

## Retention Windows

- Retention checkpoint at **7 days**
- Retention checkpoint at **30 days**

Signals considered at retention checkpoints are privacy-safe activity events recorded after activation, not medical outcomes.

## Value Proposition

- Better self-observation through structured event logging.
- Explicitly privacy-safe telemetry and analytics reduction by design.
- Clear separation of behavioral tracking from health treatment inference.

## Language / Region Priority

- English and Android-first rollout.
- Android-safe flows and property expectations are supported before broader client expansion.

## North Star for Product Scope

Increase long-run safe adoption and retention of structured self-observation behavior while respecting strict boundaries around health efficacy, dosing data, and procurement content.
