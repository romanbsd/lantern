# Mycologist Product Pack — Positioning

## Product ID

`mycologist`

## Product Positioning

Mycologist is a privacy-conscious cultivation tracker for legal culinary, gourmet, and non-controlled mushroom growing workflows.
Lantern evaluates only legal and privacy-safe normalized events; local app data may be richer for UX workflows, but controlled names/identifiers and sensitive recipe-level fields are never ingested.

## Activation Definition

Meaningful activation is `batch_created`.

## Retention and Lifecycle Targets

- Retention checkpoint at **7 days** after batch creation.
- Retention checkpoint at **30 days** after batch creation.
- Retention checks are tied to lifecycle progression in:
  - stage progression
  - contamination status updates
  - harvest updates
  - completion updates

## Value Proposition

- Better cultivation documentation through structured batch lifecycle states.
- Low-risk educational reinforcement for safe, lawful home cultivation practice.
- Strong separation between operational tracking and prohibited medical claims.

## Product Scope Boundary

- Legal, culinary, and non-controlled usage first.
- No cultivation intent support for psychoactive/controlled species or evasion behavior.
- No batch name or note capture that can carry prohibited identifiers or instructions.
