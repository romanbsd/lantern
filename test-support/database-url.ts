const TEST_DATABASE_NAME = /(?:^|[_-])test(?:$|[_-])/i;

/**
 * Returns the normal application DATABASE_URL only for explicitly enabled
 * integration tests. The database name guard is deliberately strict: suites
 * create and drop schemas, so an accidental production connection must fail
 * before a client is opened.
 */
export function databaseUrlForTests(
  environment: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (environment.LANTERN_INTEGRATION_TESTS !== "1") return undefined;
  const raw = environment.DATABASE_URL;
  if (!raw)
    throw new Error(
      "DATABASE_URL is required when LANTERN_INTEGRATION_TESTS=1",
    );

  let url: URL;
  try {
    url = new URL(raw);
  } catch (error) {
    throw new Error("DATABASE_URL must be a valid PostgreSQL URL", {
      cause: error,
    });
  }
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:")
    throw new Error("DATABASE_URL must use postgres or postgresql");

  const databaseName = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (!TEST_DATABASE_NAME.test(databaseName))
    throw new Error(
      "Integration tests refuse DATABASE_URL unless its database name contains a standalone 'test' segment",
    );

  // `schema` is understood by some ORMs, not by postgres.js or node-postgres;
  // suites create their own random schemas and set search_path explicitly.
  url.searchParams.delete("schema");
  return url.toString();
}
