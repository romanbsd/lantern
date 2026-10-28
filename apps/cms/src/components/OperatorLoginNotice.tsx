import { redirect } from "next/navigation";
import { operatorLoginPath } from "../operator-auth";
import { safeOperatorReturnPath } from "../operator-return-path";

export function OperatorLoginNotice({
  searchParams = {},
}: {
  searchParams?: Record<string, string | string[] | undefined>;
}) {
  const supplied = searchParams.redirect;
  const destination = safeOperatorReturnPath(supplied);
  if (supplied !== undefined && destination === null)
    redirect(operatorLoginPath("/"));
  return (
    <section
      aria-label="Staff sign-in required"
      style={{ marginBottom: "1.5rem" }}
    >
      <h2>Sign in to continue</h2>
      <p>Your staff session may have expired, or you may not be signed in.</p>
      <p>
        After signing in, you will return to your requested page. Saved reports
        and drafts remain available. No action will be retried automatically.
      </p>
    </section>
  );
}
