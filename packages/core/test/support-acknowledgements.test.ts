import type { WebsiteAcknowledgementContext } from "@lantern/contracts";
import { describe, expect, it } from "vitest";
import {
  evaluateWebsiteAcknowledgement,
  websiteAcknowledgementIdempotencyKey,
} from "../src/support-acknowledgements.js";

const context: WebsiteAcknowledgementContext = {
  accountIdentity: "https://chat.example.test/api/v1/accounts/1",
  inboxId: "2",
  conversationId: "3",
  channel: "Channel::WebWidget",
  canReply: true,
  latestMessageId: "4",
  latestMessagePrivate: false,
  latestMessageType: "incoming",
  firstReplyCreatedAt: null,
  priority: "none" as const,
  status: "open",
  labels: [],
  assigneeId: null,
  assigneeType: null,
  teamId: null,
  inboxChannel: "Channel::WebWidget",
  continuityViaEmail: false,
  greetingEnabled: false,
  workingHoursEnabled: false,
};
const source = {
  messageId: "4",
  direction: "incoming" as const,
  isPrivate: false,
  receivedAt: "2026-10-20T10:00:00.000Z",
  occurredAt: "2026-10-20T10:00:00.000Z",
};

describe("website acknowledgement policy", () => {
  it("uses one stable conversation-scoped key across messages and policy edits", () => {
    const identity = {
      applicationId: "app-1",
      accountIdentity: context.accountIdentity,
      inboxId: context.inboxId,
      conversationId: context.conversationId,
    };
    expect(websiteAcknowledgementIdempotencyKey(identity)).toBe(
      websiteAcknowledgementIdempotencyKey(identity),
    );
    expect(websiteAcknowledgementIdempotencyKey(identity)).toMatch(
      /^website-ack:[a-f0-9]{64}$/,
    );
  });
  it("returns only the fixed acknowledgement for a fresh eligible message", () => {
    expect(
      evaluateWebsiteAcknowledgement({
        context,
        source,
        now: "2026-10-20T10:04:00.000Z",
      }),
    ).toEqual({
      eligible: true,
      content: "Thanks for your message. This is an automated acknowledgement.",
    });
  });

  it.each([
    ["private", { ...source, isPrivate: true }],
    ["outgoing", { ...source, direction: "outgoing" as const }],
    ["old", source],
  ])("refuses %s source messages", (_name, candidate) => {
    expect(
      evaluateWebsiteAcknowledgement({
        context,
        source: candidate,
        now: "2026-10-20T10:06:00.000Z",
      }),
    ).toMatchObject({ eligible: false });
  });

  it.each([
    ["assigned", { assigneeId: "8" }],
    ["bot", { assigneeType: "bot" }],
    ["team", { teamId: "9" }],
    ["replied", { firstReplyCreatedAt: "2026-10-20T09:59:00.000Z" }],
    ["urgent", { priority: "urgent" as const }],
    ["human label", { labels: ["lantern:needs-human"] }],
    ["email continuation", { continuityViaEmail: true }],
    ["native greeting", { greetingEnabled: true }],
    ["working hours", { workingHoursEnabled: true }],
    ["different channel", { channel: "Channel::Api" }],
    ["different latest message", { latestMessageId: "5" }],
  ])("fails closed when %s is present", (_name, change) => {
    expect(
      evaluateWebsiteAcknowledgement({
        context: { ...context, ...change },
        source,
        now: "2026-10-20T10:01:00.000Z",
      }),
    ).toMatchObject({ eligible: false });
  });
});
