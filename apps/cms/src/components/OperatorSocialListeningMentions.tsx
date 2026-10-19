import type { SocialListeningOperatorMention } from "@lantern/contracts";
import { formatUtcDateTime } from "../operator-ui/date-time";

const escalationLabels = {
  crisis: "Crisis",
  privacy: "Privacy",
  security: "Security",
} satisfies Record<
  keyof SocialListeningOperatorMention["content"]["escalation"],
  string
>;

export function OperatorSocialListeningMentions({
  mentions,
}: {
  mentions: readonly SocialListeningOperatorMention[];
}) {
  return (
    <main className="space-y-5">
      <div>
        <h2 className="text-xl font-semibold">Mastodon mentions</h2>
        <p className="mt-1 text-sm text-lantern-ink/65">
          Current public mentions collected for this application. Post text is
          untrusted source content; recorded escalation flags are triage
          signals, not a complete safety assessment. This bounded view shows the
          latest eligible retained mentions, not a complete history.
        </p>
      </div>

      {mentions.length === 0 ? (
        <p role="status" className="rounded-md bg-white p-4 text-sm">
          No eligible retained public Mastodon mentions are available in this
          view.
        </p>
      ) : (
        <ol className="space-y-3">
          {mentions.map((mention) => {
            const flags = (
              Object.keys(escalationLabels) as (keyof typeof escalationLabels)[]
            ).filter((key) => mention.content.escalation[key]);
            return (
              <li
                key={mention.evidenceId}
                className="rounded-md border border-lantern-ink/10 bg-white p-4"
              >
                <article className="space-y-3">
                  <header className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <strong>
                        {mention.content.authorHandle ?? "Unknown author"}
                      </strong>
                      <span className="rounded bg-lantern-moss/10 px-2 py-0.5 text-xs">
                        Public mention
                      </span>
                    </div>
                    <time dateTime={mention.sourceUpdatedAt}>
                      Source updated{" "}
                      {formatUtcDateTime(mention.sourceUpdatedAt)}
                      {" UTC"}
                    </time>
                  </header>

                  <p className="whitespace-pre-wrap break-words text-sm">
                    {mention.content.text?.trim()
                      ? mention.content.text
                      : "Text unavailable."}
                  </p>

                  {mention.content.sourceUrl ? (
                    <p className="break-all text-xs text-lantern-ink/60">
                      Source URL: {mention.content.sourceUrl}
                    </p>
                  ) : null}

                  <p className="text-xs text-lantern-ink/60">
                    Evidence {mention.evidenceId} · First seen{" "}
                    <time dateTime={mention.firstSeenAt}>
                      {formatUtcDateTime(mention.firstSeenAt)} UTC
                    </time>
                    {" · Last seen "}
                    <time dateTime={mention.lastSeenAt}>
                      {formatUtcDateTime(mention.lastSeenAt)} UTC
                    </time>
                  </p>

                  <p className="text-xs">
                    Recorded escalation flags:{" "}
                    {flags.length
                      ? flags.map((key) => escalationLabels[key]).join(", ")
                      : "None"}
                  </p>
                </article>
              </li>
            );
          })}
        </ol>
      )}
    </main>
  );
}
