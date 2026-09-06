import { headers } from "next/headers";
import { redirect } from "next/navigation";

export function operatorLoginPath(nextPath: string): string {
  return `/admin/login?redirect=${encodeURIComponent(nextPath)}`;
}

export async function requireOperatorUser(
  nextPath = "/",
): Promise<{ id: string }> {
  const [{ getPayload }, { default: config }] = await Promise.all([
    import("payload"),
    import("../payload.config"),
  ]);
  const requestHeaders = await headers();
  const payload = await getPayload({ config });
  const authentication = await payload.auth({ headers: requestHeaders });

  if (!authentication.user) redirect(operatorLoginPath(nextPath));

  return { id: String(authentication.user.id) };
}
