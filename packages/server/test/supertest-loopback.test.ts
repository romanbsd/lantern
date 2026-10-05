import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
  type Server,
} from "node:http";
import type { ListenOptions } from "node:net";
import request from "supertest";
import { describe, expect, it } from "vitest";

async function listen(server: Server, options: ListenOptions) {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Expected a TCP test listener");
  return address;
}

async function close(server: Server) {
  if (!server.listening) return;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}

describe("Supertest listener address-family isolation", () => {
  it("never sends an IPv6 wildcard listener's request to an IPv4 service on the same port", async () => {
    let expectedRequests = 0;
    let decoyRequests = 0;
    const expected = createServer((_request, response) => {
      expectedRequests++;
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ owner: "expected-ipv6-app" }));
    });
    const decoy = createServer((_request, response) => {
      decoyRequests++;
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ owner: "unrelated-ipv4-app" }));
    });
    try {
      const address = await listen(expected, {
        host: "::",
        port: 0,
        ipv6Only: true,
      });
      await listen(decoy, { host: "127.0.0.1", port: address.port });
      const response = await request(expected).get("/probe");
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ owner: "expected-ipv6-app" });
      expect(expectedRequests).toBe(1);
      expect(decoyRequests).toBe(0);
    } finally {
      await Promise.all([close(expected), close(decoy)]);
    }
  });

  it.each(["0.0.0.0", "127.0.0.1", "::1"])(
    "reaches and preserves a user-owned %s listener",
    async (host) => {
      const server = createServer((_request, response) =>
        response.end("expected"),
      );
      try {
        const address = await listen(server, { host, port: 0 });
        const response = await request(server).get("/probe");
        expect(response.status).toBe(200);
        expect(response.text).toBe("expected");
        expect(server.listening).toBe(true);
        expect(server.address()).toEqual(address);
      } finally {
        await close(server);
      }
    },
  );

  it("starts, reaches and closes its own ephemeral function listener", async () => {
    let handled = 0;
    const test = request(
      (_request: IncomingMessage, response: ServerResponse) => {
        handled++;
        response.end("expected");
      },
    ).get("/probe");
    const response = await test;
    expect(response.status).toBe(200);
    expect(response.text).toBe("expected");
    expect(handled).toBe(1);
    expect((test.app as Server).listening).toBe(false);
  });
});
