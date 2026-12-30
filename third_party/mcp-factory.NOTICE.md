# mcp-factory notice

`vendor/mcp-factory` points at the maintainer's own repository
<https://github.com/romanbsd/mcp_factory>, pinned at revision
`0f34222ae85207c95b04c94a6d51dad18fb28cff`.

The workspace manifest declares MIT. The core library, provider-auth and
Google Analytics manifests inherit that declaration. Google Play and App Store
Connect omit the license field at this revision. There is no standalone
upstream LICENSE file in the pinned tree.

The worker build copies three provider binaries from the separate Rust build
stage. Before distributing those binaries or the worker image, obtain the
maintainer's explicit terms for the two undeclared packages and preserve the
corresponding copyright and license notices. The Lantern license covers the
Lantern integration code.
