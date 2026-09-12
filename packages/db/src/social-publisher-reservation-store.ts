import { mastodonPublicationCapability } from "@lantern/contracts";
import type { Sql } from "postgres";

// Statuses that still hold an account's frequency-policy slot: a proposal
// approved but not yet executed (or mid-execution/reconciling) must count
// the same as a succeeded publish, or a second proposal for the same
// account could be approved before the first ever executes and both later
// collide at execute-time, where the shared external-action runtime's
// fixed, short retry backoff cannot honor the policy's much longer
// minimum-gap/window durations.
const SOCIAL_PUBLISH_FREQUENCY_RESERVING_STATUSES = [
  "pending_approval",
  "approved",
  "executing",
  "reconciling",
  "succeeded",
] as const;

export type SocialPublishReservation = {
  readonly request: unknown;
  readonly createdAt: string;
  readonly status: string;
  readonly completedAt: string | null;
};

export interface SocialPublisherReservationStore {
  /**
   * Every external_action reserving the account's frequency-policy slot,
   * scoped directly by company + the real account identity embedded in the
   * request (not by application/connection): the same real Mastodon account
   * can be connected to more than one application in a company, and a
   * single indexed query here avoids the per-application store fan-out that
   * scanning every application's own connections would require.
   */
  recentReservations(
    companyId: string,
    accountIdentity: string,
  ): Promise<readonly SocialPublishReservation[]>;

  /**
   * Serializes the frequency-policy check and the resulting propose() insert
   * for one (company, account) pair using the same advisory-lock key the
   * execute-time adapter takes (see withPublicationLock in
   * social-publisher-actions.ts), so a proposal and an execution for the
   * same account can never race each other either: whichever gets there
   * first holds the account until it commits. Unlike an in-process mutex,
   * this closes the race across every server/worker process, not just
   * within one.
   */
  withAccountReservationLock<T>(
    companyId: string,
    accountIdentity: string,
    fn: () => Promise<T>,
  ): Promise<T>;
}

export class PostgresSocialPublisherReservationStore implements SocialPublisherReservationStore {
  constructor(private readonly sql: Sql) {}

  async recentReservations(
    companyId: string,
    accountIdentity: string,
  ): Promise<readonly SocialPublishReservation[]> {
    const rows = await this.sql<
      Array<{
        request: unknown;
        created_at: Date;
        status: string;
        completed_at: Date | null;
      }>
    >`
      SELECT request, created_at, status, completed_at
        FROM external_actions
       WHERE company_id = ${companyId}
         AND action_type = ${mastodonPublicationCapability}
         AND status = ANY(${SOCIAL_PUBLISH_FREQUENCY_RESERVING_STATUSES}::text[])
         AND request->>'accountIdentity' = ${accountIdentity}
    `;
    return rows.map((row) => ({
      request: row.request,
      createdAt: row.created_at.toISOString(),
      status: row.status,
      completedAt: row.completed_at?.toISOString() ?? null,
    }));
  }

  async withAccountReservationLock<T>(
    companyId: string,
    accountIdentity: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const result = await this.sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`social-publication-account:${companyId}:${accountIdentity}`}, 0))`;
      return await fn();
    });
    return result as T;
  }
}
