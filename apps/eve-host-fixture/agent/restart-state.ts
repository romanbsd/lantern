import { access, appendFile, writeFile } from "node:fs/promises";
import { join, isAbsolute } from "node:path";

function root() {
  const directory = process.env.LANTERN_EVE_RESTART_FIXTURE_DIR;
  if (!directory || !isAbsolute(directory))
    throw new Error(
      "Restart fixture requires an explicit absolute disposable directory",
    );
  return directory;
}

export async function checkpointFixtureEffect(sessionId: string) {
  const applicationId = process.env.LANTERN_EVE_RESTART_APPLICATION_ID;
  if (
    !applicationId ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
      applicationId,
    )
  )
    throw new Error("Explicit fixture application scope required");
  await appendFile(
    join(root(), "effects.jsonl"),
    `${JSON.stringify({ applicationId, sessionId })}\n`,
  );
  return "fixture side effect checkpointed";
}

export async function waitForFixtureRelease() {
  const directory = root();
  await writeFile(join(directory, "blocked"), "waiting after checkpoint");
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    try {
      await access(join(directory, "release"));
      return "Lantern restart fixture completed";
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !("code" in error) ||
        error.code !== "ENOENT"
      )
        throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Restart fixture release timed out");
}
