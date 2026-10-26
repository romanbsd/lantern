# Dependency audit status for the local pilot

As of the dependency refresh on 2026-10-26, `pnpm audit --prod --json` reports
one **moderate** advisory, [GHSA-67mh-4wv8-2f99](https://github.com/advisories/GHSA-67mh-4wv8-2f99),
for `esbuild@0.18.20`. The advisory concerns the CORS behavior of esbuild's
**development server**. It does not describe compiled output or ordinary
build-time transforms.

The installed paths are `better-auth → drizzle-kit → @esbuild-kit/esm-loader →
@esbuild-kit/core-utils → esbuild` and `@payloadcms/db-postgres → drizzle-kit →
@esbuild-kit/esm-loader → @esbuild-kit/core-utils → esbuild`. The core-utils
package requires `esbuild ~0.18.20`; the advisory is fixed in `0.25.0`, outside
that range. A forced override has not been applied because compatibility with
the legacy loader is unproven. Source review found no direct Lantern runtime
call to esbuild's `serve` API. The pilot exposes the gateway, not an esbuild
development server. This is a bounded exposure assessment, **not** a clean
audit or proof that all indirect runtime paths are unreachable.

Before each release, rerun `pnpm audit --prod` and inspect new advisories. Do
not silently suppress this one or describe the audit as passing. Board task
**#231** tracks removal of the legacy loader path or a packaging proof that
keeps it out of final runtime images. Reassess immediately if a dev server is
introduced, a production-serving esbuild call appears, or the advisory changes.
