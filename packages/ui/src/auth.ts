import { createAuthClient } from "better-auth/react";
import { buildApiUrl } from "./api.js";

const fallbackBaseUrl =
  typeof window !== "undefined" && window.location.origin
    ? window.location.origin
    : "http://localhost";

const authClient = createAuthClient({
  baseURL: buildApiUrl("") || fallbackBaseUrl,
});

export async function signInWithEmail(
  email: string,
  password: string,
): Promise<void> {
  const result = (await authClient.signIn.email({
    email,
    password,
  })) as {
    error?:
      | {
          message?: string;
        }
      | string
      | null;
    data?: unknown;
  };

  if ("error" in result && result.error) {
    const message =
      typeof result.error === "string"
        ? result.error
        : typeof result.error === "object" &&
            "message" in result.error &&
            typeof result.error.message === "string"
          ? result.error.message
          : "Sign in failed.";
    throw new Error(message);
  }

  if ("data" in result && !result.data) {
    throw new Error("Sign in did not return a session.");
  }
}

export async function signOutOperator(): Promise<void> {
  await authClient.signOut();
}
