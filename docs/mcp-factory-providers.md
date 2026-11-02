# In-house provider MCPs

Lantern pins Play, Google Analytics and App Store Connect together in
`vendor/mcp-factory` at `01bc5f9c49f37f75e1539d6fe5514d38f67b9e45`.
The parent submodule revision is the build source of truth; provider domain
contracts and connection manifest revisions are independent of package version.

## Build and disk use

```sh
git submodule update --init vendor/mcp-factory
./scripts/build-mcp-factory.sh
node scripts/check-mcp-factory.mjs
```

After building the application packages, add `--contracts` to the check command
to validate Lantern's production GA4 request and all four Apple mutations against
the built servers' input schemas. This uses simulated responses and makes no
provider call. In particular,
protobuf `int64` limits must be encoded as strings on the MCP wire while Lantern
retains numeric row limits in its canonical request.

Use `./scripts/build-mcp-factory.sh --verify` to run the shared core's Rust tests
before building, reusing the same temporary release target. The shared HTTP
client disables automatic redirects and implicit retries: one tool call is one
HTTP attempt. Unknown mutation outcomes require reconciliation by Lantern.

One locked release workspace build shares dependencies across all three servers.
It installs into `var/tools` (override `LANTERN_TOOLS_DIR`), then deletes only its
own `mktemp` Cargo target. Failed builds also remove intermediates and leave
installed binaries untouched. This intentionally trades warm rebuild speed for
disk space. It does not delete Cargo's registry/download cache or another
checkout's targets. Docker uses the same three-package build and deletes its
target in the same layer, retaining only executables in `/out` for the worker.

Commands, with defaults for native execution:

| Environment variable                    | Default                                               |
| --------------------------------------- | ----------------------------------------------------- |
| `LANTERN_GOOGLE_PLAY_MCP_COMMAND`       | Existing Play command configuration                   |
| `LANTERN_GOOGLE_ANALYTICS_MCP_COMMAND`  | `<working directory>/var/tools/google-analytics-mcp`  |
| `LANTERN_APP_STORE_CONNECT_MCP_COMMAND` | `<working directory>/var/tools/app-store-connect-mcp` |

Run native workers from the Lantern root or configure absolute command paths.
Docker selects `/usr/local/bin/<server>` explicitly. Do not depend on the shell's
`google-analytics-mcp`: it may still point to the older Python server.

## Credentials and authority

Existing application-scoped connection secrets are reused. Lantern resolves the
connection secret, obtains a short-lived bearer token and starts a private MCP
stdio session. Analytics and Apple get an explicit mode-0600 temporary config,
the selected origin/profile and only the safe default process environment plus
their token/config variables. Parent API keys and ambient ADC are not inherited.
Temporary configuration is removed after close, including failures.

The build installs separate `<server>.toml` reference configs and keeps Play's
legacy `config.toml`. Analytics and Apple always select their private config.
For manual server use, explicitly select the relevant reference config with
`MCP_FACTORY_CONFIG`; never let Apple or Analytics inherit Play's config.

Agents receive Lantern capabilities, not the MCP's raw tool list. Deterministic
collectors bind the property/app/stream/report request before invoking tools.
PostgreSQL, canonical normalization, immutable raw evidence, accounting, approval
and reconciliation remain Lantern responsibilities. There is no native retry
after an MCP failure and no new write authority.

## Implemented transport boundaries

GA4 collection uses `analyticsdata_v1beta_properties_runReport` through the
`analyticsdata_read` profile. It reuses the existing validated report request,
stream/event filters, row limit, raw response and normalizer. It does not ingest
the compact workflows' omitted/summary data as a complete report.

Apple listing collection, publication preflight and analytics report metadata
traversal use exact generated GET operations through MCP. Canonical Apple
collectors still select versions, enforce report-request binding, validate
pagination and retain immutable evidence. The `all` profile makes the required
metadata and report methods available inside the private adapter session; the
transport's fixed GET route allowlist prevents mutation dispatch.

Two operations remain explicitly native: newer screenshot placements reads
(absent from the pinned generated tools), and signed report segment downloads
(the original compressed bytes are needed for integrity/provenance). These are
operation choices, not failure fallback. Credential/account health checks remain
direct checks and do not certify MCP executable availability.

Approved Apple updates and locale creates now use a scope-bound MCP writer.
ASO Connect still validates metadata and supplies readback through Lantern's
existing deterministic publication workflow. The writer accepts only the two
raw localization updates and two raw locale creates, bound to the fresh app,
version, app-info and localization IDs and approved target locales. Unknown
responses, identity mismatches and transport failures require reconciliation;
there is no fallback to ASO Connect writes. Result evidence includes both the
ASO readback source and MCP execution transport. See
[the write slice](slice-mcp-apple-approved-writes.md). Do not use
`metadata_apply`: it is a multi-operation workflow and defaults to writing
without explicit `dryRun:true`.
ASO Skills and `app-market-mcp` retain their knowledge and public-market roles.

## Validation boundaries

Offline adapter tests cover canonical report/listing output, scope refusal,
request mapping, provider failures without fallback, raw output bounds and real
stdio session cleanup. Local discovery verifies all built binaries with auth
disabled and makes no provider calls. Neither proves real-account authorization
or an Apple publish. Use the existing bounded pilot and approval gates for those.
