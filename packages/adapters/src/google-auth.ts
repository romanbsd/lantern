import { GoogleAuth } from "google-auth-library";
import { z } from "zod";

export type GoogleAccessTokenProvider = {
  getAccessToken(): Promise<string>;
};

type GoogleCredentialErrorFactory = (
  phase: "configuration" | "authentication",
  cause: unknown,
) => Error;

const ServiceAccountSchema = z
  .object({
    client_email: z.email(),
    private_key: z.string().min(1),
    private_key_id: z.string().min(1).optional(),
  })
  .loose();

export function createGoogleServiceAccountTokenProvider(
  secretJson: string,
  scopes: readonly string[],
  errorFactory: GoogleCredentialErrorFactory,
): GoogleAccessTokenProvider {
  let credentials: z.infer<typeof ServiceAccountSchema>;
  try {
    credentials = ServiceAccountSchema.parse(JSON.parse(secretJson));
    z.array(z.url()).min(1).parse(scopes);
  } catch (error) {
    throw errorFactory("configuration", error);
  }
  const auth = new GoogleAuth({
    credentials: {
      client_email: credentials.client_email,
      private_key: credentials.private_key,
      ...(credentials.private_key_id
        ? { private_key_id: credentials.private_key_id }
        : {}),
    },
    scopes: [...scopes],
  });
  return {
    async getAccessToken() {
      try {
        const client = await auth.getClient();
        const token = await client.getAccessToken();
        const value = typeof token === "string" ? token : token.token;
        if (!value)
          throw errorFactory(
            "authentication",
            new Error("Google authentication returned no access token"),
          );
        return value;
      } catch (error) {
        throw errorFactory("authentication", error);
      }
    },
  };
}
