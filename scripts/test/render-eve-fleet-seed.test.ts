import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { synchronizeFleetSeeds } from "../render-eve-fleet-seed.mjs";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

describe("read-only fleet seed drift guard", () => {
  async function fixture() {
    const directory = await mkdtemp(join(tmpdir(), "lantern-seed-test-"));
    directories.push(directory);
    expect(synchronizeFleetSeeds(directory)).toBe(8);
    return directory;
  }

  it("checks all current artifacts without rewriting them", async () => {
    const directory = await fixture();
    const before = await readFile(
      join(directory, "eve-workers.seed.toml"),
      "utf8",
    );
    expect(before).toContain(
      "exec '/opt/lantern/current/scripts/start-eve-worker' director 20200",
    );
    expect(synchronizeFleetSeeds(directory, { check: true })).toBe(8);
    expect(
      await readFile(join(directory, "eve-workers.seed.toml"), "utf8"),
    ).toBe(before);
  });

  it.each(["eve-workers.seed.toml", "agent-hosts.seed.json", "roles.txt"])(
    "rejects stale %s without correcting it",
    async (name) => {
      const directory = await fixture(),
        path = join(directory, name);
      await writeFile(path, "stale artifact\n");
      expect(() => {
        synchronizeFleetSeeds(directory, { check: true });
      }).toThrow(`Fleet seed drift: ${name}`);
      expect(await readFile(path, "utf8")).toBe("stale artifact\n");
      synchronizeFleetSeeds(directory);
      expect(synchronizeFleetSeeds(directory, { check: true })).toBe(8);
    },
  );

  it("refuses missing artifacts without creating files", async () => {
    const directory = await fixture(),
      path = join(directory, "agent-hosts.seed.json");
    await rm(path);
    expect(() => {
      synchronizeFleetSeeds(directory, { check: true });
    }).toThrow();
    await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
