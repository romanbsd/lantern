import type { AccountResearchReadiness } from "@lantern/contracts";
import type { Actor } from "@lantern/company-model";
import type { Sql, TransactionSql } from "postgres";

export type CustomerExecutionPolicy = {
  allowed: boolean;
  reason: AccountResearchReadiness["reason"];
  owned: boolean;
  companyId: string | null;
  applicationId: string;
};

export class CustomerExecutionPolicyDeniedError extends Error {
  override readonly name = "CustomerExecutionPolicyDeniedError";
  constructor(readonly reason: CustomerExecutionPolicy["reason"]) {
    super(`CustomerExecutionPolicyDenied:${reason}`);
  }
}

/** Reads all current customer execution controls in one scoped query. */
export async function readCustomerExecutionPolicy(
  sql: Sql | TransactionSql,
  input: {
    companyId: string;
    applicationId: string;
    actor: Actor;
    role: string;
    capability: string;
  },
): Promise<CustomerExecutionPolicy> {
  const [row] = await sql<
    Array<{
      company_id: string;
      application_status: string;
      company_status: string;
      model_actions_enabled: boolean | null;
      has_controls: boolean;
      platform_stopped: boolean | null;
      capability_killed: boolean;
      owned: boolean;
      staff_grant: boolean;
    }>
  >`
    SELECT a.company_id::text, a.status AS application_status, c.status AS company_status,
      controls.model_actions_enabled, controls.application_id IS NOT NULL AS has_controls,
      stop.stopped AS platform_stopped,
      COALESCE(kill.killed, false) AS capability_killed,
      EXISTS (SELECT 1 FROM account_workspaces w WHERE w.company_id = a.company_id AND w.user_id = ${input.actor.id}) AS owned,
      EXISTS (SELECT 1 FROM platform_operator_grants g WHERE g.user_id = ${input.actor.id}) AS staff_grant
    FROM applications a JOIN companies c ON c.id = a.company_id
    LEFT JOIN application_controls controls ON controls.application_id = a.id
    LEFT JOIN platform_emergency_stop stop ON stop.singleton
    LEFT JOIN capability_autonomy_kill_controls kill
      ON kill.application_id = a.id AND kill.capability = ${input.capability}
    WHERE a.id = ${input.applicationId} AND a.company_id = ${input.companyId}
  `;
  const base = {
    applicationId: input.applicationId,
    companyId: row?.company_id ?? null,
    owned: row?.owned ?? false,
  };
  let reason: AccountResearchReadiness["reason"] = "ready";
  if (!row) reason = "authority_revoked";
  // Payload staff identities are minted by the authenticated command relay in
  // a separate namespace from Better Auth accounts. Customer ownership/grants
  // cannot resolve those identities; the signed staff transport establishes
  // their authority. All current execution controls below still apply.
  else if (
    input.actor.kind === "human" &&
    !/^payload-user:[1-9]\d*$/.test(input.actor.id) &&
    !row.owned &&
    !row.staff_grant
  )
    reason = "authority_revoked";
  else if (row.application_status !== "active") reason = "application_inactive";
  else if (row.company_status !== "active") reason = "company_paused";
  else if (!row.has_controls) reason = "controls_missing";
  else if (!row.model_actions_enabled) reason = "models_disabled";
  else if (row.platform_stopped !== false) reason = "platform_stopped";
  else if (row.capability_killed) reason = "capability_killed";
  return { ...base, allowed: reason === "ready", reason };
}
