# mcp-factory notice

`vendor/mcp-factory` points at the maintainer's own repository
<https://github.com/romanbsd/mcp_factory>, pinned at revision
`01bc5f9c49f37f75e1539d6fe5514d38f67b9e45`.

The upstream repository does not currently contain a `LICENSE` file. The
maintainer intends this code to be distributed under the same terms as Lantern
(`AGPL-3.0-only`). A matching `LICENSE` should be added to the upstream
repository before publishing the submodule or distributing its binaries.

The provider MCP binaries are optional and are only included in the Docker
worker image when that build stage is enabled.
