# `@lantern/mnemon`

Lantern's in-process TypeScript retrieval-memory engine. It stores insights,
edges, and optional embeddings in PostgreSQL with pgvector. It has no CLI or
SQLite dependency and performs no network I/O except through an explicitly
injected embedding provider.

This is in-house source, initially copied from Mnemon and now maintained as a
Lantern workspace package. See [ORIGIN.md](ORIGIN.md) for provenance and the
[roadmap](../../docs/autonomous-mobile-app-company-milestone-plan.md) for the
tenant-safety work required before production activation.

```ts
import { createMnemon, LlamaCppEmbeddingProvider } from "@lantern/mnemon";

const mnemon = createMnemon({
  // Required and opaque. Lantern's adapter derives its composite value from
  // canonical company/application UUIDs; never accept model-provided values.
  namespace,
  databaseUrl: process.env.MNEMON_DATABASE_URL,
  embeddingProvider: new LlamaCppEmbeddingProvider(),
});

await mnemon.remember({ content: "Prefer TypeScript for new services." });
await mnemon.upsert({
  id: canonicalMemoryId,
  content: "Evidence-backed lifecycle learning",
  metadata: { confidence: 0.9, evidenceIds: [evidenceId] },
});
const { results } = await mnemon.recall({ query: "language preference" });
const brief = await mnemon.recall({
  query: "language preference",
  brief: true,
});
await mnemon.close();
```

Every Mnemon instance is permanently scoped to one required namespace. All
insights, settings, operations, searches, and graph traversals include that
namespace, and PostgreSQL composite foreign keys reject edges whose endpoints
do not exist in it. Do not accept a namespace from agent output; Lantern's
adapter must derive it from the authoritative application UUID.

The current imported API requires Node.js 22+ and PostgreSQL with the `vector`
extension. From the Lantern repository root:

```bash
pnpm install
pnpm --filter @lantern/mnemon typecheck
pnpm --filter @lantern/mnemon test:unit

# Optional real-PostgreSQL tests; the database must provide pgvector.
MNEMON_DATABASE_URL=postgresql://... pnpm --filter @lantern/mnemon test:integration
```

`upsert` is the replay-safe primitive for caller-owned records: it preserves a
stable UUID, stores JSON metadata, permits distinct managed records with equal
content, and revives a previously forgotten projection without duplicating its
row. Normal `remember` calls retain content deduplication.

The library works without embeddings. If configured, document texts are
prefixed with `search_document: ` and queries with `search_query: `.
`OpenAIEmbeddingProvider` talks to an explicitly configured OpenAI-compatible
`/v1/embeddings` endpoint and accepts an optional `MNEMON_EMBED_API_KEY`.
Embedding HTTP calls default to a 10-second timeout, configurable with
`timeoutMs` or `MNEMON_EMBED_TIMEOUT_MS`.
`recall({ brief: true })` flattens whitespace and truncates content to 240 code
points; full text remains available through `get(id)`.

Comparison against the original Go and optional C++ implementations is
`pnpm --filter @lantern/mnemon test:parity`. The harness disables embeddings
and uses wall-clock timestamps because those CLIs cannot ingest fixture vectors
or `createdAt`. Architectural differences—no auto-replace and no auto-prune—are
documented in [docs/parity.md](docs/parity.md).

`search` ranks by English `tsvector` plus stored-token overlap. `list` returns
active insights by creation time with optional source/category/time filters.
`status` and `log` expose store counts and the durable operation log. Recall
graph expansion is a per-anchor beam scored in PostgreSQL. `remember` returns a
diff suggestion (`ADD`, `UPDATE`, `CONFLICT`, or `DUPLICATE`) but never replaces
an insight automatically.
