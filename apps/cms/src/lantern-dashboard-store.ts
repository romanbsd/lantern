import {
  createDatabaseClient,
  PostgresGrowthStageStore,
  PostgresEvidenceStore,
  PostgresDashboardStore,
  PostgresRunStore,
  PostgresScheduleStore,
  PostgresApplicationEconomicsStore,
  PostgresExternalActionStore,
  PostgresCapabilityReliabilityStore,
  PostgresCapabilityAutonomyStore,
  PostgresBilledToolAdmissionReadStore,
  PostgresExternalActionAdmissionReadStore,
  PostgresBilledToolRecoveryQueueStore,
  PostgresBilledToolRecoveryHistoryStore,
  PostgresBilledToolDiagnosticStore,
  PostgresGitHubIssueReceiptStore,
  PostgresPaidMediaDraftStore,
  PostgresPaidMediaReconciliationStore,
  PostgresIntegrationConnectionStore,
  PostgresSocialListeningStore,
  PostgresSupportProductSignalStore,
  PostgresSupportEventStore,
  type DatabaseClient,
} from "@lantern/db";
import { resolveSecret } from "@lantern/config";
import {
  PayloadActionReadService,
  PostgresPayloadPublicationRepository,
} from "@lantern/publishing";

type DashboardResources = {
  database: DatabaseClient;
  store: PostgresDashboardStore;
};

const dashboardGlobal = globalThis as typeof globalThis & {
  lanternDashboardResources?: DashboardResources;
};

export function getLanternDashboardStore(): PostgresDashboardStore {
  return getDashboardResources().store;
}
export function getLanternGrowthStageStore() {
  return new PostgresGrowthStageStore(getDashboardResources().database.sql);
}
export function getLanternStageEvidenceStore(): Pick<
  PostgresEvidenceStore,
  "getManyForModel"
> {
  const store = new PostgresEvidenceStore(getDashboardResources().database.sql);
  return {
    getManyForModel: (applicationId: string, evidenceIds: readonly string[]) =>
      store.getManyForModel(applicationId, evidenceIds),
  };
}

export function getLanternRunStore(): Pick<
  PostgresRunStore,
  "get" | "listRecentCompleted" | "listRecent" | "listMissionRuns"
> {
  const store = new PostgresRunStore(getDashboardResources().database.sql);
  return {
    get: (applicationId, runId) => store.get(applicationId, runId),
    listRecentCompleted: (applicationId, capability) =>
      store.listRecentCompleted(applicationId, capability),
    listRecent: (applicationId, capability) =>
      store.listRecent(applicationId, capability),
    listMissionRuns: (applicationId, missionId) =>
      store.listMissionRuns(applicationId, missionId),
  };
}

export function getLanternScheduleStore(): Pick<PostgresScheduleStore, "list"> {
  const store = new PostgresScheduleStore(getDashboardResources().database.sql);
  return { list: (id) => store.list(id) };
}
export function getLanternGitHubIssueReceiptStore() {
  return new PostgresGitHubIssueReceiptStore(
    getDashboardResources().database.sql,
  );
}

export function getLanternApplicationEconomicsStore() {
  return new PostgresApplicationEconomicsStore(
    getDashboardResources().database.sql,
  );
}

export function getLanternSocialListeningStore() {
  return new PostgresSocialListeningStore(getDashboardResources().database.sql);
}
export function getLanternSupportProductSignalStore() {
  return new PostgresSupportProductSignalStore(
    getDashboardResources().database.sql,
  );
}
export function getLanternSupportEventStore() {
  return new PostgresSupportEventStore(getDashboardResources().database.sql);
}

export function getLanternExternalActionStore() {
  return new PostgresExternalActionStore(getDashboardResources().database.sql);
}

export function getLanternPayloadActionReadService() {
  const { database } = getDashboardResources();
  return new PayloadActionReadService(
    new PostgresExternalActionStore(database.sql),
    new PostgresPayloadPublicationRepository(database.sql),
  );
}

export function getLanternPaidMediaStores() {
  const { database } = getDashboardResources();
  return {
    drafts: new PostgresPaidMediaDraftStore(database.sql),
    reconciliation: new PostgresPaidMediaReconciliationStore(database.sql),
    connections: new PostgresIntegrationConnectionStore(database.sql),
  };
}

export function getLanternCapabilityReliabilityStore() {
  return new PostgresCapabilityReliabilityStore(
    getDashboardResources().database.sql,
  );
}

export function getLanternCapabilityAutonomyStore() {
  return new PostgresCapabilityAutonomyStore(
    getDashboardResources().database.sql,
  );
}

export function getLanternBilledToolAdmissionReadStore() {
  return new PostgresBilledToolAdmissionReadStore(
    getDashboardResources().database.sql,
  );
}

export function getLanternExternalActionAdmissionReadStore() {
  return new PostgresExternalActionAdmissionReadStore(
    getDashboardResources().database.sql,
  );
}

export function getLanternBilledToolRecoveryQueueStore() {
  return new PostgresBilledToolRecoveryQueueStore(
    getDashboardResources().database.sql,
  );
}

export function getLanternBilledToolRecoveryHistoryStore() {
  return new PostgresBilledToolRecoveryHistoryStore(
    getDashboardResources().database.sql,
  );
}

export function getLanternBilledToolDiagnosticStore() {
  return new PostgresBilledToolDiagnosticStore(
    getDashboardResources().database.sql,
  );
}

function getDashboardResources(): DashboardResources {
  if (dashboardGlobal.lanternDashboardResources)
    return dashboardGlobal.lanternDashboardResources;

  const databaseUrl = resolveSecret(process.env, {
    name: "LANTERN_DATABASE_URL",
  }).reveal();
  const database = createDatabaseClient(databaseUrl);
  const store = new PostgresDashboardStore(database.sql);
  dashboardGlobal.lanternDashboardResources = { database, store };
  return dashboardGlobal.lanternDashboardResources;
}
