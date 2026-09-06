# Eve RunWisp Payload fleet control plane — implementation record

This file records what shipped relative to the original Codex/plan draft.
Operator procedures live in [eve-fleet-operations.md](eve-fleet-operations.md)
and [eve-self-hosting-notes.md](eve-self-hosting-notes.md). Agent rules:
[AGENTS.md](../AGENTS.md) § Eve fleet (RunWisp).

## Implemented topology

```text
systemd
  └── lantern-runwisp.service
       ├── eve-director      :20200
       ├── eve-researcher    :20201
       ├── … (eight marketing roles)
       └── eve-lifecycle-manager :20207

Lantern PostgreSQL
  └── eve_fleet_agents   (desired state)

Payload /admin/agents
  └── view + OperatorCommandService relay (not SoT)

eve-fleet CLI
  └── validate | sync | doctor | health | status | logs
```

## Claim level

**implemented → focused-tested** (contracts, store, render/reconcile, Unix
client, Payload Agents UI, recovery CLI).

Not yet **production proven**: credentialed Eve mid-turn restart / Workflow
lock release on the pinned Eve build; clean VPS cutover drill.

## Packages / surfaces

| Surface           | Location                                                  |
| ----------------- | --------------------------------------------------------- |
| Contracts         | `packages/contracts/src/eve-fleet.ts`                     |
| Store + migration | `packages/db` (`0028_eve_fleet_agents.sql`)               |
| RunWisp adapter   | `packages/runwisp` (pin `runwisp@0.16.3`)                 |
| Service + routes  | `packages/server` (`eve-fleet-service`, `payload-agents`) |
| Recovery CLI      | `packages/eve-fleet`                                      |
| Payload UI        | `apps/cms` Agents views                                   |
| systemd           | `deploy/systemd/lantern-runwisp.service`                  |

## Explicit non-features

- No Payload `agents` collection as source of truth
- No per-role Eve systemd template
- No public RunWisp HTTP proxy
- No secret material in generated TOML / JSON (paths only)
