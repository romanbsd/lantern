import type { ApplicationCampaigns } from "@lantern/db";
import type {
  Campaign,
  CampaignDeliverable,
  ReleaseArtifact,
  ReleaseCampaignReadiness,
} from "@lantern/contracts";
import { Card } from "../operator-ui/card";
import { EmptyState } from "../operator-ui/empty-state";
import { StatusPill, type StatusTone } from "../operator-ui/status-pill";
import { GooglePlayReleaseSubmissionButton } from "./GooglePlayReleaseSubmissionButton";
import { GooglePlayOpenTestingPromotionForm } from "./GooglePlayOpenTestingPromotionForm";
import { GooglePlayReleaseLifecycleForm } from "./GooglePlayReleaseLifecycleForm";
import {
  GooglePlayOpenTestingActionRequestSchema,
  GooglePlayReleaseSubmissionActionRequestSchema,
  googlePlayOpenTestingPromotionCapability,
  googlePlayReleaseSubmissionCapability,
} from "@lantern/contracts";

const readinessTone: Record<
  CampaignDeliverable["readiness"]["state"],
  StatusTone
> = {
  unassigned: "neutral",
  draft: "neutral",
  needs_review: "warning",
  pending_approval: "warning",
  approved: "success",
  distributed: "success",
  blocked: "error",
  drifted: "warning",
};

const campaignTone: Record<Campaign["status"], StatusTone> = {
  draft: "neutral",
  active: "success",
  paused: "warning",
  completed: "info",
  cancelled: "error",
};

const artifactTone: Record<ReleaseArtifact["status"], StatusTone> = {
  unverified: "warning",
  verified: "success",
  rejected: "error",
};

export function OperatorCampaigns({
  workspace,
  googlePlayConnectionId = null,
}: {
  workspace: ApplicationCampaigns;
  googlePlayConnectionId?: string | null;
}) {
  return (
    <main className="space-y-8">
      <section className="space-y-4" aria-labelledby="campaigns-heading">
        <h2
          id="campaigns-heading"
          className="text-xl font-semibold tracking-tight"
        >
          Campaign plans
        </h2>
        {workspace.campaigns.length === 0 ? (
          <EmptyState>No campaign plans are available.</EmptyState>
        ) : (
          <ul className="space-y-4">
            {workspace.campaigns.map((campaign) => (
              <li key={campaign.id}>
                <CampaignPlanCard campaign={campaign} />
              </li>
            ))}
          </ul>
        )}
      </section>
      <ReleaseArtifactsSection
        artifacts={workspace.releaseArtifacts}
        readiness={workspace.releaseReadiness}
        releaseActions={workspace.releaseActions}
        releaseLifecycle={workspace.releaseLifecycle}
        configuration={workspace.configuration}
        applicationId={workspace.id}
        googlePlayConnectionId={googlePlayConnectionId}
      />
      <TemplatesSection workspace={workspace} />
    </main>
  );
}

