import type { JsonValue, Run } from "@lantern/company-model";
import {
  ApplicationIdSchema,
  MastodonDispatchStartedSchema,
  MastodonDispatchResultSchema,
  MastodonDispatchGapReceiptSchema,
  MastodonReconciliationRecordSchema,
  MastodonRecoveryAcceptanceReceiptSchema,
  SocialPublicationActionRequestSchema,
  mastodonAccountIdentity,
} from "@lantern/contracts";
import { SecretResolutionError } from "@lantern/config";
import { SocialExportNotFoundError, canonicalSha256 } from "@lantern/db";
import { createLogger } from "@lantern/observability";
import { randomUUID } from "node:crypto";
import { dispatchGapFixture } from "../../../test-support/mastodon-dispatch-gap-fixture.js";
import { createMastodonReconciler } from "./../src/mastodon-reconciliation.js";
import { createMastodonRecoveryReadHandler } from "./../src/mastodon-recovery-read.js";
import { MastodonRecoveryReadService } from "./../../server/src/mastodon-recovery-read-service.js";
import { mastodonRecoveryReadCapability } from "@lantern/contracts";
import type { PostgresMastodonDispatchStore } from "@lantern/db";
import type { PostgresMastodonRecoveryAcceptanceStore } from "@lantern/db";
import { MastodonRecoveryAcceptanceService } from "./../../server/src/mastodon-recovery-acceptance-service.js";
import { MastodonClient } from "@lantern/adapters";
import { verifyMastodonRecoveryCandidate } from "./../../core/src/mastodon-recovery.js";
import { normalizeMastodonRecoveryCandidate } from "./../../adapters/src/mastodon.js";
import { buildMastodonPublicationEvidence } from "./../../db/src/social-publication-evidence.js";
import { MastodonError } from "@lantern/adapters";
import { describe, expect, it, vi } from "vitest";
import { type MastodonClientLike } from "./../src/social-publisher-actions.js";
import { ExternalActionExecutionError } from "./../src/external-action-runtime.js";
import {
  applicationId,
  companyId,
  connectionId,
  packageId,
  accountIdentity,
  secretToken,
  revision,
  headPackage,
  buildCampaign,
  campaign,
  connection,
  buildAction,
  harness,
  run,
} from "./social-publisher-harness.js";

