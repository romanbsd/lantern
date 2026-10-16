import { notFound } from "next/navigation";
import { z } from "zod";
import {
  ApplicationIdSchema,
  PayloadActionDetailSchema,
} from "@lantern/contracts";
import { ExternalActionNotFoundError } from "@lantern/db";
import { createLogger, normalizeError } from "@lantern/observability";
import { requireOperatorUser } from "../../../../../operator-auth";
import { getLanternPayloadActionReadService } from "../../../../../lantern-dashboard-store";
import { OperatorPayloadActionDetail } from "../../../../../components/OperatorPayloadActionDetail";

const logger = createLogger({ service: "lantern-cms" });
export default async function ContentActionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ applicationId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { applicationId: rawId } = await params;
  const operator = await requireOperatorUser(
    `/applications/${rawId}/content-actions`,
  );
  const app = ApplicationIdSchema.safeParse(rawId);
  if (!app.success) notFound();
  const applicationId = app.data.toLowerCase();
  const query = z
    .object({ actionId: z.uuid().optional() })
    .strict()
    .safeParse(await searchParams);
  let detail = null;
  if (query.success && query.data.actionId) {
    const actionId = query.data.actionId.toLowerCase();
    try {
      detail = PayloadActionDetailSchema.parse(
        await getLanternPayloadActionReadService().get(applicationId, actionId),
      );
      if (
        detail.applicationId !== applicationId ||
        detail.actionId !== actionId
      )
        throw new Error("Payload detail response scope mismatch");
    } catch (error) {
      const fields = {
        eventType: "payload.action_detail_unavailable",
        applicationId,
        actionId,
        actor: operator.id,
        err: normalizeError(error),
      };
      if (error instanceof ExternalActionNotFoundError) {
        logger.warn(fields, "Payload action detail unavailable");
        notFound();
      }
      logger.error(fields, "Payload action detail unavailable");
      throw new Error("Payload action detail unavailable", { cause: error });
    }
  }
  return (
    <main className="space-y-5">
      <h1 className="text-xl font-semibold">Content actions</h1>
      <p>
        Inspect a canonical Payload publication action without issuing a
        provider request.
      </p>
      <form method="get">
        <label htmlFor="payload-action-id">Action UUID</label>{" "}
        <input
          id="payload-action-id"
          name="actionId"
          required
          defaultValue={query.success ? query.data.actionId : ""}
        />{" "}
        <button type="submit">Inspect</button>
      </form>
      {!query.success ? (
        <p role="alert">
          Use a canonical action UUID; unsupported filters are refused.
        </p>
      ) : null}
      {detail ? <OperatorPayloadActionDetail detail={detail} /> : null}
    </main>
  );
}
