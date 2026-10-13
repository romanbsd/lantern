import { ClientError } from "eve/client";
import { describe, expect, it, vi } from "vitest";
import {
  assertRolePairEvidence,
  createRoleCheckpointBarrier,
  summarizeRoleOutcomes,
} from "../eve-role-restart-drill.mjs";
import { runRestartDrill } from "../eve-restart-drill.mjs";

describe("role fixture scope", () => {
  it("never falls through to an ambient database for a role host", async () => {
    await expect(
      runRestartDrill("control", "role-postgres", { roleKey: "director" }),
    ).rejects.toThrow("Explicit disposable role database");
  });
  it.each([undefined, "", "foreign", "director;RESET ALL"])(
    "refuses invalid role %s before connecting",
    async (roleKey) => {
      await expect(
        runRestartDrill("control", "role-postgres", { roleKey }),
      ).rejects.toThrow("canonical fixture role");
    },
  );
});

function checkpoint(roleKey: string, response: () => Promise<unknown>) {
  const snapshot = vi.fn(response);
  const attach = vi.fn((id: string) => ({
    snapshot:
      id === `session-${roleKey}`
        ? async () => ({ events: [{ type: "message.received" }] })
        : snapshot,
  }));
  return {
    roleKey,
    applicationId: `app-${roleKey}`,
    sessionId: `session-${roleKey}`,
    client: { sessions: { attach } },
  };
}
describe("authenticated role pair checkpoint", () => {
  it("holds the first role and probes only foreign IDs before releasing both", async () => {
    const barrier = createRoleCheckpointBarrier();
    const a = checkpoint("director", async () => {
      throw new ClientError(404, "not found");
    });
    const b = checkpoint("researcher", async () => {
      throw new ClientError(404, "not found");
    });
    let released = false;
    const first = barrier(a).then(() => {
      released = true;
    });
    await Promise.resolve();
    expect(released).toBe(false);
    await Promise.all([first, barrier(b)]);
    expect(a.client.sessions.attach).toHaveBeenCalledWith(b.sessionId);
    expect(b.client.sessions.attach).toHaveBeenCalledWith(a.sessionId);
  });
  it.each([200, 401, 500])(
    "does not accept status %s as role refusal",
    async (status) => {
      const barrier = createRoleCheckpointBarrier();
      const response = async () => {
        if (status !== 200) throw new ClientError(status, "failure");
        return {};
      };
      const result = await Promise.allSettled([
        barrier(checkpoint("director", response)),
        barrier(checkpoint("researcher", response)),
      ]);
      expect(result.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    },
  );
  it("accepts empty foreign streams only after a positive own trace", async () => {
    const barrier = createRoleCheckpointBarrier();
    await expect(
      Promise.all([
        barrier(checkpoint("director", async () => ({ events: [] }))),
        barrier(checkpoint("researcher", async () => ({ events: [] }))),
      ]),
    ).resolves.toEqual([undefined, undefined]);
  });
  it("refuses foreign events and unavailable own traces", async () => {
    for (const foreign of [
      { events: [{ type: "message.received" }] },
      { events: [] },
    ]) {
      const barrier = createRoleCheckpointBarrier();
      const a = checkpoint("director", async () => foreign);
      const b = checkpoint("researcher", async () => foreign);
      if (foreign.events.length === 0)
        a.client.sessions.attach.mockImplementation(() => ({
          snapshot: vi.fn(async () => ({ events: [] })),
        }));
      const result = await Promise.allSettled([barrier(a), barrier(b)]);
      expect(result.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    }
  });
  it("rejects unknown roles and duplicate checkpoint admission", async () => {
    const barrier = createRoleCheckpointBarrier();
    await expect(
      barrier(checkpoint("foreign", async () => ({}))),
    ).rejects.toThrow("Invalid");
    const a = checkpoint("director", async () => {
      throw new ClientError(404, "not found");
    });
    const first = barrier(a);
    await expect(barrier(a)).rejects.toThrow("duplicate");
    await Promise.all([
      first,
      barrier(
        checkpoint("researcher", async () => {
          throw new ClientError(404, "not found");
        }),
      ),
    ]);
  });
});

describe("role pair terminal evidence", () => {
  function reports() {
    return ["director", "researcher"].map((roleKey) => ({
      roleKey,
      status: "passed",
      authenticationChecked: true,
      worldMode: "role-postgres",
      effectCount: 1,
      applicationId: `app-${roleKey}`,
      sessionId: `session-${roleKey}`,
      persistentRun: { id: `session-${roleKey}`, roleKey },
      mode: roleKey === "director" ? "restart" : "control",
      restartStopOutcome: "terminated",
    }));
  }
  it("accepts matched independent restart and control records", () => {
    expect(() => assertRolePairEvidence(reports())).not.toThrow();
  });
  it("retains verified partial effects without reporting an unknown total as zero", () => {
    const [first] = reports();
    const summary = summarizeRoleOutcomes([
      { status: "fulfilled", value: first },
      { status: "rejected", reason: new Error("private failure") },
    ]);
    expect(summary).toMatchObject({
      verifiedEffectCount: 1,
      effectCount: null,
      effectCountComplete: false,
    });
    expect(summary.roles).toHaveLength(1);
    expect(JSON.stringify(summary)).not.toContain("private failure");
    expect(summarizeRoleOutcomes([])).toMatchObject({
      verifiedEffectCount: 0,
      effectCount: null,
      effectCountComplete: false,
    });
  });
  it("counts complete child evidence and refuses malformed counts", () => {
    expect(
      summarizeRoleOutcomes(
        reports().map((value) => ({ status: "fulfilled", value })),
      ),
    ).toMatchObject({
      effectCount: 2,
      verifiedEffectCount: 2,
      effectCountComplete: true,
    });
    expect(() =>
      summarizeRoleOutcomes([
        { status: "fulfilled", value: { effectCount: NaN } },
      ]),
    ).toThrow("Invalid child effect count");
  });
  it.each(["applicationId", "sessionId"])(
    "refuses missing %s even when the peer has an identity",
    (key) => {
      const pair = reports();
      Object.assign(pair[0]!, { [key]: undefined });
      if (key === "sessionId")
        Object.assign(pair[0]!.persistentRun, { id: undefined });
      expect(() => assertRolePairEvidence(pair)).toThrow("Incomplete");
    },
  );
  it.each([
    "status",
    "authenticationChecked",
    "effectCount",
    "mode",
    "persistentRun",
    "restartStopOutcome",
  ])("refuses corrupt %s", (key) => {
    const pair = reports();
    Object.assign(pair[0]!, { [key]: undefined });
    expect(() => assertRolePairEvidence(pair)).toThrow("Incomplete");
  });
});
