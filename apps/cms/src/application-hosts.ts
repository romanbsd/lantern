const ApplicationSlugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
// ponytail: kept local — CMS is an isolated deployable with no @lantern/* deps;
// mirror of HostnamePattern in @lantern/contracts operator.ts. Sync if changed.
const HostnamePattern =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

type Environment = Readonly<Record<string, string | undefined>>;

export function applicationSlugForHost(
  rawHostname: string | null,
  environment: Environment = process.env,
): string | undefined {
  const hostname = rawHostname?.split(":")[0]?.toLowerCase();
  if (!hostname) return undefined;
  const configured = environment.LANTERN_PUBLIC_HOSTS_JSON ?? "{}";
  const decoded: unknown = JSON.parse(configured);
  if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
    throw new Error("LANTERN_PUBLIC_HOSTS_JSON must be a JSON object");
  }
  const hostMap = new Map<string, string>();
  for (const [host, slug] of Object.entries(decoded)) {
    const normalizedHost = host.toLowerCase();
    if (
      !HostnamePattern.test(normalizedHost) ||
      typeof slug !== "string" ||
      !ApplicationSlugPattern.test(slug)
    ) {
      throw new Error(
        "LANTERN_PUBLIC_HOSTS_JSON contains an invalid host or application slug",
      );
    }
    hostMap.set(normalizedHost, slug);
  }
  const legacyHosts = [
    [environment.SPORE_PUBLIC_HOST, "spore"],
    [environment.MYCOLOGIST_PUBLIC_HOST, "mycologist"],
  ] as const;
  for (const [host, slug] of legacyHosts) {
    if (host) hostMap.set(host.toLowerCase(), slug);
  }
  return hostMap.get(hostname);
}