describe("Social publisher (Mastodon) external action", () => {
  describe("verified operator recovery acceptance", () => {
    async function fixture() {
      const action = buildAction(),
        request = SocialPublicationActionRequestSchema.parse(action.request);
      const status = {
        ...(await harness().postStatus(
          { idempotencyKey: "test-status-probe", status: revision.copy },
          new AbortController().signal,
        )),
        created_at: "2026-10-08T12:00:00.000Z",
      };
      const observation = MastodonReconciliationRecordSchema.parse({
        id: randomUUID(),
        applicationId,
        companyId,
        actionId: action.id,
        admissionId: randomUUID(),
        leaseId: randomUUID(),
        attempt: 1,
        dispatchSequence: 1,
        requestSha256: action.requestSha256,
        recordedAt: "2026-10-08T12:00:01.000Z",
        phase: "reconciliation_observed",
        version: "mastodon_reconciliation_observation_v1",
        dispatchStartedId: randomUUID(),
        providerResultId: randomUUID(),
        outcome: "unique_candidate",
        targetTextSha256: canonicalSha256(
          revision.copy.replace(/\s+/g, " ").trim(),
        ),
        windowStartedAt: "2026-10-08T11:59:30.000Z",
        windowEndedAt: "2026-10-08T12:02:00.000Z",
        readStartedAt: "2026-10-08T12:00:00.000Z",
        readCompletedAt: "2026-10-08T12:00:01.000Z",
        candidateCount: 1,
        matchingCandidateCount: 1,
        responseSha256: canonicalSha256([status]),
        observedStatusId: status.id,
        observedStatusSha256: canonicalSha256(status),
        failureKind: null,
        sourceClaim: true,
        dispatchPermissionGranted: false,
        replayPermissionGranted: false,
      });
      const input = {
        requestId: randomUUID(),
        actionId: action.id,
        attributionEvidenceId: randomUUID(),
        expectedAttributionSha256: "a".repeat(64),
        reason: "Accept historical publication",
        publicationAcceptanceAcknowledged: true,
      };
      const receipt = MastodonRecoveryAcceptanceReceiptSchema.parse({
        applicationId,
        evidenceId: randomUUID(),
        publicationEvidenceId: randomUUID(),
        actorId: "operator",
        input,
        observationId: observation.id,
        verifiedStatusSha256: canonicalSha256(status),
        verifiedAt: new Date().toISOString(),
        recordedAt: new Date().toISOString(),
        actionMaterialized: true,
        dispatchPermissionGranted: false,
        replayPermissionGranted: false,
      });
      const store = {
        prepare: vi.fn<PostgresMastodonRecoveryAcceptanceStore["prepare"]>(
          async () => ({ kind: "target", action, request, observation }),
        ),
        materialize: vi.fn<
          PostgresMastodonRecoveryAcceptanceStore["materialize"]
        >(async () => receipt),
      };
      const connections = { get: vi.fn(async () => connection) },
        audit = vi.fn(async () => {}),
        logger = createLogger({ service: "acceptance-test", level: "silent" }),
        warn = vi.spyOn(logger, "warn");
      const client = {
        verifyCredentials: vi.fn(async () => ({
          id: "42",
          username: "spore",
          acct: "spore",
          url: "https://mastodon.social/@spore",
        })),
        getStatus: vi.fn(async () => status),
        close: vi.fn(async () => {}),
      };
      const factory = vi.fn(() => client),
        service = new MastodonRecoveryAcceptanceService(
          store,
          connections,
          audit,
          logger,
          factory,
        );
      return {
        action,
        request,
        status,
        observation,
        input,
        receipt,
        store,
        connections,
        audit,
        warn,
        client,
        factory,
        service,
      };
    }
    it("verifies account/status once, forwards only validated proof and logs a deduplicable confirmation", async () => {
      const t = await fixture();
      expect(
        await t.service.accept(applicationId, t.input, "operator"),
      ).toEqual(t.receipt);
      expect(t.client.getStatus).toHaveBeenCalledWith(
        t.status.id,
        expect.any(AbortSignal),
      );
      expect(t.client.close).toHaveBeenCalledOnce();
      expect(t.store.materialize).toHaveBeenCalledWith(
        applicationId,
        t.input,
        "operator",
        expect.objectContaining({
          status: normalizeMastodonRecoveryCandidate(t.status),
          connectionSha256: canonicalSha256(connection),
        }),
      );
      expect(t.audit).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: "social_publication.recovery_acceptance.confirmed",
          metadata: expect.objectContaining({
            confirmationOnly: true,
            deduplicationKey: `${applicationId}:${t.receipt.evidenceId}`,
          }),
        }),
      );
      expect(JSON.stringify(t.audit.mock.calls)).not.toContain(t.input.reason);
    });
    it("uses the same canonical publication envelope and identity for normal and recovered publication", async () => {
      const t = await fixture();
      const publication = verifyMastodonRecoveryCandidate(
        t.request,
        t.observation,
        normalizeMastodonRecoveryCandidate(t.status),
      );
      const at = "2026-10-08T12:00:01.000Z",
        e = buildMastodonPublicationEvidence(t.action, publication, at);
      expect(e).toMatchObject({
        applicationId,
        companyId,
        source: "social:official_publication",
        createdAt: at,
        causationId: t.action.id,
        content: {
          statusId: t.status.id,
          epistemicStatus: "source_claim",
          captureMethod: "mastodon_rest_api",
          untrusted: true,
        },
      });
      expect(e.contentSha256).toBe(canonicalSha256(e.content));
      expect(
        buildMastodonPublicationEvidence(
          t.action,
          publication,
          "2026-10-08T12:00:02.000Z",
        ).id,
      ).toBe(e.id);
      expect(
        buildMastodonPublicationEvidence(
          t.action,
          { ...publication, statusId: "different" },
          at,
        ).id,
      ).not.toBe(e.id);
    });
    it("timestamps proof before slow cleanup rather than freshening it afterward", async () => {
      const t = await fixture();
      vi.useFakeTimers();
      const at = Date.parse("2026-10-08T12:00:00.000Z");
      vi.setSystemTime(at);
      t.client.close.mockImplementation(async () => {
        vi.setSystemTime(at + 90_000);
      });
      try {
        await t.service.accept(applicationId, t.input, "operator");
        expect(t.store.materialize).toHaveBeenCalledWith(
          applicationId,
          t.input,
          "operator",
          expect.objectContaining({ verifiedAt: new Date(at).toISOString() }),
        );
      } finally {
        vi.useRealTimers();
      }
    });
    it("uses the production environment-backed client factory without leaking its credential", async () => {
      const t = await fixture(),
        oldToken = process.env.MASTODON_ACCESS_TOKEN;
      process.env.MASTODON_ACCESS_TOKEN = secretToken;
      const verify = vi
        .spyOn(MastodonClient.prototype, "verifyCredentials")
        .mockImplementation(t.client.verifyCredentials);
      const read = vi
        .spyOn(MastodonClient.prototype, "getStatus")
        .mockImplementation(t.client.getStatus);
      try {
        const logger = createLogger({
          service: "default-acceptance-test",
          level: "silent",
        });
        const service = new MastodonRecoveryAcceptanceService(
          t.store,
          t.connections,
          t.audit,
          logger,
        );
        expect(
          await service.accept(applicationId, t.input, "operator"),
        ).toEqual(t.receipt);
        expect(read).toHaveBeenCalledOnce();
        expect(JSON.stringify(t.audit.mock.calls)).not.toContain(secretToken);
      } finally {
        verify.mockRestore();
        read.mockRestore();
        if (oldToken === undefined) delete process.env.MASTODON_ACCESS_TOKEN;
        else process.env.MASTODON_ACCESS_TOKEN = oldToken;
      }
    });
    it("confirms committed receipt without reads even if current connection is unavailable, including audit failure repair", async () => {
      const t = await fixture();
      t.store.prepare.mockResolvedValue({
        kind: "receipt",
        receipt: t.receipt,
      });
      t.audit.mockRejectedValueOnce(new Error("audit unavailable"));
      await expect(
        t.service.accept(applicationId, t.input, "operator"),
      ).rejects.toThrow("audit unavailable");
      expect(
        await t.service.accept(applicationId, t.input, "operator"),
      ).toEqual(t.receipt);
      expect(t.factory).not.toHaveBeenCalled();
      expect(t.connections.get).not.toHaveBeenCalled();
      expect(t.store.materialize).not.toHaveBeenCalled();
    });
    it.each([
      "disabled",
      "scope",
      "company",
      "account",
      "scopes",
      "secret",
    ] as const)(
      "rejects unauthorized %s connection before constructing provider",
      async (kind) => {
        const t = await fixture();
        const changed = { ...connection };
        if (kind === "disabled") changed.enabled = false;
        if (kind === "scope") changed.scope = "portfolio";
        if (kind === "company") changed.companyId = randomUUID();
        if (kind === "account")
          changed.accountIdentity = "mastodon.social:foreign";
        if (kind === "scopes") changed.grantedScopes = [];
        if (kind === "secret") changed.secretRef = null;
        t.connections.get.mockResolvedValue(changed);
        await expect(
          t.service.accept(applicationId, t.input, "operator"),
        ).rejects.toThrow("unauthorized");
        expect(t.factory).not.toHaveBeenCalled();
        expect(t.store.materialize).not.toHaveBeenCalled();
      },
    );
    it.each(["account", "status", "network", "close"] as const)(
      "refuses %s provider failure, closes client and preserves safe logs",
      async (kind) => {
        const t = await fixture();
        if (kind === "account")
          t.client.verifyCredentials.mockResolvedValue({
            ...(await t.client.verifyCredentials()),
            id: "foreign",
          });
        if (kind === "status")
          t.client.getStatus.mockResolvedValue({ ...t.status, id: "foreign" });
        if (kind === "network")
          t.client.getStatus.mockRejectedValue(
            new MastodonError(`raw body ${secretToken}`, "network", true, null),
          );
        if (kind === "close")
          t.client.close.mockRejectedValue(
            new Error(`raw close ${secretToken}`),
          );
        await expect(
          t.service.accept(applicationId, t.input, "operator"),
        ).rejects.toThrow("unavailable or mismatched");
        expect(t.store.materialize).not.toHaveBeenCalled();
        expect(t.client.close).toHaveBeenCalledOnce();
        expect(t.warn).toHaveBeenCalled();
        expect(JSON.stringify(t.warn.mock.calls)).not.toContain(secretToken);
      },
    );
    it("refuses unacknowledged acceptance before storage or I/O", async () => {
      const t = await fixture();
      await expect(
        t.service.accept(
          applicationId,
          { ...t.input, publicationAcceptanceAcknowledged: false },
          "operator",
        ),
      ).rejects.toThrow();
      expect(t.store.prepare).not.toHaveBeenCalled();
    });
    it.each([
      "account",
      "text",
      "time",
      "url",
      "malformed_url",
      "id",
      "digest",
      "malformed",
    ] as const)("independently verifies candidate %s binding", async (kind) => {
      const t = await fixture();
      const status = { ...t.status, account: { ...t.status.account } };
      if (kind === "account") status.account.id = "foreign";
      if (kind === "text") status.content = "<p>unapproved</p>";
      if (kind === "time") status.created_at = "2026-10-01T12:00:00.000Z";
      if (kind === "url") status.url = "https://evil.example/status";
      if (kind === "malformed_url") status.url = "not a URL";
      if (kind === "id") status.id = "foreign";
      if (kind === "malformed") status.content = "&#999999999;";
      const observation = {
        ...t.observation,
        observedStatusSha256:
          kind === "digest" ? "f".repeat(64) : canonicalSha256(status),
      };
      expect(() =>
        verifyMastodonRecoveryCandidate(
          t.request,
          observation,
          normalizeMastodonRecoveryCandidate(status),
        ),
      ).toThrow("Recovery candidate verification mismatch");
    });
  });
  describe("durable read-only reconciliation", () => {
    function fixture() {
      const action = harness().action;
      const executionClaim = { leaseId: randomUUID(), attempt: 1 };
      const context = {
        action,
        executionClaim,
        idempotencyKey: action.idempotencyKey,
        signal: new AbortController().signal,
      };
      const started = MastodonDispatchStartedSchema.parse({
        applicationId,
        companyId,
        actionId: action.id,
        ...executionClaim,
        dispatchSequence: 1,
        requestSha256: action.requestSha256,
        id: randomUUID(),
        admissionId: randomUUID(),
        phase: "dispatch_started",
        recordedAt: "2026-09-09T12:05:00.000Z",
      });
      const result = MastodonDispatchResultSchema.parse({
        ...started,
        id: randomUUID(),
        phase: "provider_result",
        startedId: started.id,
        outcome: "uncertain",
        failureKind: "network",
        statusCode: null,
        responseSha256: null,
      });
      const store = {
        getUncertainDispatch: vi.fn(async () => ({ started, result })),
        getGapDispatch:
          vi.fn<PostgresMastodonDispatchStore["getGapDispatch"]>(),
        recordReconciliation: vi.fn<
          PostgresMastodonDispatchStore["recordReconciliation"]
        >(async (input) =>
          MastodonReconciliationRecordSchema.parse({
            ...started,
            ...input,
            phase: "reconciliation_observed",
            version:
              input.dispatchGapId === null
                ? "mastodon_reconciliation_observation_v1"
                : "mastodon_reconciliation_observation_v2",
            recordedAt: "2026-09-09T12:05:02.000Z",
            sourceClaim: true,
            dispatchPermissionGranted: false,
            replayPermissionGranted: false,
          }),
        ),
      };
      const logger = createLogger({
        service: "recovery-test",
        level: "silent",
      });
      const warn = vi.spyOn(logger, "warn");
      const error = vi.spyOn(logger, "error");
      const candidate = {
        id: "recovered",
        uri: "https://mastodon.social/@spore/recovered",
        content: "<p>Spore makes the first grow calm.</p>",
        created_at: "2026-09-09T12:05:01.000Z",
        account: {
          id: "42",
          username: "spore",
          acct: "spore",
          url: "https://mastodon.social/@spore",
        },
      };
      const reconcile = createMastodonReconciler(
        store,
        logger,
        () => new Date("2026-09-09T12:05:02.000Z"),
      );
      const invoke = (read: MastodonClientLike["recentStatuses"]) =>
        reconcile(
          context,
          1,
          { accountId: "42", statusText: revision.copy },
          (signal) => read("42", { limit: 20 }, signal),
        );
      return {
        context,
        started,
        result,
        store,
        candidate,
        invoke,
        warn,
        error,
      };
    }
    it("accepts a unique account-bound source claim only after immutable persistence, using the dispatch clock", async () => {
      const t = fixture();
      t.context.signal = AbortSignal.abort();
      const read = vi.fn<MastodonClientLike["recentStatuses"]>(
        async (_account, _options, signal) => {
          expect(signal!.aborted).toBe(false);
          expect(t.store.getUncertainDispatch).toHaveBeenCalledOnce();
          expect(t.store.recordReconciliation).not.toHaveBeenCalled();
          return [t.candidate];
        },
      );
      const recovered = await t.invoke(read);
      expect(recovered).toEqual(t.candidate);
      expect(t.store.recordReconciliation).toHaveBeenCalledOnce();
      expect(t.store.recordReconciliation.mock.calls[0]![0]).toMatchObject({
        dispatchStartedId: t.started.id,
        providerResultId: t.result.id,
        outcome: "unique_candidate",
        candidateCount: 1,
        matchingCandidateCount: 1,
        observedStatusId: "recovered",
        windowStartedAt: "2026-09-09T12:04:30.000Z",
        windowEndedAt: "2026-09-09T12:05:32.000Z",
      });
      expect(
        await t.store.recordReconciliation.mock.results[0]!.value,
      ).toMatchObject({
        sourceClaim: true,
        dispatchPermissionGranted: false,
        replayPermissionGranted: false,
      });
      expect(t.result.outcome).toBe("uncertain");
    });
    function workerFixture() {
      const t = fixture();
      let saved: Awaited<
        ReturnType<PostgresMastodonDispatchStore["recordReconciliation"]>
      > | null = null;
      const original = t.store.recordReconciliation.getMockImplementation()!;
      t.store.recordReconciliation.mockImplementation(async (input) => {
        saved = await original(input);
        return saved;
      });
      const dispatches = {
        ...t.store,
        recoveryTarget: vi.fn<PostgresMastodonDispatchStore["recoveryTarget"]>(
          async () => ({
            started: t.started,
            result: t.result,
          }),
        ),
        getReconciliation: vi.fn(async () => saved),
      };
      const action = { ...t.context.action, status: "reconciling" as const };
      const actions = { get: vi.fn(async () => action) };
      const connections = { get: vi.fn(async () => connection) };
      const client = {
        verifyCredentials: vi.fn(async () => t.candidate.account),
        recentStatuses: vi.fn(async () => [t.candidate]),
        close: vi.fn(async () => {}),
      };
      const clientFor = vi.fn(() => client);
      const run: Run = {
        ...action,
        id: randomUUID(),
        type: "run",
        role: "mastodon-recovery-reader",
        capability: mastodonRecoveryReadCapability,
        createdBy: { kind: "human", id: "operator" },
        status: "queued",
        input: {
          requestId: randomUUID(),
          actionId: action.id,
          dispatchStartedId: t.started.id,
          reason: "Inspect interrupted publication",
        },
        output: null,
        error: null,
        parentRunId: null,
        roleRevision: null,
        startedAt: null,
        completedAt: null,
      };
      const context = {
        run,
        progress: vi.fn(async () => {}),
        isCancellationRequested: vi.fn(async () => false),
      };
      const workerLogger = createLogger({
        service: "recovery-worker-test",
        level: "silent",
      });
      const workerInfo = vi.spyOn(workerLogger, "info");
      const workerError = vi.spyOn(workerLogger, "error");
      const handler = createMastodonRecoveryReadHandler({
        dispatches,
        actions,
        connections,
        clientFor,
        logger: workerLogger,
      });
      return {
        ...t,
        action,
        actions,
        dispatches,
        connections,
        client,
        clientFor,
        run,
        context,
        handler,
        workerInfo,
        workerError,
      };
    }
    it.each(["valid", "foreign", "changed", "missing-port", "provider-result"])(
      "binds read-only gap provenance: %s",
      async (mode) => {
        const t = workerFixture();
        const base = dispatchGapFixture();
        const gap = MastodonDispatchGapReceiptSchema.parse({
          ...base,
          applicationId: t.started.applicationId,
          companyId: t.started.companyId,
          evidenceId: randomUUID(),
          started: t.started,
          input: {
            ...base.input,
            actionId: t.action.id,
            dispatchStartedId: t.started.id,
            expectedStartedSha256: canonicalSha256(t.started),
          },
        });
        t.run.input = {
          ...(t.run.input as Record<string, JsonValue>),
          dispatchGapId: gap.evidenceId,
        };
        t.dispatches.recoveryTarget.mockResolvedValue({
          started: t.started,
          result: null,
          gap,
        });
        t.dispatches.getGapDispatch.mockResolvedValue({
          started: t.started,
          result: null,
          gap:
            mode === "foreign"
              ? { ...gap, applicationId: randomUUID() }
              : mode === "changed"
                ? { ...gap, evidenceId: randomUUID() }
                : gap,
        });
        if (mode === "missing-port")
          Object.defineProperty(t.dispatches, "getGapDispatch", {
            value: undefined,
          });
        if (mode === "provider-result")
          Object.defineProperty(t.dispatches, "getGapDispatch", {
            value: async () => ({ started: t.started, result: t.result, gap }),
          });
        if (mode !== "valid") {
          await expect(t.handler(t.context)).rejects.toThrow();
          expect(t.client.recentStatuses).not.toHaveBeenCalled();
          expect(t.store.recordReconciliation).not.toHaveBeenCalled();
          if (mode === "missing-port" || mode === "provider-result")
            expect(t.workerError).toHaveBeenCalledWith(
              expect.objectContaining({
                err: expect.objectContaining({
                  message:
                    mode === "missing-port"
                      ? "Gap recovery store capability unavailable"
                      : "Gap recovery must not carry a provider result",
                }),
              }),
              expect.any(String),
            );
          return;
        }
        const observed = await t.handler(t.context);
        expect(observed).toMatchObject({
          dispatchGapId: gap.evidenceId,
          providerResultId: null,
          version: "mastodon_reconciliation_observation_v2",
          dispatchPermissionGranted: false,
          replayPermissionGranted: false,
        });
        expect(t.dispatches.getUncertainDispatch).not.toHaveBeenCalled();
        expect(t.client.recentStatuses).toHaveBeenCalledOnce();
        expect(t.action.status).toBe("reconciling");
        expect(await t.handler(t.context)).toEqual(observed);
        expect(t.client.recentStatuses).toHaveBeenCalledOnce();
        t.run.input = {
          ...(t.run.input as Record<string, JsonValue>),
          dispatchGapId: randomUUID(),
        };
        await expect(t.handler(t.context)).rejects.toThrow(/identity mismatch/);
        expect(t.client.recentStatuses).toHaveBeenCalledOnce();
      },
    );
    it("runs an operator-requested observation job without changing the action and never repeats a persisted read", async () => {
      const t = workerFixture();
      const observed = await t.handler(t.context);
      expect(observed).toMatchObject({
        id: t.run.id,
        actionId: t.action.id,
        dispatchStartedId: t.started.id,
        sourceClaim: true,
        replayPermissionGranted: false,
      });
      expect(t.action.status).toBe("reconciling");
      expect(t.client.recentStatuses).toHaveBeenCalledOnce();
      expect(t.client.close).toHaveBeenCalledOnce();
      expect(await t.handler(t.context)).toEqual(observed);
      expect(t.client.recentStatuses).toHaveBeenCalledOnce();
      expect(t.actions.get).toHaveBeenCalledOnce();
    });
    it("queues only a validated scoped target with stable request identity and attributed audit", async () => {
      const t = workerFixture();
      const create = vi.fn(async () => t.run);
      const audit = vi.fn(async () => {});
      const service = new MastodonRecoveryReadService(
        t.dispatches,
        { create, get: async () => null, cancel: async () => t.run },
        audit,
      );
      await service.queue(applicationId, t.run.input, "operator");
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          companyId,
          applicationId,
          capability: mastodonRecoveryReadCapability,
          requestedBy: { kind: "human", id: "operator" },
          idempotencyKey: `mastodon-recovery:${(t.run.input as { requestId: string }).requestId}`,
        }),
      );
      expect(audit).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: "social_publication.recovery_read.queued",
          runId: t.run.id,
          actor: { kind: "human", id: "operator" },
        }),
      );
      t.dispatches.recoveryTarget.mockRejectedValue(
        new Error("Target unavailable"),
      );
      await expect(
        service.queue(applicationId, t.run.input, "operator"),
      ).rejects.toThrow("unavailable");
      expect(create).toHaveBeenCalledOnce();
    });
    it.each([
      "foreign_company",
      "disabled_connection",
      "missing_scope",
      "account_drift",
      "non_operator",
      "malformed_input",
      "stale_target",
    ])("refuses worker recovery %s before the status query", async (kind) => {
      const t = workerFixture();
      if (kind === "foreign_company")
        t.context.run = { ...t.run, companyId: randomUUID() };
      if (kind === "disabled_connection")
        t.connections.get.mockResolvedValue({ ...connection, enabled: false });
      if (kind === "missing_scope")
        t.connections.get.mockResolvedValue({
          ...connection,
          grantedScopes: [],
        });
      if (kind === "account_drift")
        t.client.verifyCredentials.mockResolvedValue({
          ...t.candidate.account,
          id: "other",
        });
      if (kind === "non_operator")
        t.context.run = {
          ...t.run,
          createdBy: { kind: "agent", id: "untrusted" },
        };
      if (kind === "malformed_input") t.context.run = { ...t.run, input: {} };
      if (kind === "stale_target")
        t.dispatches.recoveryTarget.mockRejectedValue(
          new Error("Target no longer current"),
        );
      await expect(t.handler(t.context)).rejects.toMatchObject({
        retryable: false,
      });
      expect(t.client.recentStatuses).not.toHaveBeenCalled();
      expect(t.store.recordReconciliation).not.toHaveBeenCalled();
      expect(t.action.status).toBe("reconciling");
    });
    it("records provider-read failures as observations and closes the reader", async () => {
      const t = workerFixture();
      t.client.recentStatuses.mockRejectedValue(
        new MastodonError("secret raw provider body", "rate_limit", true, 429),
      );
      expect(await t.handler(t.context)).toMatchObject({
        id: t.run.id,
        outcome: "read_failed",
        failureKind: "rate_limit",
        candidateCount: null,
      });
      expect(t.client.close).toHaveBeenCalledOnce();
      expect(t.action.status).toBe("reconciling");
    });
    it.each(["before_verify", "after_verify"])(
      "returns a non-failure cancellation result %s without reading statuses",
      async (stage) => {
        const t = workerFixture();
        if (stage === "before_verify")
          t.context.isCancellationRequested.mockResolvedValue(true);
        else
          t.context.isCancellationRequested
            .mockResolvedValueOnce(false)
            .mockResolvedValueOnce(true);
        expect(await t.handler(t.context)).toMatchObject({
          disposition: "cancelled",
          observationId: null,
          dispatchPermissionGranted: false,
          replayPermissionGranted: false,
        });
        expect(t.client.recentStatuses).not.toHaveBeenCalled();
        expect(t.store.recordReconciliation).not.toHaveBeenCalled();
        expect(t.client.close).toHaveBeenCalledTimes(
          stage === "after_verify" ? 1 : 0,
        );
      },
    );
    it("cancels malformed requests with uniform null target identity and no provider I/O", async () => {
      const t = workerFixture();
      t.context.run = { ...t.run, input: {} };
      t.context.isCancellationRequested.mockResolvedValue(true);
      const output = await t.handler(t.context);
      expect(output).toEqual({
        disposition: "cancelled",
        applicationId,
        runId: t.run.id,
        actionId: null,
        dispatchStartedId: null,
        observationId: null,
        failureObservedAfterCancellation: false,
        dispatchPermissionGranted: false,
        replayPermissionGranted: false,
      });
      expect(t.clientFor).not.toHaveBeenCalled();
      expect(t.dispatches.recoveryTarget).not.toHaveBeenCalled();
      expect(t.dispatches.recordReconciliation).not.toHaveBeenCalled();
      expect(t.workerInfo).toHaveBeenCalledWith(
        expect.objectContaining({
          eventType: "social_publication.recovery_read.cancelled",
          applicationId,
          runId: t.run.id,
          actionId: null,
        }),
        expect.any(String),
      );
    });
    it("rejects fabricated permission flags and full-page positive claims at the shared contract boundary", async () => {
      const t = fixture();
      await t.invoke(async () => [t.candidate]);
      const record = await t.store.recordReconciliation.mock.results[0]!.value;
      for (const field of [
        "sourceClaim",
        "dispatchPermissionGranted",
        "replayPermissionGranted",
      ] as const) {
        expect(
          MastodonReconciliationRecordSchema.safeParse({
            ...record,
            [field]: !record[field],
          }).success,
        ).toBe(false);
      }
      expect(
        MastodonReconciliationRecordSchema.safeParse({
          ...record,
          candidateCount: 20,
        }).success,
      ).toBe(false);
      expect(
        MastodonReconciliationRecordSchema.safeParse({
          ...record,
          readCompletedAt: "2026-09-09T12:04:00.000Z",
        }).success,
      ).toBe(false);
    });
    it.each([
      ["duplicate", "multiple_matches", 2],
      ["full_page", "incomplete_response", 1],
      ["wrong_account", "no_match", 0],
      ["before_window", "no_match", 0],
      ["after_window", "no_match", 0],
      ["invalid_date", "invalid_response", 0],
      // Unrecognized numeric entities remain literal text, never a matching
      // publication or proof that a publication is absent.
      ["invalid_entity", "no_match", 0],
      ["empty", "no_match", 0],
    ])(
      "refuses %s without claiming absence",
      async (kind, outcome, matches) => {
        const t = fixture();
        const candidates =
          kind === "duplicate"
            ? [t.candidate, { ...t.candidate, id: "second" }]
            : kind === "full_page"
              ? [
                  t.candidate,
                  ...Array.from({ length: 19 }, (_, i) => ({
                    ...t.candidate,
                    id: `unrelated-${String(i)}`,
                    content: "<p>Different</p>",
                  })),
                ]
              : kind === "wrong_account"
                ? [
                    {
                      ...t.candidate,
                      account: { ...t.candidate.account, id: "other" },
                    },
                  ]
                : kind === "before_window"
                  ? [{ ...t.candidate, created_at: "2026-09-09T12:04:29.000Z" }]
                  : kind === "after_window"
                    ? [
                        {
                          ...t.candidate,
                          created_at: "2026-09-09T12:05:33.000Z",
                        },
                      ]
                    : kind === "invalid_date"
                      ? [{ ...t.candidate, created_at: "not-a-date" }]
                      : kind === "invalid_entity"
                        ? [{ ...t.candidate, content: "<p>&#999999999;</p>" }]
                        : [];
        expect(await t.invoke(async () => candidates)).toBeNull();
        expect(t.store.recordReconciliation.mock.calls[0]![0]).toMatchObject({
          outcome,
          matchingCandidateCount: matches,
          observedStatusId: null,
          observedStatusSha256: null,
        });
        expect(t.warn).toHaveBeenCalled();
      },
    );
    it("records a failed provider read without leaking its body or inventing zero candidates", async () => {
      const t = fixture();
      expect(
        await t.invoke(async () => {
          throw new MastodonError(
            "secret-body-do-not-log",
            "rate_limit",
            true,
            429,
          );
        }),
      ).toBeNull();
      expect(t.store.recordReconciliation.mock.calls[0]![0]).toMatchObject({
        outcome: "read_failed",
        failureKind: "rate_limit",
        candidateCount: null,
        matchingCandidateCount: null,
        responseSha256: null,
      });
      expect(JSON.stringify(t.warn.mock.calls)).not.toContain(
        "secret-body-do-not-log",
      );
    });
    it("refuses a mismatched dispatch root before any recovery GET", async () => {
      const t = fixture();
      t.store.getUncertainDispatch.mockResolvedValue({
        started: { ...t.started, leaseId: randomUUID() },
        result: t.result,
      });
      const read = vi.fn(async () => [t.candidate]);
      await expect(t.invoke(read)).rejects.toMatchObject({
        code: "social_publication_reconciliation_unrecorded",
        outcomeUnknown: true,
        retryable: false,
      });
      expect(read).not.toHaveBeenCalled();
      expect(t.store.recordReconciliation).not.toHaveBeenCalled();
      expect(t.error).toHaveBeenCalled();
    });
    it.each(["unavailable", "identity_drift"])(
      "never accepts a positive candidate when storage is %s",
      async (kind) => {
        const t = fixture();
        if (kind === "unavailable")
          t.store.recordReconciliation.mockRejectedValue(
            new Error("fixture storage failed"),
          );
        else {
          const original =
            t.store.recordReconciliation.getMockImplementation()!;
          t.store.recordReconciliation.mockImplementation(async (input) => ({
            ...(await original(input)),
            providerResultId: randomUUID(),
          }));
        }
        await expect(t.invoke(async () => [t.candidate])).rejects.toMatchObject(
          {
            code: "social_publication_reconciliation_unrecorded",
            outcomeUnknown: true,
            retryable: false,
          },
        );
        expect(t.store.recordReconciliation).toHaveBeenCalledOnce();
        expect(t.error).toHaveBeenCalled();
      },
    );
    it("does not materialize publication evidence or issue a second POST after observation storage fails", async () => {
      const t = harness({
        postStatus: vi.fn(async () => {
          throw new MastodonError("ambiguous write", "network", true, null);
        }),
        reconcilePublication: async () => {
          throw new ExternalActionExecutionError(
            "Storage failed",
            "social_publication_reconciliation_unrecorded",
            false,
            true,
          );
        },
      });
      await expect(run(t)).rejects.toMatchObject({
        code: "social_publication_reconciliation_unrecorded",
        outcomeUnknown: true,
      });
      expect(t.postStatus).toHaveBeenCalledOnce();
      expect(t.dependencies.evidence.record).not.toHaveBeenCalled();
    });
  });
  it("refuses admission before a provider write and rechecks it after a definite 429", async () => {
    const refused = harness({
      admitPublication: async () => {
        throw new ExternalActionExecutionError(
          "Refused",
          "admission_refused",
          false,
        );
      },
    });
    await expect(run(refused)).rejects.toMatchObject({
      code: "admission_refused",
      outcomeUnknown: false,
    });
    expect(refused.postStatus).not.toHaveBeenCalled();
    expect(refused.recorded).toHaveLength(0);
    const retried = harness({
      postStatus: vi
        .fn()
        .mockRejectedValueOnce(
          new MastodonError(
            "definite 429",
            "rate_limit",
            true,
            429,
            undefined,
            1,
          ),
        )
        .mockResolvedValueOnce({}),
    });
    retried.dependencies.admitPublication
      .mockImplementationOnce(async () => {})
      .mockImplementationOnce(async () => {
        throw new ExternalActionExecutionError(
          "Paused",
          "admission_refused",
          false,
        );
      });
    await expect(run(retried)).rejects.toMatchObject({
      code: "admission_refused",
    });
    expect(retried.postStatus).toHaveBeenCalledOnce();
    expect(
      retried.dependencies.admitPublication.mock.calls.map((call) => call[1]),
    ).toEqual([1, 2]);
    expect(retried.recorded).toHaveLength(0);
  });
  it("publishes the pinned copy, records evidence, and passes the idempotency key through", async () => {
    const test = harness();
    await expect(run(test)).resolves.toMatchObject({
      providerReference: "mastodon.social:status-1",
      response: {
        publication: {
          kind: "status_publication",
          statusId: "status-1",
          recoveredViaReconciliation: false,
        },
        evidenceId: expect.any(String),
      },
    });
    expect(test.postStatus).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        status: "Spore makes the first grow calm.",
        idempotencyKey: test.action.idempotencyKey,
      }),
      expect.anything(),
    );
    expect(test.recorded).toHaveLength(1);
    expect(test.recorded[0]).toMatchObject({
      applicationId,
      source: "social:official_publication",
      sensitivity: "internal",
      content: expect.objectContaining({ statusId: "status-1" }),
    });
  });

  it("uses Mastodon's own created_at as observedAt instead of the local pre-publish clock", async () => {
    // The harness's postStatus response carries created_at one second before
    // the injected now() (publishAt) fixture — standing in for the drift
    // caused by credential-verification retries or a bounded rate-limit wait.
    // observedAt must reflect the provider's timestamp, since it feeds the
    // next proposal's frequency-policy check.
    const test = harness();
    const result = await run(test);
    expect(result.response).toHaveProperty(
      "publication.observedAt",
      "2026-09-09T12:05:00.000Z",
    );
    expect(test.recorded[0]).toMatchObject({
      observedAt: "2026-09-09T12:05:00.000Z",
      provenance: [
        expect.objectContaining({ observedAt: "2026-09-09T12:05:00.000Z" }),
      ],
    });
  });

  it("records createdAt from the local clock read after the provider call resolves, not the pre-publish clock", async () => {
    // now() is called many times before publishing (fail-fast binding load,
    // the frequency pre-check, and the authority-stabilization loop) and
    // once more right after the provider call resolves. Flip the mock's
    // return value the moment postStatus resolves, standing in for
    // credential-retry/rate-limit delay between those two reads, so any
    // regression back to the pre-publish clock is caught.
    const prePublish = new Date("2026-09-09T12:00:00.000Z");
    const postPublish = new Date("2026-09-09T12:10:00.000Z");
    let published = false;
    const test = harness({
      now: () => (published ? postPublish : prePublish),
      postStatus: vi.fn(async () => {
        published = true;
        return {
          id: "status-1",
          url: "https://mastodon.social/@spore/status-1",
          uri: "https://mastodon.social/@spore/status-1",
          content: "<p>Spore makes the first grow calm.</p>",
          created_at: "2026-09-09T12:05:00.000Z",
          account: {
            id: "42",
            username: "spore",
            acct: "spore",
            url: "https://mastodon.social/@spore",
          },
        };
      }),
    });
    await run(test);
    expect(test.recorded[0]).toMatchObject({
      createdAt: postPublish.toISOString(),
    });
  });

  it("refuses a connection bound to a different Mastodon account", async () => {
    const test = harness({
      connection: {
        ...connection,
        accountIdentity: mastodonAccountIdentity("mastodon.social", "999"),
      },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "publication_connection_unauthorized",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses a connection scoped to a different application", async () => {
    const test = harness({
      connection: {
        ...connection,
        applicationId: ApplicationIdSchema.parse(
          "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        ),
      },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "publication_connection_unauthorized",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses when the pinned revision digest no longer matches the store", async () => {
    const test = harness({
      currentRevision: { ...revision, sha256: "f".repeat(64) },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_digest_mismatch",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses a stale package whose head revision has since advanced", async () => {
    const test = harness({
      campaignPackages: [{ ...headPackage, revision: 2 }],
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_stale_revision",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses a stale campaign whose version has since advanced", async () => {
    const test = harness({
      campaignSnapshot: {
        campaigns: [buildCampaign({ version: 2 })],
      },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_stale_campaign",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it.each(["cancelled", "paused", "completed"] as const)(
    "refuses to publish when the campaign is %s",
    async (status) => {
      const test = harness({
        campaignSnapshot: {
          campaigns: [buildCampaign({ status })],
        },
      });
      await expect(run(test)).rejects.toMatchObject({
        code: "social_publication_campaign_unavailable",
      });
      expect(test.postStatus).not.toHaveBeenCalled();
    },
  );

  it("refuses to publish when the campaign is no longer present", async () => {
    const test = harness({ campaignSnapshot: { campaigns: [] } });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_campaign_unavailable",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses to publish when the deliverable has been revised since the package was built", async () => {
    const test = harness({
      campaignSnapshot: {
        campaigns: [
          buildCampaign({
            deliverables: [{ ...campaign.deliverables[0]!, version: 2 }],
          }),
        ],
      },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_stale_deliverable",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses when the package is no longer available", async () => {
    const test = harness();
    test.dependencies.packages.getRevision.mockRejectedValueOnce(
      new SocialExportNotFoundError("gone"),
    );
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_package_unavailable",
    });
  });

  it("refuses a schedule that has drifted beyond tolerance", async () => {
    const request = SocialPublicationActionRequestSchema.parse({
      connectionId,
      accountIdentity,
      packageId,
      revision,
      revisionSha256: revision.sha256,
      scheduledAt: "2026-09-09T09:00:00.000Z",
    });
    const action = buildAction({
      request: request as JsonValue,
      requestSha256: canonicalSha256(request),
    });
    const test = harness({ action });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_schedule_drift",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses a publish-now action executing after the campaign window has closed", async () => {
    const test = harness({
      campaignSnapshot: {
        campaigns: [buildCampaign({ endsAt: "2026-09-09T10:00:00.000Z" })],
      },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_outside_campaign_schedule",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses a publish-now action executing before the deliverable is due", async () => {
    const test = harness({
      campaignSnapshot: {
        campaigns: [
          buildCampaign({
            deliverables: [
              {
                ...campaign.deliverables[0]!,
                dueAt: "2026-09-10T00:00:00.000Z",
              },
            ],
          }),
        ],
      },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_outside_campaign_schedule",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses a scheduled action executing outside the campaign window, even within its own schedule drift tolerance", async () => {
    const request = SocialPublicationActionRequestSchema.parse({
      connectionId,
      accountIdentity,
      packageId,
      revision,
      revisionSha256: revision.sha256,
      scheduledAt: "2026-09-09T11:00:00.000Z",
    });
    const action = buildAction({
      request: request as JsonValue,
      requestSha256: canonicalSha256(request),
    });
    const test = harness({
      action,
      campaignSnapshot: {
        campaigns: [buildCampaign({ endsAt: "2026-09-09T10:00:00.000Z" })],
      },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_outside_campaign_schedule",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses a request whose digest was tampered with", async () => {
    const test = harness({
      action: buildAction({ requestSha256: "0".repeat(64) }),
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "invalid_publication_request",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses a request whose pinned revision carries media", async () => {
    const rawRequest = {
      connectionId,
      accountIdentity,
      packageId,
      revision: { ...revision, media: [{ key: "cover" }] },
      revisionSha256: revision.sha256,
      scheduledAt: null,
    };
    const action = buildAction({
      request: rawRequest as unknown as JsonValue,
      requestSha256: canonicalSha256(rawRequest),
    });
    const test = harness({ action });
    await expect(run(test)).rejects.toMatchObject({
      code: "invalid_publication_request",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses when the application external-actions kill switch is off", async () => {
    const test = harness({
      application: {
        companyId,
        status: "active",
        controls: { externalActionsEnabled: false, publishingEnabled: true },
      },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "publication_disabled",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses when publishing is disabled for the application", async () => {
    const test = harness({
      application: {
        companyId,
        status: "active",
        controls: { externalActionsEnabled: true, publishingEnabled: false },
      },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "publication_disabled",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses when the credential secret cannot be resolved", async () => {
    const test = harness({
      loadSecret: () => {
        throw new SecretResolutionError("fixture", "missing", "missing secret");
      },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "credential_unavailable",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("denies at execute-time when the frequency policy window is exceeded", async () => {
    const test = harness({
      loadRecentPublishTimestamps: async () => [
        "2026-09-09T01:00:00.000Z",
        "2026-09-09T03:00:00.000Z",
        "2026-09-09T05:00:00.000Z",
        "2026-09-09T07:00:00.000Z",
        "2026-09-09T09:00:00.000Z",
      ],
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_rate_limited_window_limit",
      retryable: true,
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("honors the frequency policy's own minimum-gap wait and publishes once it clears", async () => {
    const test = harness({
      policy: {
        maxPostsPerWindow: 5,
        windowMs: 24 * 60 * 60 * 1_000,
        minGapMs: 50,
      },
    });
    test.dependencies.loadRecentPublishTimestamps
      .mockResolvedValueOnce(["2026-09-09T12:05:00.970Z"])
      .mockResolvedValueOnce([]);
    await expect(run(test)).resolves.toMatchObject({
      response: { publication: { statusId: "status-1" } },
    });
    expect(test.postStatus).toHaveBeenCalledOnce();
    expect(test.dependencies.loadRecentPublishTimestamps).toHaveBeenCalledTimes(
      2,
    );
  });

  it("still denies once the minimum-gap wait elapses if the account is still not clear", async () => {
    const test = harness({
      policy: {
        maxPostsPerWindow: 5,
        windowMs: 24 * 60 * 60 * 1_000,
        minGapMs: 50,
      },
    });
    test.dependencies.loadRecentPublishTimestamps
      .mockResolvedValueOnce(["2026-09-09T12:05:00.970Z"])
      .mockResolvedValueOnce(["2026-09-09T12:05:00.990Z"]);
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_rate_limited_min_gap",
      retryable: true,
    });
    expect(test.postStatus).not.toHaveBeenCalled();
    expect(test.dependencies.loadRecentPublishTimestamps).toHaveBeenCalledTimes(
      2,
    );
  });

  it("honors a bounded Retry-After window and retries the same publish once", async () => {
    const postStatus = vi
      .fn()
      .mockRejectedValueOnce(
        new MastodonError(
          "rate limited",
          "rate_limit",
          true,
          429,
          undefined,
          10,
        ),
      )
      .mockResolvedValueOnce({
        id: "status-1",
        url: "https://mastodon.social/@spore/status-1",
        uri: "https://mastodon.social/@spore/status-1",
        content: "<p>Spore makes the first grow calm.</p>",
        created_at: "2026-09-09T12:05:00.000Z",
        account: {
          id: "42",
          username: "spore",
          acct: "spore",
          url: "https://mastodon.social/@spore",
        },
      });
    const test = harness({ postStatus });
    await expect(run(test)).resolves.toMatchObject({
      response: { publication: { statusId: "status-1" } },
    });
    expect(postStatus).toHaveBeenCalledTimes(2);
    const [firstCall, secondCall] = postStatus.mock.calls as [
      [{ idempotencyKey: string }],
      [{ idempotencyKey: string }],
    ];
    expect(secondCall[0].idempotencyKey).toBe(firstCall[0].idempotencyKey);
  });

  it("re-checks authority before retrying the honored Retry-After write and refuses if disabled during the wait", async () => {
    const postStatus = vi.fn(async () => {
      throw new MastodonError(
        "rate limited",
        "rate_limit",
        true,
        429,
        undefined,
        10,
      );
    });
    const test = harness({ postStatus });
    // Three stable reads get the pre-lock check, the post-lock check, and
    // the authority-stabilization loop's single reload through cleanly; the
    // fourth is the revalidation the retry itself must perform.
    test.dependencies.connections.get
      .mockResolvedValueOnce(connection)
      .mockResolvedValueOnce(connection)
      .mockResolvedValueOnce(connection)
      .mockResolvedValueOnce({ ...connection, enabled: false });
    await expect(run(test)).rejects.toMatchObject({
      code: "publication_connection_unauthorized",
    });
    expect(postStatus).toHaveBeenCalledOnce();
  });

  it("does not honor a Retry-After window beyond the bounded ceiling", async () => {
    const postStatus = vi.fn(async () => {
      throw new MastodonError(
        "rate limited",
        "rate_limit",
        true,
        429,
        undefined,
        60_000,
      );
    });
    const test = harness({ postStatus });
    await expect(run(test)).rejects.toMatchObject({
      code: "mastodon_rate_limit",
    });
    expect(postStatus).toHaveBeenCalledOnce();
  });

  it("treats an abort during the honored Retry-After wait as the original rate-limit rejection, not an ambiguous outcome", async () => {
    const controller = new AbortController();
    const postStatus = vi.fn(async () => {
      // Simulates the execution lease's own timeout firing at the same
      // moment as the 429: the wait is aborted before it can even start, so
      // no second request was ever sent.
      controller.abort();
      throw new MastodonError(
        "rate limited",
        "rate_limit",
        true,
        429,
        undefined,
        5_000,
      );
    });
    const test = harness({ postStatus });
    await expect(
      test.adapter.execute({
        action: test.action,
        idempotencyKey: test.action.idempotencyKey,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({
      code: "mastodon_rate_limit",
      outcomeUnknown: false,
    });
    expect(postStatus).toHaveBeenCalledOnce();
  });

  it("forces reconciliation instead of a plain failure when the publication evidence envelope fails to build after a successful post", async () => {
    const postStatus = vi.fn(async () => ({
      id: "status-1",
      // Empty strings are neither url nor uri, so statusUrl resolves to "",
      // which fails MastodonPublicationResultSchema's min(1) after the post
      // already succeeded.
      url: "",
      uri: "",
      content: "<p>Spore makes the first grow calm.</p>",
      created_at: "2026-09-09T12:05:00.000Z",
      account: {
        id: "42",
        username: "spore",
        acct: "spore",
        url: "https://mastodon.social/@spore",
      },
    }));
    const test = harness({ postStatus });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_evidence_unrecorded",
      retryable: false,
      outcomeUnknown: true,
    });
  });

  it("forces reconciliation when the publication lock's transaction fails to commit after a successful publish", async () => {
    const test = harness({
      withPublicationLock: async (_companyId, _accountIdentity, fn) => {
        await fn();
        throw new Error("connection terminated unexpectedly");
      },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_commit_unresolved",
      retryable: false,
      outcomeUnknown: true,
    });
    expect(test.postStatus).toHaveBeenCalledOnce();
    expect(test.recorded).toHaveLength(1);
  });

  it("recovers via reconciliation when the publish call times out but actually landed", async () => {
    const postStatus = vi.fn(async () => {
      throw new DOMException("The operation timed out", "TimeoutError");
    });
    // Recovery uses the persisted dispatch clock (the injected unit port's
    // fixture time), with the bounded clock-skew allowance, not an unrelated
    // lookback window. This candidate belongs inside that dispatch window.
    const recentStatuses = vi.fn(async () => [
      {
        id: "status-recovered",
        url: "https://mastodon.social/@spore/status-recovered",
        uri: "https://mastodon.social/@spore/status-recovered",
        content: "<p>Spore makes the first grow calm.</p>",
        created_at: "2026-09-09T12:05:01.000Z",
        account: {
          id: "42",
          username: "spore",
          acct: "spore",
          url: "https://mastodon.social/@spore",
        },
      },
    ]);
    const test = harness({ postStatus, recentStatuses });
    await expect(run(test)).resolves.toMatchObject({
      response: {
        publication: {
          statusId: "status-recovered",
          recoveredViaReconciliation: true,
        },
      },
    });
  });

  it("uses the recovered status's created_at as observedAt, not the local pre-publish clock, when reconciling", async () => {
    const postStatus = vi.fn(async () => {
      throw new DOMException("The operation timed out", "TimeoutError");
    });
    // Landed a few seconds after the harness's fixed now() (publishAt) —
    // standing in for the provider-side delay a reconciled publish can have.
    const recentStatuses = vi.fn(async () => [
      {
        id: "status-recovered",
        url: "https://mastodon.social/@spore/status-recovered",
        uri: "https://mastodon.social/@spore/status-recovered",
        content: "<p>Spore makes the first grow calm.</p>",
        created_at: "2026-09-09T12:05:06.000Z",
        account: {
          id: "42",
          username: "spore",
          acct: "spore",
          url: "https://mastodon.social/@spore",
        },
      },
    ]);
    const test = harness({ postStatus, recentStatuses });
    const result = await run(test);
    expect(result.response).toHaveProperty(
      "publication.observedAt",
      "2026-09-09T12:05:06.000Z",
    );
    expect(test.recorded[0]).toMatchObject({
      observedAt: "2026-09-09T12:05:06.000Z",
    });
  });

  it("reconciles with a fresh signal even when the execution signal is already aborted", async () => {
    const controller = new AbortController();
    const postStatus = vi.fn(async () => {
      // Simulates the overall execution timeout firing at the same moment
      // the publish call fails ambiguously: the signal passed to execute()
      // is already aborted by the time reconciliation needs to run.
      controller.abort();
      throw new DOMException("The operation timed out", "TimeoutError");
    });
    const recentStatuses = vi.fn<MastodonClientLike["recentStatuses"]>(
      async () => [
        {
          id: "status-recovered",
          url: "https://mastodon.social/@spore/status-recovered",
          uri: "https://mastodon.social/@spore/status-recovered",
          content: "<p>Spore makes the first grow calm.</p>",
          created_at: "2026-09-09T12:05:01.000Z",
          account: {
            id: "42",
            username: "spore",
            acct: "spore",
            url: "https://mastodon.social/@spore",
          },
        },
      ],
    );
    const test = harness({ postStatus, recentStatuses });
    const result = await test.adapter.execute({
      action: test.action,
      idempotencyKey: test.action.idempotencyKey,
      signal: controller.signal,
    });
    expect(result.response).toMatchObject({
      publication: { recoveredViaReconciliation: true },
    });
    const reconciliationSignal = recentStatuses.mock.calls[0]?.[2] as
      AbortSignal | undefined;
    expect(reconciliationSignal).not.toBe(controller.signal);
    expect(reconciliationSignal?.aborted).toBe(false);
  });

  it("does not reconcile against a matching status posted before this publish attempt started", async () => {
    const postStatus = vi.fn(async () => {
      throw new DOMException("The operation timed out", "TimeoutError");
    });
    const recentStatuses = vi.fn(async () => [
      {
        id: "status-stale",
        url: "https://mastodon.social/@spore/status-stale",
        uri: "https://mastodon.social/@spore/status-stale",
        content: "<p>Spore makes the first grow calm.</p>",
        // Well before the harness's fixed `now()` (2026-09-09T12:05:01Z)
        // and outside the clock-skew tolerance: this is an unrelated prior
        // status, not the outcome of this attempt.
        created_at: "2026-09-09T11:00:00.000Z",
        account: {
          id: "42",
          username: "spore",
          acct: "spore",
          url: "https://mastodon.social/@spore",
        },
      },
    ]);
    const test = harness({ postStatus, recentStatuses });
    await expect(run(test)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ExternalActionExecutionError &&
        error.code === "social_publication_outcome_unknown" &&
        error.outcomeUnknown &&
        !error.retryable,
    );
  });

  it("reconciles a timeout against HTML-escaped provider content", async () => {
    const entityRevision = {
      ...revision,
      copy: "Spore & Friends now! \"great\" 'day' > big launch",
    };
    const request = SocialPublicationActionRequestSchema.parse({
      connectionId,
      accountIdentity,
      packageId,
      revision: entityRevision,
      revisionSha256: entityRevision.sha256,
      scheduledAt: null,
    });
    const action = buildAction({
      request: request as unknown as JsonValue,
      requestSha256: canonicalSha256(request),
    });
    const postStatus = vi.fn(async () => {
      throw new DOMException("The operation timed out", "TimeoutError");
    });
    const recentStatuses = vi.fn(async () => [
      {
        id: "status-recovered",
        url: "https://mastodon.social/@spore/status-recovered",
        uri: "https://mastodon.social/@spore/status-recovered",
        content:
          "<p>Spore &amp; Friends now! &quot;great&quot; &#39;day&#39; &gt; big launch</p>",
        created_at: "2026-09-09T12:05:01.000Z",
        account: {
          id: "42",
          username: "spore",
          acct: "spore",
          url: "https://mastodon.social/@spore",
        },
      },
    ]);
    const test = harness({
      action,
      currentRevision: entityRevision,
      postStatus,
      recentStatuses,
    });
    await expect(run(test)).resolves.toMatchObject({
      response: {
        publication: {
          statusId: "status-recovered",
          recoveredViaReconciliation: true,
        },
      },
    });
  });

  it("reconciles a timeout against a custom emoji rendered as an <img alt> instead of stripping it away", async () => {
    const emojiRevision = {
      ...revision,
      copy: "Big launch :party: today",
    };
    const request = SocialPublicationActionRequestSchema.parse({
      connectionId,
      accountIdentity,
      packageId,
      revision: emojiRevision,
      revisionSha256: emojiRevision.sha256,
      scheduledAt: null,
    });
    const action = buildAction({
      request: request as unknown as JsonValue,
      requestSha256: canonicalSha256(request),
    });
    const postStatus = vi.fn(async () => {
      throw new DOMException("The operation timed out", "TimeoutError");
    });
    const recentStatuses = vi.fn(async () => [
      {
        id: "status-recovered",
        url: "https://mastodon.social/@spore/status-recovered",
        uri: "https://mastodon.social/@spore/status-recovered",
        // Mastodon renders a custom emoji shortcode as an <img> with no
        // text node; the alt text is the only place the submitted plaintext
        // survives, so it must be restored, not dropped with the tag.
        content:
          '<p>Big launch <img class="custom-emoji" alt=":party:"> today</p>',
        created_at: "2026-09-09T12:05:01.000Z",
        account: {
          id: "42",
          username: "spore",
          acct: "spore",
          url: "https://mastodon.social/@spore",
        },
      },
    ]);
    const test = harness({
      action,
      currentRevision: emojiRevision,
      postStatus,
      recentStatuses,
    });
    await expect(run(test)).resolves.toMatchObject({
      response: {
        publication: {
          statusId: "status-recovered",
          recoveredViaReconciliation: true,
        },
      },
    });
  });

  it("reconciles a timeout against literal angle-bracket text instead of stripping it as a tag", async () => {
    const angleBracketRevision = {
      ...revision,
      copy: "Announcing <launch> day",
    };
    const request = SocialPublicationActionRequestSchema.parse({
      connectionId,
      accountIdentity,
      packageId,
      revision: angleBracketRevision,
      revisionSha256: angleBracketRevision.sha256,
      scheduledAt: null,
    });
    const action = buildAction({
      request: request as unknown as JsonValue,
      requestSha256: canonicalSha256(request),
    });
    const postStatus = vi.fn(async () => {
      throw new DOMException("The operation timed out", "TimeoutError");
    });
    const recentStatuses = vi.fn(async () => [
      {
        id: "status-recovered",
        url: "https://mastodon.social/@spore/status-recovered",
        uri: "https://mastodon.social/@spore/status-recovered",
        // Mastodon HTML-escapes the literal "<launch>" the same way it
        // would escape an actual tag; read-only recovery must not
        // strip the submitted plaintext's literal angle brackets as though
        // they were HTML, or this would never match.
        content: "<p>Announcing &lt;launch&gt; day</p>",
        created_at: "2026-09-09T12:05:01.000Z",
        account: {
          id: "42",
          username: "spore",
          acct: "spore",
          url: "https://mastodon.social/@spore",
        },
      },
    ]);
    const test = harness({
      action,
      currentRevision: angleBracketRevision,
      postStatus,
      recentStatuses,
    });
    await expect(run(test)).resolves.toMatchObject({
      response: {
        publication: {
          statusId: "status-recovered",
          recoveredViaReconciliation: true,
        },
      },
    });
  });

  it("reconciles a timeout against a URL rendered as adjacent inline spans", async () => {
    const destinationRevision = {
      ...revision,
      destination: {
        url: "https://example.com/x",
        canonicalUrl: "https://example.com/x",
        utm: {
          source: "mastodon",
          medium: "social",
          campaign: "launch",
          content: null,
          term: null,
        },
      },
    };
    const request = SocialPublicationActionRequestSchema.parse({
      connectionId,
      accountIdentity,
      packageId,
      revision: destinationRevision,
      revisionSha256: destinationRevision.sha256,
      scheduledAt: null,
    });
    const action = buildAction({
      request: request as unknown as JsonValue,
      requestSha256: canonicalSha256(request),
    });
    const postStatus = vi.fn(async () => {
      throw new DOMException("The operation timed out", "TimeoutError");
    });
    const recentStatuses = vi.fn(async () => [
      {
        id: "status-recovered",
        url: "https://mastodon.social/@spore/status-recovered",
        uri: "https://mastodon.social/@spore/status-recovered",
        // Mastodon renders links as adjacent inline <span> nodes rather
        // than a single text run; a tag-strip that inserts a space per
        // tag would wrongly split "https://" from "example.com/x".
        content:
          '<p>Spore makes the first grow calm.</p><p><a href="https://example.com/x"><span class="invisible">https://</span><span class="">example.com/x</span></a></p>',
        created_at: "2026-09-09T12:05:01.000Z",
        account: {
          id: "42",
          username: "spore",
          acct: "spore",
          url: "https://mastodon.social/@spore",
        },
      },
    ]);
    const test = harness({
      action,
      currentRevision: destinationRevision,
      postStatus,
      recentStatuses,
    });
    await expect(run(test)).resolves.toMatchObject({
      response: {
        publication: {
          statusId: "status-recovered",
          recoveredViaReconciliation: true,
        },
      },
    });
  });

  it("publishes the destination's canonical UTM-tagged URL, not the plain destination url", async () => {
    const destinationRevision = {
      ...revision,
      destination: {
        url: "https://example.com/x",
        canonicalUrl: "https://example.com/x?utm_source=mastodon",
        utm: {
          source: "mastodon",
          medium: "social",
          campaign: "launch",
          content: null,
          term: null,
        },
      },
    };
    const request = SocialPublicationActionRequestSchema.parse({
      connectionId,
      accountIdentity,
      packageId,
      revision: destinationRevision,
      revisionSha256: destinationRevision.sha256,
      scheduledAt: null,
    });
    const action = buildAction({
      request: request as unknown as JsonValue,
      requestSha256: canonicalSha256(request),
    });
    const test = harness({ action, currentRevision: destinationRevision });
    await run(test);
    const posted = vi.mocked(test.postStatus).mock.calls[0]?.[0];
    expect((posted as { status: string } | undefined)?.status).toContain(
      "https://example.com/x?utm_source=mastodon",
    );
  });

  it("refuses to publish when the rendered status (copy + destination URL) exceeds the constraint pack limit", async () => {
    const destinationRevision = {
      ...revision,
      copy: "x".repeat(490),
      destination: {
        url: "https://example.com/x",
        canonicalUrl: "https://example.com/x",
        utm: {
          source: "mastodon",
          medium: "social",
          campaign: "launch",
          content: null,
          term: null,
        },
      },
    };
    const request = SocialPublicationActionRequestSchema.parse({
      connectionId,
      accountIdentity,
      packageId,
      revision: destinationRevision,
      revisionSha256: destinationRevision.sha256,
      scheduledAt: null,
    });
    const action = buildAction({
      request: request as unknown as JsonValue,
      requestSha256: canonicalSha256(request),
    });
    const test = harness({ action, currentRevision: destinationRevision });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_status_too_long",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("counts a URL at Mastodon's fixed weighted length, not its literal length, so a short URL can't undercount toward the limit", async () => {
    // 480 + "\n\n" (2) + literal "https://a.co/x" (14) = 496: under 500 by a
    // raw code-point count. Mastodon counts every URL as a fixed 23 chars
    // regardless of its real length, so the true count is 480 + 2 + 23 =
    // 505 — over the limit, and this must be rejected before publishing.
    const destinationRevision = {
      ...revision,
      copy: "x".repeat(480),
      destination: {
        url: "https://a.co/x",
        canonicalUrl: "https://a.co/x",
        utm: {
          source: "mastodon",
          medium: "social",
          campaign: "launch",
          content: null,
          term: null,
        },
      },
    };
    const request = SocialPublicationActionRequestSchema.parse({
      connectionId,
      accountIdentity,
      packageId,
      revision: destinationRevision,
      revisionSha256: destinationRevision.sha256,
      scheduledAt: null,
    });
    const action = buildAction({
      request: request as unknown as JsonValue,
      requestSha256: canonicalSha256(request),
    });
    const test = harness({ action, currentRevision: destinationRevision });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_status_too_long",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("counts a URL's trailing punctuation as ordinary text, not folded into the fixed URL weight", async () => {
    // The greedy URL match absorbs trailing punctuation ("x)."), so without
    // carving it back out as ordinary text, a URL immediately followed by
    // punctuation weighs 2 characters too little and an over-limit status is
    // wrongly allowed through to the provider.
    const destinationRevision = {
      ...revision,
      copy: `${"x".repeat(476)} https://a.co/x).`,
      destination: null,
    };
    const request = SocialPublicationActionRequestSchema.parse({
      connectionId,
      accountIdentity,
      packageId,
      revision: destinationRevision,
      revisionSha256: destinationRevision.sha256,
      scheduledAt: null,
    });
    const action = buildAction({
      request: request as unknown as JsonValue,
      requestSha256: canonicalSha256(request),
    });
    const test = harness({ action, currentRevision: destinationRevision });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_status_too_long",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("fails closed as outcome-unknown when a timeout cannot be reconciled", async () => {
    const postStatus = vi.fn(async () => {
      throw new DOMException("The operation timed out", "TimeoutError");
    });
    const recentStatuses = vi.fn(async () => []);
    const test = harness({ postStatus, recentStatuses });
    await expect(run(test)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ExternalActionExecutionError &&
        error.code === "social_publication_outcome_unknown" &&
        error.outcomeUnknown &&
        !error.retryable,
    );
  });

  it("never retries blindly when a network error is also inconclusive on reconciliation", async () => {
    const postStatus = vi.fn(async () => {
      throw new MastodonError("connection reset", "network", true, null);
    });
    const recentStatuses = vi.fn(async () => []);
    const test = harness({ postStatus, recentStatuses });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_outcome_unknown",
      outcomeUnknown: true,
    });
    expect(recentStatuses).toHaveBeenCalledOnce();
  });

  it("reconciles instead of failing when the response was 2xx but the body was unparsable", async () => {
    const postStatus = vi.fn(async () => {
      throw new MastodonError(
        "response did not match the expected schema",
        "integrity",
        false,
        200,
      );
    });
    const recentStatuses = vi.fn(async () => [
      {
        id: "status-recovered",
        url: "https://mastodon.social/@spore/status-recovered",
        uri: "https://mastodon.social/@spore/status-recovered",
        content: "<p>Spore makes the first grow calm.</p>",
        created_at: "2026-09-09T12:05:01.000Z",
        account: {
          id: "42",
          username: "spore",
          acct: "spore",
          url: "https://mastodon.social/@spore",
        },
      },
    ]);
    const test = harness({ postStatus, recentStatuses });
    await expect(run(test)).resolves.toMatchObject({
      response: {
        publication: {
          statusId: "status-recovered",
          recoveredViaReconciliation: true,
        },
      },
    });
  });

  it("does not treat a non-2xx integrity rejection as ambiguous", async () => {
    const postStatus = vi.fn(async () => {
      throw new MastodonError("unprocessable entity", "integrity", false, 422);
    });
    const recentStatuses = vi.fn(async () => []);
    const test = harness({ postStatus, recentStatuses });
    await expect(run(test)).rejects.toMatchObject({
      code: "mastodon_integrity",
      retryable: false,
      outcomeUnknown: false,
    });
    expect(recentStatuses).not.toHaveBeenCalled();
  });

  it("maps a non-retryable provider rejection (4xx) straight through", async () => {
    const postStatus = vi.fn(async () => {
      throw new MastodonError("forbidden", "authorization_scope", false, 403);
    });
    const test = harness({ postStatus });
    await expect(run(test)).rejects.toMatchObject({
      code: "mastodon_authorization_scope",
      retryable: false,
      outcomeUnknown: false,
    });
  });

  it("maps a provider rate limit (429) to a retryable error", async () => {
    const postStatus = vi.fn(async () => {
      throw new MastodonError("slow down", "rate_limit", true, 429);
    });
    const test = harness({ postStatus });
    await expect(run(test)).rejects.toMatchObject({
      code: "mastodon_rate_limit",
      retryable: true,
      outcomeUnknown: false,
    });
  });

  it("never leaks the resolved secret into thrown errors or recorded evidence", async () => {
    const postStatus = vi.fn(async () => {
      throw new MastodonError(
        `request failed with token ${secretToken}`,
        "authorization_scope",
        false,
        401,
      );
    });
    const test = harness({ postStatus });
    let caught: unknown;
    try {
      await run(test);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ExternalActionExecutionError);
    expect(JSON.stringify(caught)).not.toContain(secretToken);
    // The provider can echo arbitrary (possibly sensitive) request/response
    // content into its error text; the wrapped error's own .message must
    // never forward that raw text, since it flows into logs/alerts
    // unchanged.
    expect((caught as Error).message).not.toContain(secretToken);
    expect(
      test.recorded.every(
        (entry) => !JSON.stringify(entry).includes(secretToken),
      ),
    ).toBe(true);
  });

  it("re-verifies the credential before publishing and refuses on account mismatch", async () => {
    const verifyCredentials = vi.fn(async () => ({
      id: "999",
      username: "someone-else",
      acct: "someone-else",
      url: "https://mastodon.social/@someone-else",
    }));
    const test = harness({ verifyCredentials });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_account_mismatch",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("refuses to publish while a prior outcome on the connection is unresolved", async () => {
    const test = harness({
      hasUnresolvedPublication: async () => "unresolved",
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_unresolved_prior_outcome",
      retryable: false,
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("proceeds when another action on the connection is executing with a still-live lease", async () => {
    // Not a conflict: this call only runs after acquiring the per-account
    // lock, which already guarantees no other worker can be concurrently
    // inside its own critical section for this account.
    const test = harness({
      hasUnresolvedPublication: async () => "clear",
    });
    await run(test);
    expect(test.postStatus).toHaveBeenCalledOnce();
  });

  it("excludes the current action's own id when checking for unresolved publications", async () => {
    const test = harness();
    await run(test);
    expect(
      test.dependencies.hasUnresolvedPublication,
    ).toHaveBeenCalledExactlyOnceWith(
      companyId,
      accountIdentity,
      test.action.id,
    );
  });

  it("re-checks kill switches inside the lock and fails closed if the connection was disabled while queued", async () => {
    const test = harness();
    test.dependencies.connections.get
      .mockResolvedValueOnce(connection)
      .mockResolvedValueOnce({ ...connection, enabled: false });
    await expect(run(test)).rejects.toMatchObject({
      code: "publication_connection_unauthorized",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("re-checks application kill switches inside the lock and fails closed if publishing was disabled while queued", async () => {
    const test = harness();
    test.dependencies.loadApplication
      .mockResolvedValueOnce({
        companyId,
        status: "active",
        controls: { externalActionsEnabled: true, publishingEnabled: true },
      })
      .mockResolvedValueOnce({
        companyId,
        status: "active",
        controls: { externalActionsEnabled: true, publishingEnabled: false },
      });
    await expect(run(test)).rejects.toMatchObject({
      code: "publication_disabled",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("re-checks the package revision inside the lock and refuses a revision that advanced while queued", async () => {
    const test = harness();
    test.dependencies.packages.listByCampaign
      .mockResolvedValueOnce([headPackage])
      .mockResolvedValueOnce([{ ...headPackage, revision: 2 }]);
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_stale_revision",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("re-checks the campaign inside the lock and refuses one cancelled while queued", async () => {
    const test = harness();
    test.dependencies.campaigns.snapshot
      .mockResolvedValueOnce({ campaigns: [campaign] })
      .mockResolvedValueOnce({
        campaigns: [buildCampaign({ status: "cancelled" })],
      });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_campaign_unavailable",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("re-checks authority one final time after credential verification and refuses if disabled during the wait", async () => {
    const test = harness();
    test.dependencies.connections.get
      .mockResolvedValueOnce(connection)
      .mockResolvedValueOnce(connection)
      .mockResolvedValueOnce({ ...connection, enabled: false });
    await expect(run(test)).rejects.toMatchObject({
      code: "publication_connection_unauthorized",
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("reloads and re-verifies the credential if secretRef rotates while the prior one was being verified", async () => {
    const rotatedSecretRef = "MASTODON_ACCESS_TOKEN_V2";
    const test = harness({
      loadSecret: (reference: string) =>
        reference === rotatedSecretRef ? "rotated-secret-token" : secretToken,
    });
    test.dependencies.connections.get
      .mockResolvedValueOnce(connection)
      .mockResolvedValueOnce(connection)
      .mockResolvedValueOnce({ ...connection, secretRef: rotatedSecretRef })
      // The authority-stabilization loop reloads once more after rebuilding
      // the client with the rotated secret, to confirm it didn't rotate
      // again mid-reverification; this second read must agree for the loop
      // to stop.
      .mockResolvedValueOnce({ ...connection, secretRef: rotatedSecretRef });
    await run(test);
    expect(test.dependencies.createClient).toHaveBeenCalledTimes(2);
    expect(test.dependencies.createClient).toHaveBeenLastCalledWith(
      "mastodon.social",
      "rotated-secret-token",
    );
    expect(test.postStatus).toHaveBeenCalledTimes(1);
  });

  it("fails closed instead of publishing if the secretRef keeps rotating and authority never stabilizes", async () => {
    let rotation = 0;
    const test = harness({
      loadSecret: () => `rotating-secret-token-${String(rotation)}`,
    });
    test.dependencies.connections.get.mockImplementation(async () => {
      rotation += 1;
      return {
        ...connection,
        secretRef: `MASTODON_ACCESS_TOKEN_V${String(rotation)}`,
      };
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_authority_unstable",
      retryable: true,
    });
    expect(test.postStatus).not.toHaveBeenCalled();
  });

  it("loads the credential only once, inside the lock, so a rotated secret is used", async () => {
    const test = harness();
    test.dependencies.loadSecret.mockImplementationOnce(
      () => "rotated-secret-token",
    );
    await run(test);
    expect(test.dependencies.loadSecret).toHaveBeenCalledTimes(1);
    expect(test.dependencies.createClient).toHaveBeenCalledWith(
      "mastodon.social",
      "rotated-secret-token",
    );
  });

  it("runs the frequency check and publish under the per-account lock", async () => {
    const test = harness();
    await run(test);
    expect(test.lockScope).toHaveBeenCalledExactlyOnceWith(
      companyId,
      accountIdentity,
      expect.any(Function),
    );
    const lockCall = test.lockScope.mock.invocationCallOrder[0]!;
    const loadTimestampsCall =
      test.dependencies.loadRecentPublishTimestamps.mock
        .invocationCallOrder[0]!;
    const postStatusCall = (
      test.postStatus as unknown as { mock: { invocationCallOrder: number[] } }
    ).mock.invocationCallOrder[0]!;
    expect(loadTimestampsCall).toBeGreaterThan(lockCall);
    expect(postStatusCall).toBeGreaterThan(loadTimestampsCall);
  });

  it("records evidence before the publication lock releases", async () => {
    const test = harness();
    await run(test);
    const postStatusCall = (
      test.postStatus as unknown as { mock: { invocationCallOrder: number[] } }
    ).mock.invocationCallOrder[0]!;
    const recordEvidenceCall = (
      test.dependencies.evidence.record as unknown as {
        mock: { invocationCallOrder: number[] };
      }
    ).mock.invocationCallOrder[0]!;
    expect(recordEvidenceCall).toBeGreaterThan(postStatusCall);
    expect(test.recorded).toHaveLength(1);
  });

  it("forces reconciliation instead of a normal failure when evidence recording fails after a successful post", async () => {
    const test = harness({
      recordEvidence: async () => {
        throw new Error("database unavailable");
      },
    });
    await expect(run(test)).rejects.toMatchObject({
      code: "social_publication_evidence_unrecorded",
      retryable: false,
      outcomeUnknown: true,
    });
    expect(test.postStatus).toHaveBeenCalledOnce();
  });
});
