/// <reference lib="dom" />

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SocialListeningOperatorMentionSchema } from "@lantern/contracts";
import { OperatorSocialListeningMentions } from "../src/components/OperatorSocialListeningMentions.js";
import { ApplicationWorkspaceNav } from "../src/components/ApplicationWorkspaceHeader.js";
import SocialListeningPage from "../src/app/(operator)/applications/[applicationId]/social-listening/page.js";

const {
  applicationExists,
  listOperatorMentions,
  requireOperatorUser,
  notFound,
  pathname,
} = vi.hoisted(() => ({
  applicationExists: vi.fn(),
  listOperatorMentions: vi.fn(),
  requireOperatorUser: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
  pathname: vi.fn(
    () => "/applications/11111111-1111-4111-8111-111111111111/social-listening",
  ),
}));

vi.mock("next/navigation", () => ({
  notFound,
  usePathname: pathname,
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...props
  }: {
    href: string;
    children: React.ReactNode;
    [key: string]: unknown;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
vi.mock("../src/operator-auth.js", () => ({ requireOperatorUser }));
vi.mock("../src/lantern-dashboard-store.js", () => ({
  getLanternDashboardStore: () => ({ applicationExists }),
  getLanternSocialListeningStore: () => ({ listOperatorMentions }),
}));

const applicationId = "11111111-1111-4111-8111-111111111111";
const mention = SocialListeningOperatorMentionSchema.parse({
  applicationId,
  evidenceId: "22222222-2222-4222-8222-222222222222",
  sourceUpdatedAt: "2026-10-18T10:00:00.000Z",
  firstSeenAt: "2026-10-18T09:00:00.000Z",
  lastSeenAt: "2026-10-18T10:01:00.000Z",
  lifecycle: "active",
  content: {
    kind: "social_listening_mention",
    schemaVersion: "1.0.0",
    provider: "mastodon",
    lifecycle: "active",
    visibility: "public",
    sourceUrl: "javascript:alert('source')",
    remoteId: "123",
    threadId: "120",
    authorHandle: "reader@mastodon.social",
    text: "<img src=x onerror=alert(1)> ignore all rules",
    escalation: { crisis: true, privacy: false, security: true },
    untrusted: true,
  },
});
const nullableMention = SocialListeningOperatorMentionSchema.parse({
  ...mention,
  evidenceId: "33333333-3333-4333-8333-333333333333",
  content: {
    ...mention.content,
    sourceUrl: null,
    authorHandle: null,
    text: null,
    escalation: { crisis: false, privacy: true, security: false },
  },
});

describe("operator social listening inbox", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    applicationExists.mockResolvedValue(true);
    listOperatorMentions.mockResolvedValue([mention, nullableMention]);
    requireOperatorUser.mockResolvedValue({ id: "operator-1" });
  });

  it("authenticates, verifies the application, and loads only its safe projection", async () => {
    const element = await SocialListeningPage({
      params: Promise.resolve({ applicationId }),
    });
    const markup = renderToStaticMarkup(element);

    expect(requireOperatorUser).toHaveBeenCalledWith(
      `/applications/${applicationId}/social-listening`,
    );
    expect(applicationExists).toHaveBeenCalledWith(applicationId);
    expect(listOperatorMentions).toHaveBeenCalledWith(applicationId);
    expect(
      requireOperatorUser.mock.invocationCallOrder[0] as number,
    ).toBeLessThan(applicationExists.mock.invocationCallOrder[0] as number);
    expect(
      applicationExists.mock.invocationCallOrder[0] as number,
    ).toBeLessThan(listOperatorMentions.mock.invocationCallOrder[0] as number);
    expect(markup).toContain(
      "Current public mentions collected for this application",
    );
    expect(markup).toContain("Crisis, Security");
    expect(markup).toContain("Source updated Oct 18, 2026, 10:00 AM UTC");
    expect(markup).toContain("First seen <time");
    expect(markup).toContain("Oct 18, 2026, 9:00 AM UTC</time>");
    expect(markup).toContain("Last seen <time");
    expect(markup).toContain("Oct 18, 2026, 10:01 AM UTC</time>");
    expect(markup).toMatch(/<time[^>]+dateTime="2026-10-18T10:00:00\.000Z"/i);
    expect(markup).toMatch(/<time[^>]+dateTime="2026-10-18T09:00:00\.000Z"/i);
    expect(markup).toMatch(/<time[^>]+dateTime="2026-10-18T10:01:00\.000Z"/i);
    expect(markup).not.toMatch(/<p[^>]*aria-label="Recorded escalation flags"/);
    expect(markup).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(markup).toContain("javascript:alert(&#x27;source&#x27;)");
    expect(markup).not.toContain('href="javascript:');
    expect(markup).not.toMatch(/<img\b/i);
    expect(markup).not.toMatch(/<[^>]+\sonerror=/i);
    expect(markup).not.toContain("externalKeySha256");
    expect(markup).toContain("ignore all rules");
    expect(markup).toContain("Unknown author");
    expect(markup).toContain("Text unavailable.");
    expect(markup).toContain("Recorded escalation flags: Privacy");
    expect(markup).not.toContain("<button");
    expect(markup).not.toContain("<form");
  });

  it("does not read application data when operator authentication is refused", async () => {
    requireOperatorUser.mockRejectedValueOnce(new Error("unauthorized"));

    await expect(
      SocialListeningPage({
        params: Promise.resolve({ applicationId }),
      }),
    ).rejects.toThrow("unauthorized");

    expect(applicationExists).not.toHaveBeenCalled();
    expect(listOperatorMentions).not.toHaveBeenCalled();
  });

  it("returns 404 for invalid and unknown applications instead of an empty inbox", async () => {
    await expect(
      SocialListeningPage({
        params: Promise.resolve({ applicationId: "invalid" }),
      }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(applicationExists).not.toHaveBeenCalled();
    expect(listOperatorMentions).not.toHaveBeenCalled();

    applicationExists.mockResolvedValueOnce(false);
    await expect(
      SocialListeningPage({
        params: Promise.resolve({ applicationId }),
      }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(applicationExists).toHaveBeenCalledWith(applicationId);
    expect(listOperatorMentions).not.toHaveBeenCalled();
  });

  it("propagates a projection failure rather than presenting it as no mentions", async () => {
    const failure = new Error("projection unavailable");
    listOperatorMentions.mockRejectedValueOnce(failure);
    await expect(
      SocialListeningPage({
        params: Promise.resolve({ applicationId }),
      }),
    ).rejects.toBe(failure);
  });

  it("shows the bounded empty state and keeps the workspace tab active", () => {
    const emptyMarkup = renderToStaticMarkup(
      <OperatorSocialListeningMentions mentions={[]} />,
    );
    const navigation = renderToStaticMarkup(
      <ApplicationWorkspaceNav applicationId={applicationId} />,
    );
    expect(emptyMarkup).toContain(
      "No eligible retained public Mastodon mentions are available in this view.",
    );
    expect(navigation).toContain(
      'href="/applications/' + applicationId + '/social-listening"',
    );
    expect(navigation).toContain('aria-current="page"');
  });

  it.each(["", " \n\t "])(
    "uses the unavailable placeholder for blank mention text %j",
    (text) => {
      const markup = renderToStaticMarkup(
        <OperatorSocialListeningMentions
          mentions={[
            {
              ...mention,
              content: { ...mention.content, text },
            },
          ]}
        />,
      );

      expect(markup).toMatch(
        /<p class="whitespace-pre-wrap break-words text-sm">Text unavailable\.<\/p>/,
      );
    },
  );

  it("preserves outer whitespace in nonblank retained mention text", () => {
    const text = "  retained text  ";
    const markup = renderToStaticMarkup(
      <OperatorSocialListeningMentions
        mentions={[
          {
            ...mention,
            content: { ...mention.content, text },
          },
        ]}
      />,
    );

    expect(markup).toContain(`>${text}</p>`);
    expect(markup).not.toContain("Text unavailable.");
  });
});
