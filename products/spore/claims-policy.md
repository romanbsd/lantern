# Spore Product Pack — Claims Policy

## Objective

Protect users and maintain legal safety by allowing only neutral behavior-tracking claims and blocking medical, dosing, and procurement framing in Lantern outputs.

## Allowed Claim Types

- Lantern analytics and content may state it helps with **tracking consistency**, **habit awareness**, and **self-reflection workflows**.
- Lantern can state usage patterns in aggregate for feature adoption and retention.
- Lantern can describe privacy posture, local storage boundaries, and platform availability.

## Explicitly Forbidden Claims and Data

The following are prohibited in Lantern copy, events, metadata, telemetry labels, and Lantern model prompts:

- exact dose values
- strain names
- raw journal text or notes
- safety-screening outcomes
- cognitive results
- medical efficacy claims
- dosing advice
- procurement or sourcing guidance
- treatment recommendations
- claims of guaranteed wellness outcomes

## Local App vs Lantern Ingestion

- The local app may retain richer context to support UX, reminders, and debugging.
- Lantern only ingests and stores normalized analytics fields from approved events.
- Raw local fields such as free-text journals, exact scores, and sensitive dose context are discarded before normalization.

## Acceptance Rule

- Any feature, asset, event label, hypothesis, or Lantern analytics interpretation that requires or implies a forbidden claim is rejected before production.
- Allowed copy must remain observational and non-clinical.

## Escalation Rule

- When a proposed claim is borderline, route for manual review and remove clinical wording unless the claim can be rewritten as neutral behavior-reporting language.
