import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import {
  safeOperatorReturnPath,
  operatorReturnHeader,
} from "../src/operator-return-path.js";
import { proxy } from "../src/proxy.js";

describe("local operator return paths", () => {
  it.each([
    "/",
    "/applications/app-1/learning?experiment=exp-1&cursor=a%2Fb",
    "/agents/researcher",
    "/approvals?state=pending",
    "/operations",
    "/admin/collections/users",
  ])("preserves %s", (path) => expect(safeOperatorReturnPath(path)).toBe(path));
  it.each([
    undefined,
    null,
    [],
    "https://external.example",
    "//external.example",
    "/\\external.example",
    "/admin/login",
    "/admin/%6cogin",
    "/admin/%256cogin",
    "/admin//login",
    "/admin/%2flogin",
    "/admin/login?redirect=%2Fadmin%2Flogin",
    "/admin/logout",
    "/admin/reset/token",
    "/unknown",
    "/applications/%0d%0aheader",
    "/applications/%5cevil",
    "/applications/a\n",
    "/applications/a b",
    "/" + "a".repeat(4096),
  ])("refuses unsafe or login-self destination %j", (path) =>
    expect(safeOperatorReturnPath(path)).toBeNull(),
  );
  it("overwrites a forged header with the real nested URL and preserves auth headers upstream only", () => {
    const request = new NextRequest(
      "https://operator.example.test/applications/app-1/learning?experiment=exp-1&cursor=a%2Fb",
      {
        headers: {
          [operatorReturnHeader]: "https://external.example",
          cookie: "payload-token=private",
        },
      },
    );
    const response = proxy(request);
    expect(
      response.headers.get(`x-middleware-request-${operatorReturnHeader}`),
    ).toBe("/applications/app-1/learning?experiment=exp-1&cursor=a%2Fb");
    expect(response.headers.get("x-middleware-request-cookie")).toBe(
      "payload-token=private",
    );
    expect(response.headers.get(operatorReturnHeader)).toBeNull();
    expect(response.headers.get("cookie")).toBeNull();
    expect(response.status).toBe(200);
  });
});
