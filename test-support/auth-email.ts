import type { AuthEmailSender } from "../packages/server/src/auth-email.js";

type Message = Parameters<AuthEmailSender["send"]>[0];

/** Local fixture only: real Better Auth tokens, never a verification bypass. */
export function captureAuthEmail() {
  const messages: Message[] = [];
  const sender: AuthEmailSender = {
    send(input) {
      messages.push({ ...input });
      return Promise.resolve();
    },
  };
  return {
    sender,
    take(purpose: Message["purpose"], recipient: string): Message {
      const index = messages.findIndex(
        (message) => message.purpose === purpose && message.to === recipient,
      );
      if (index < 0)
        throw new Error("Expected authentication email was not captured");
      const message = messages.splice(index, 1)[0];
      if (!message)
        throw new Error("Expected authentication email was not captured");
      return message;
    },
  };
}
