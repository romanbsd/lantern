# Firepanda search for public forum scouting

Lantern uses Firepanda only for its fixed `search` MCP tool. Scrape, crawl, map,
and fetch are not enabled. A search result is untrusted discovery metadata; the
worker validates its HTTPS origin and numeric Permies topic path, then retrieves
the original thread through Lantern's DNS-pinned public-forum reader before it
records original-thread evidence.

## Runtime configuration

Set `LANTERN_FIREPANDA_COMMAND` and `LANTERN_FIREPANDA_LIGHTPANDA` to absolute
paths for the Firepanda and Lightpanda executables. `LANTERN_FIREPANDA_TIMEOUT_MS`
defaults to 15000 and accepts 1000–60000 milliseconds. The worker passes only
the fixed Firepanda argument pair `--lightpanda <configured-path>` and sends a
minimal environment with no Lantern credentials or search-engine endpoint
overrides. Leave Firepanda unconfigured to fail closed when a source has a
positive `maxSearches` allowance. A source with `maxSearches: 0` keeps the
existing category-discovery path.

The production worker image builds Firepanda from upstream commit
`6c0dcdcaa376efb143e64bda1ffcf00061bdf3f5` with `cargo build --locked --release`.
It installs Lightpanda 1.0.2 through the pinned repository's
`scripts/install-lightpanda.py`; that installer checks the release asset's
published SHA-256 before replacing the output and writes
`/usr/local/bin/lightpanda.json` with the release and digest. The worker image
sets both executable paths to `/usr/local/bin` and runs as its normal `node`
user.

For a native deployment, build the same Firepanda commit and install Lightpanda
1.0.2 with that upstream installer. Keep both binaries operator-managed and
configure their absolute paths; do not pass arguments from forum policies or
search results.

## Bounds and evidence

Each Firepanda call is site-scoped with the reviewed `permies.com` host. Lantern
counts one logical query before dispatch, including failed or cancelled calls;
Firepanda's internal engine fallback is part of that query. The worker respects
the smallest of source search allowance, remaining cycle allowance, and query
count. It validates and deduplicates numeric topic IDs across results, caps the
candidate union before original-page reads, and uses the existing approved
reader and evidence projector. Search snippets are never represented as
original-thread content. Application, control, emergency-stop, current-policy,
connection, and cancellation checks gate each dispatch and each original-page
read, including the check after the asynchronous call.
