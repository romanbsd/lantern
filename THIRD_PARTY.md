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

| Project            | Inspected revision                         | License                          | Current adoption status                                                |
| ------------------ | ------------------------------------------ | -------------------------------- | ---------------------------------------------------------------------- |
| OpenSoul           | `32c1d1cbcb84bffbca39068367ef1ec33daa33c2` | MIT                              | Authentication boundary adapted; no OpenSoul runtime                   |
| Growth OS          | `f059920ec11687d19002cf1893d3fcbc0a0fbb51` | MIT                              | Pinned Python dependency and bounded adapter; no production caller yet |
| BrandCrew          | `b64942513f4f4f2b93500fb9f90f561f321e6cb6` | MIT                              | Concepts assessed only; no material incorporated                       |
| Marketing Agent OS | `9bbd7d814729cdd0f5079811b30cb2e3f7dc8f67` | Apache-2.0 plus upstream notices | Candidate skills assessed only; no material incorporated               |
| Pulse CMO          | `04626391e581f30dd3cfd89b5dab772292ec1d0c` | MIT                              | Concepts assessed only; no material incorporated                       |
| AdClaw             | `25bf9601f30f069dc5c24f4845abc9ce120d809b` | Apache-2.0                       | Integration patterns assessed only; no material incorporated           |

## Incorporated material

### OpenSoul authentication boundary

- Source: `server/src/auth/better-auth.ts` and `packages/db/src/schema/auth.ts` at revision `32c1d1cbcb84bffbca39068367ef1ec33daa33c2`.
- License: MIT; retained at `third_party/opensoul.LICENSE`.
- Lantern files: `packages/server/src/auth.ts`, plus the Better Auth tables in `packages/db/src/schema.ts` and `packages/db/migrations/0001_foundation.sql`.
- Modifications: removed organizations, social login, implicit-local mode, agent tokens, and auto-provisioned companies; retained email/password sessions; added signup-disable, trusted-origin, rate-limit, and single-operator deployment configuration.
- Validation: TypeScript compilation and authenticated/unauthenticated HTTP boundary tests.
