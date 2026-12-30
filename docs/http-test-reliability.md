# Keep HTTP tests on their own listener

Lantern pins a small **test-only Supertest 7.3.2 patch** in
`patches/supertest@7.3.2.patch`, registered in `pnpm-workspace.yaml` and hashed
in `pnpm-lock.yaml`. Install with the normal frozen lockfile workflow. Do not
remove this patch merely because a flaky test passes independently.

## Why it exists

Supertest 7.3.2 converts an IPv6 wildcard listener (`::`) into an IPv4 client
address (`127.0.0.1`). Those addresses need not identify the same service:
an IPv4 listener can coexist on that port. On this development host a native
stress diagnostic reached a different service over IPv4 while `::1` on the same
port reached the expected test application. Earlier full-suite runs reported
varying unexpected 404s and socket hang-ups, while the affected files passed
independently. The diagnostic establishes an address-family routing defect;
it does not prove every earlier socket failure had that single cause.

The patch maps `::` to `::1` instead. IPv4 wildcard listeners still use
`127.0.0.1`; explicit IPv4/IPv6 addresses and server lifecycle behavior are
unchanged. No production listener, authentication, authorization, retry,
assertion, timeout or coverage threshold is altered.

## Reproduce the regression

```sh
pnpm exec vitest run packages/server/test/supertest-loopback.test.ts
```

The test owns both listeners: an IPv6-only wildcard app and an IPv4 decoy on
the **same port**. Both return HTTP 200, but different identities. It asserts
the expected app received one request and the decoy received none. Unpatched
Supertest reaches the decoy; patched Supertest reaches the expected app.
Additional cases exercise explicit IPv4/IPv6 listeners, user-owned server
lifetime and Supertest-owned ephemeral server cleanup. IPv6 must be available;
do not silently skip this regression when listener setup fails.

Then run `./scripts/quality.sh`. Recorded Nock replay remains in its separate
process via `vitest.vcr.config.ts`; the patch does not change that boundary.

## Remove the patch safely

When upgrading Supertest, inspect its `formatServerUrl` implementation. Remove
the pinned patch only when upstream preserves the listener's address family
and the same-port regression passes against the unpatched upstream package.
Update the lockfile and rerun focused tests, the full quality gate and builds.
Do not mask wrong-service responses with request retries or broader expected
status codes. Keep the regression after removing the patch.