function ReleaseArtifactsSection({
  artifacts,
  readiness,
  releaseActions,
  releaseLifecycle,
  configuration,
  applicationId,
  googlePlayConnectionId,
}: {
  artifacts: readonly ReleaseArtifact[];
  readiness: readonly ReleaseCampaignReadiness[];
  releaseActions: ApplicationCampaigns["releaseActions"];
  releaseLifecycle: ApplicationCampaigns["releaseLifecycle"];
  configuration: ApplicationCampaigns["configuration"];
  applicationId: string;
  googlePlayConnectionId: string | null;
}) {
  const readinessByArtifact = new Map(
    readiness.map((item) => [item.artifactId, item]),
  );
  const successfulSubmissionByArtifact = new Map(
    releaseActions.flatMap((action) => {
      if (
        action.capability !== googlePlayReleaseSubmissionCapability ||
        action.status !== "succeeded"
      ) {
        return [];
      }
      const request = GooglePlayReleaseSubmissionActionRequestSchema.safeParse(
        action.request,
      );
      return request.success
        ? [[request.data.artifact.id, action] as const]
        : [];
    }),
  );
  const successfulPromotionByArtifact = new Map(
    releaseActions.flatMap((action) => {
      if (
        action.capability !== googlePlayOpenTestingPromotionCapability ||
        action.status !== "succeeded"
      ) {
        return [];
      }
      const request = GooglePlayOpenTestingActionRequestSchema.safeParse(
        action.request,
      );
      return request.success
        ? [[request.data.artifact.id, action] as const]
        : [];
    }),
  );
  const lifecycleByPromotion = new Map(
    releaseLifecycle.map((item) => [item.content.promotionActionId, item]),
  );
  return (
    <section className="space-y-4" aria-labelledby="release-artifacts-heading">
      <h2
        id="release-artifacts-heading"
        className="text-xl font-semibold tracking-tight"
      >
        Release artifacts
      </h2>
      {artifacts.length === 0 ? (
        <EmptyState>No release artifacts are registered.</EmptyState>
      ) : (
        <Card>
          <ul className="divide-y divide-lantern-ink/10">
            {artifacts.map((artifact) => {
              const release = readinessByArtifact.get(artifact.id);
              const promotion = successfulPromotionByArtifact.get(artifact.id);
              const lifecycle = promotion
                ? lifecycleByPromotion.get(promotion.id)
                : undefined;
              return (
                <li
                  key={artifact.id}
                  className="flex flex-col justify-between gap-3 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-start"
                >
                  <div>
                    <p className="font-medium">
                      {artifact.platform} · {artifact.version} ({artifact.build}
                      )
                    </p>
                    <p className="mt-1 font-mono text-xs text-lantern-ink/60">
                      {artifact.sha256.slice(0, 12)}… · {artifact.ci.provider} ·{" "}
                      {artifact.ci.workflow}
                    </p>
                    {release ? (
                      <div className="mt-2 space-y-1 text-sm text-lantern-ink/70">
                        <p>
                          Submission:{" "}
                          {release.submission.ready ? "ready" : "blocked"}
                          {" · "}Promotion:{" "}
                          {release.promotion.ready ? "ready" : "blocked"}
                        </p>
                        {release.submission.issues.length > 0 ? (
                          <ul className="list-disc pl-5">
                            {release.submission.issues.map((issue) => (
                              <li
                                key={`${issue.code}:${issue.deliverableId ?? "release"}`}
                              >
                                {issue.message}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                        {release.submission.ready &&
                        release.promotion.issues.length > 0 ? (
                          <ul className="list-disc pl-5">
                            {release.promotion.issues.map((issue) => (
                              <li
                                key={`${issue.code}:${issue.deliverableId ?? "release"}`}
                              >
                                {issue.message}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                        {release.submission.ready &&
                        artifact.platform === "google_play" &&
                        googlePlayConnectionId &&
                        !successfulSubmissionByArtifact.has(artifact.id) ? (
                          <GooglePlayReleaseSubmissionButton
                            applicationId={applicationId}
                            campaignId={artifact.campaignId}
                            artifactId={artifact.id}
                            connectionId={googlePlayConnectionId}
                          />
                        ) : null}
                        {release.submission.ready &&
                        artifact.platform === "google_play" &&
                        googlePlayConnectionId &&
                        successfulSubmissionByArtifact.has(artifact.id) &&
                        !promotion &&
                        configuration.stores.googlePlayOpenTestingTrack ? (
                          <GooglePlayOpenTestingPromotionForm
                            applicationId={applicationId}
                            campaignId={artifact.campaignId}
                            artifactId={artifact.id}
                            connectionId={googlePlayConnectionId}
                            locale={configuration.locales.primary}
                            track={
                              configuration.stores.googlePlayOpenTestingTrack
                            }
                          />
                        ) : null}
                        {googlePlayConnectionId && promotion ? (
                          <GooglePlayReleaseLifecycleForm
                            applicationId={applicationId}
                            connectionId={googlePlayConnectionId}
                            promotionActionId={promotion.id}
                            promotionRequestSha256={promotion.requestSha256}
                            {...(lifecycle
                              ? {
                                  lifecycleState:
                                    lifecycle.content.lifecycleState,
                                  testerVisible:
                                    lifecycle.content.testerVisible,
                                }
                              : {})}
                          />
                        ) : null}
                      </div>
                    ) : (
                      <p className="mt-2 text-sm text-red-700">
                        Release readiness projection unavailable
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <StatusPill
                      label={artifact.status}
                      tone={artifactTone[artifact.status]}
                    />
                    {release ? (
                      <StatusPill
                        label={
                          release.submission.ready ? "submittable" : "blocked"
                        }
                        tone={release.submission.ready ? "success" : "error"}
                      />
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </section>
  );
}

function CampaignPlanCard({ campaign }: { campaign: Campaign }) {
  return (
    <Card>
      <article className="space-y-4">
        <header className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
          <div>
            <h3 className="text-lg font-semibold tracking-tight">
              {campaign.name}
            </h3>
            <p className="mt-1 text-sm leading-6 text-lantern-ink/70">
              {campaign.brief.objective}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <StatusPill
              label={campaign.status}
              tone={campaignTone[campaign.status] ?? "neutral"}
            />
            <StatusPill label={`v${campaign.version}`} />
          </div>
        </header>
        <ul className="space-y-3">
          {campaign.deliverables.map((deliverable) => (
            <li
              key={deliverable.id}
              className="rounded-xl border border-lantern-ink/10 px-4 py-3"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="font-medium">
                  {deliverable.channel} · {deliverable.name}
                </p>
                <StatusPill
                  label={deliverable.readiness.state}
                  tone={readinessTone[deliverable.readiness.state] ?? "neutral"}
                />
              </div>
              {deliverable.readiness.issues.length > 0 ? (
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-lantern-ink/70">
                  {deliverable.readiness.issues.map((issue) => (
                    <li key={issue}>{issue}</li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      </article>
    </Card>
  );
}

function TemplatesSection({ workspace }: { workspace: ApplicationCampaigns }) {
  const { publicTemplates, applicationTemplates } = workspace.templates;
  const empty =
    publicTemplates.length === 0 && applicationTemplates.length === 0;
  return (
    <section className="space-y-4" aria-labelledby="templates-heading">
      <h2
        id="templates-heading"
        className="text-xl font-semibold tracking-tight"
      >
        Templates
      </h2>
      {empty ? (
        <EmptyState>No reusable campaign templates are available.</EmptyState>
      ) : (
        <Card>
          <ul className="space-y-2 text-sm">
            {publicTemplates.map((template) => (
              <li key={`public:${template.id}`}>
                public · {template.key} ·{" "}
                {template.blueprint.deliverables.length} deliverables
              </li>
            ))}
            {applicationTemplates.map((template) => (
              <li key={`application:${template.id}`}>
                private · {template.name} ·{" "}
                {template.blueprint.deliverables.length} deliverables
              </li>
            ))}
          </ul>
        </Card>
      )}
    </section>
  );
}
