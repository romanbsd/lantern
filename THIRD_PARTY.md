# Third-party provenance

The inspected sources and decisions are documented in `docs/upstream-assessment.md`.

When code, prompts, schemas, fixtures, or templates are incorporated, add an entry containing:

- project and source URL;
- exact revision;
- license and retained notice path;
- files or concepts reused;
- Lantern modifications;
- validation performed;
- update/review owner.

Inspected upstreams and current adoption status:

| Project            | Inspected revision                         | License                          | Current adoption status                                                 |
| ------------------ | ------------------------------------------ | -------------------------------- | ----------------------------------------------------------------------- |
| OpenSoul           | `32c1d1cbcb84bffbca39068367ef1ec33daa33c2` | MIT                              | Authentication boundary adapted; no OpenSoul runtime                    |
| Growth OS          | `f059920ec11687d19002cf1893d3fcbc0a0fbb51` | MIT                              | Pinned Python dependency and bounded adapter; no production caller yet  |
| BrandCrew          | `b64942513f4f4f2b93500fb9f90f561f321e6cb6` | MIT                              | Reviewed workflow concepts adapted into Lantern role packs              |
| Marketing Agent OS | `adb39acf84ce8920bc6880218eba38f6648aa599` | Apache-2.0 plus upstream notices | Reviewed evidence and quality concepts adapted into Lantern role packs  |
| Pulse CMO          | `04626391e581f30dd3cfd89b5dab772292ec1d0c` | MIT                              | Reviewed orchestration concepts adapted into Lantern role packs         |
| ASO Skills         | `4df730f456c21e42b9a2ea2be89fb32caf787728` | MIT                              | Reviewed ASO context and audit concepts adapted into Lantern role packs |
| AdClaw             | `25bf9601f30f069dc5c24f4845abc9ce120d809b` | Apache-2.0                       | Integration patterns assessed only; no material incorporated            |

## Incorporated material

### Marketing role-pack concepts

- Sources: the four exact submodule revisions in the table above.
- License notices: retained in each `vendor/*/LICENSE`; no upstream source or
  prompt text was copied into Lantern.
- Lantern files: `packages/agent-runtime/src/marketing-role-packs.ts` and
  `packages/agent-runtime/src/role-delegation.ts`.
- Modifications: clean-room, typed role ownership and delegation policies;
  application-scoped evidence validation; immutable role revisions; and
  durable Lantern child runs replace upstream filesystem, SQLite, chat, cron,
  or direct-publication assumptions.
- Validation: role-policy unit tests, child-run lineage and refusal tests,
  canonical schema validation, and PostgreSQL child-run integration coverage.
- Review owner: Lantern maintainers. Upstream refreshes are explicit review
  events and must update both the pinned submodule and role revision.

### OpenSoul authentication boundary

- Source: `server/src/auth/better-auth.ts` and `packages/db/src/schema/auth.ts` at revision `32c1d1cbcb84bffbca39068367ef1ec33daa33c2`.
- License: MIT; retained at `third_party/opensoul.LICENSE`.
- Lantern files: `packages/server/src/auth.ts`, plus the Better Auth tables in `packages/db/src/schema.ts` and `packages/db/migrations/0001_foundation.sql`.
- Modifications: removed organizations, social login, implicit-local mode, agent tokens, and auto-provisioned companies; retained email/password sessions; added signup-disable, trusted-origin, rate-limit, and single-operator deployment configuration.
- Validation: TypeScript compilation and authenticated/unauthenticated HTTP boundary tests.
