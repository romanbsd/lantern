import { httpBasic, localDev, type AuthFn } from "eve/channels/auth";
import { eveChannel } from "eve/channels/eve";

// Read disposable credentials at request time, never into a compiled artifact.
const fixtureAuth: AuthFn = (request) => {
  const username = process.env.LANTERN_EVE_FIXTURE_USERNAME;
  const password = process.env.LANTERN_EVE_FIXTURE_PASSWORD;
  if (!username || !password)
    return process.env.EVE_DEV === "1" ? localDev()(request) : null;
  return httpBasic({ username, password })(request);
};

export default eveChannel({ auth: fixtureAuth });
