import { beforeEach, describe, expect, it, vi } from "vitest";

const { getAccessToken, configure } = vi.hoisted(() => ({
  getAccessToken: vi.fn(),
  configure: vi.fn(),
}));

vi.mock("google-auth-library", () => ({
  JWT: class {
    constructor(options: unknown) {
      configure(options);
    }
    getAccessToken = getAccessToken;
  },
}));

import { createGoogleServiceAccountTokenProvider } from "../src/google-auth.js";

type CredentialError = Error & {
  phase: "configuration" | "authentication";
  cause: unknown;
};

const errorFactory = (
  phase: CredentialError["phase"],
  cause: unknown,
): CredentialError =>
  Object.assign(new Error(`google ${phase}`), { phase, cause });

const credentials = JSON.stringify({
  client_email: "collector@spore.example",
  private_key: "private-key",
  private_key_id: "key-id",
});

describe("createGoogleServiceAccountTokenProvider", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ["malformed JSON", "not-json", ["https://example.com/scope"]],
    [
      "invalid credentials",
      JSON.stringify({ client_email: "invalid", private_key: "" }),
      ["https://example.com/scope"],
    ],
    ["empty scopes", credentials, []],
    ["invalid scope", credentials, ["not-a-url"]],
  ])("classifies %s as configuration", (_name, secret, scopes) => {
    expect(() =>
      createGoogleServiceAccountTokenProvider(secret, scopes, errorFactory),
    ).toThrow(
      expect.objectContaining<Partial<CredentialError>>({
        phase: "configuration",
      }),
    );
  });

  it("uses only the validated service account fields and requested scopes", async () => {
    getAccessToken.mockResolvedValue({ token: "access-token" });
    const provider = createGoogleServiceAccountTokenProvider(
      credentials,
      ["https://example.com/scope"],
      errorFactory,
    );
    expect(configure).toHaveBeenCalledWith({
      email: "collector@spore.example",
      key: "private-key",
      keyId: "key-id",
      scopes: ["https://example.com/scope"],
    });
    await expect(provider.getAccessToken()).resolves.toBe("access-token");
  });

  it("classifies absent tokens as authentication failures", async () => {
    getAccessToken.mockResolvedValue({ token: null });
    const provider = createGoogleServiceAccountTokenProvider(
      credentials,
      ["https://example.com/scope"],
      errorFactory,
    );

    await expect(provider.getAccessToken()).rejects.toMatchObject({
      phase: "authentication",
    });
  });
});
