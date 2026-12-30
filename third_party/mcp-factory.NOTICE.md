# mcp-factory distribution notice

Lantern builds three provider binaries from [MCP Factory at `6ea2d55`](https://github.com/romanbsd/mcp_factory/tree/6ea2d55d065a8402f604c93b3bd34320553d3d61)
under the [MIT License](https://github.com/romanbsd/mcp_factory/blob/6ea2d55d065a8402f604c93b3bd34320553d3d61/LICENSE).

- `google-play-mcp` and its `config.toml`
- `google-analytics-mcp`
- `app-store-connect-mcp`

The [worker image](../Dockerfile) includes the upstream copyright notice and
MIT license text at `/usr/share/licenses/mcp-factory/LICENSE`. When distributing
these binaries separately, include the upstream `LICENSE` file with them.
