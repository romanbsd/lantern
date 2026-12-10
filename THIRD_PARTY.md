# Third-party provenance

Lantern itself is licensed under the **GNU Affero General Public License v3.0**
(`AGPL-3.0-only`). See [`LICENSE`](LICENSE).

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
| ASO Connect        | `7ecb8d977694e71e9cbd548415e78cf89307a946` | AGPL-3.0                         | Optional pinned MCP adapter; separate service boundary                  |
| app-market-mcp     | `1ba0b15b2177228d0c86d1a330653316f2b1b50c` | MIT                              | Optional read-only market-intelligence MCP adapter                      |
| mcp-factory        | `01bc5f9c49f37f75e1539d6fe5514d38f67b9e45` | First-party (see note)           | Optional provider MCP servers built into the worker image               |

### Vendored submodules

The `vendor/` directory contains pinned Git submodules, not copied source. A
fresh clone needs `git clone --recurse-submodules` (or
`git submodule update --init --recursive`). Each submodule retains its own
license file; the revisions below are the ones this repository pins.

| Submodule                   | Revision                                   | License                          | Retained notice                                     |
| --------------------------- | ------------------------------------------ | -------------------------------- | --------------------------------------------------- |
| `vendor/app-market-mcp`     | `1ba0b15b2177228d0c86d1a330653316f2b1b50c` | MIT                              | `vendor/app-market-mcp/LICENSE`                     |
| `vendor/aso-connect`        | `7ecb8d977694e71e9cbd548415e78cf89307a946` | AGPL-3.0                         | `vendor/aso-connect/LICENSE`                        |
| `vendor/aso-skills`         | `4df730f456c21e42b9a2ea2be89fb32caf787728` | MIT                              | `vendor/aso-skills/LICENSE`                         |
| `vendor/brandcrew`          | `b64942513f4f4f2b93500fb9f90f561f321e6cb6` | MIT                              | `vendor/brandcrew/LICENSE`                          |
| `vendor/marketing-agent-os` | `adb39acf84ce8920bc6880218eba38f6648aa599` | Apache-2.0 plus upstream notices | `vendor/marketing-agent-os/LICENSE` and `NOTICE.md` |
| `vendor/mcp-factory`        | `01bc5f9c49f37f75e1539d6fe5514d38f67b9e45` | First-party, no upstream license | `third_party/mcp-factory.NOTICE.md`                 |
| `vendor/opensoul`           | `32c1d1cbcb84bffbca39068367ef1ec33daa33c2` | MIT                              | `vendor/opensoul/LICENSE`                           |
| `vendor/pulse-cmo`          | `04626391e581f30dd3cfd89b5dab772292ec1d0c` | MIT                              | `vendor/pulse-cmo/LICENSE`                          |

**mcp-factory note:** `vendor/mcp-factory` points at the maintainer's own
repository, which does not yet declare a license. It is treated as first-party
Lantern code under `AGPL-3.0-only`; add a matching `LICENSE` to that repository
before publishing the submodule or distributing its binaries.

### Named first adapters (inspection targets only)

These products are named in the internal milestone plan as preferred first
adapters. They are **not** runtime pins until a slice records exact revision,
license notice, and validation. Full notes live in
`docs/upstream-assessment.md` under "Named first adapters".

| Product                                           | Intended slice                 | Status                                              |
| ------------------------------------------------- | ------------------------------ | --------------------------------------------------- |
| Paperclip (OpenSoul pin as distribution snapshot) | Control plane                  | Inspection/reference; fork deployment outstanding   |
| Garage or hosted S3/B2/Wasabi                     | M04-S05 artifacts              | S3 adapter implemented; live backend not selected   |
| DeepL / Google Cloud Translation                  | M07-S03 draft translation tool | Named; optional later                               |
| Fastlane                                          | M08 Apple store boundary       | Named; pin at implementation                        |
| AppTweak                                          | M08 ASO `source_claim`         | Official HTTPS API adapter; no upstream code copied |
| ASO Connect                                       | M08 App Store operations       | Planned pinned MCP adapter; AGPL service boundary   |
| app-market-mcp                                    | M08 public market intelligence | Preferred MIT read-only MCP adapter                 |
| ASO Copilot                                       | M08 longitudinal ASO           | MIT reference or temporary non-authoritative tool   |
| AppAgent                                          | M08 ASO/release                | Explicitly excluded from core deployment            |
| AppFollow                                         | M11 review ops (optional)      | Named; not started                                  |
| Dittofeed                                         | M09 lifecycle                  | Named; optional Compose profile                     |
| GrowthBook                                        | M10 / M14 experiments          | Named; not started                                  |
| PostHog                                           | M10 / M14 observation          | Named; not started                                  |
| Postiz                                            | M11 social execution           | Named; license review before default image          |
| adport                                            | M12 paid media                 | Named; not started                                  |
| UnifAPI Agents                                    | M05 researcher sensors         | Named; not started                                  |
| Chatwoot                                          | M05 / M16 support              | Theme adapter built; broader native phases planned  |
| Product feedback                                  | M05 / M16                      | **In-house**; Fider rejected; Chatwoot may feed it  |
| E2B or Daytona                                    | M15 coding isolate             | Named; not started                                  |
| Semgrep / CodeQL / OSV                            | M15 security gates             | Named; not started                                  |
| RevenueCat or Adapty                              | M16 subscription revenue       | Named; read-only later                              |

## Incorporated material

### microdiff

- Package: `microdiff` version `1.6.0`, MIT.
- Lantern files: `packages/core/src/store-listings.ts`.
- Use: established structural JSON diff engine for exact store-listing proposal
  previews; Lantern validates, normalizes, and deterministically orders its
  output before persistence.

### AWS SDK for JavaScript S3 client

- Package: `@aws-sdk/client-s3` version `3.1127.0`, Apache-2.0.
- Lantern files: `packages/adapters/src/s3-artifact-blob-store.ts`.
- Use: official S3 protocol client only; Lantern owns application scoping,
  content addressing, integrity verification, metadata authority, and policy.
- Validation: adapter request/limit tests plus PostgreSQL artifact integration
  tests; a real Garage or hosted-S3 smoke test remains pending.

### Recharts

- Package: `recharts` version `3.10.1`, MIT.
- Lantern file: `apps/cms/src/operator-ui/chart.tsx`.
- Use: chart rendering behind one Lantern-owned wrapper; page and domain code
  remain independent of Recharts.
- Validation: wrapper tests require empty series to stay unmounted and verify
  that only stored, populated series are rendered.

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
