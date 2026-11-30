import { describe, expect, test } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "../middleware";
import {
  encodeWorkspaceReturnTo,
  WORKSPACE_RETURN_COOKIE,
} from "../src/lib/rdash/workspace-auth-return";

const origin = "https://urban-castle.vercel.app";

describe("workspace auth middleware", () => {
  test("captures an unauthenticated workspace destination before sign-in", () => {
    const response = middleware(new NextRequest(`${origin}/workspace/customers?tab=history`));
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${origin}/signin`);
    const cookie = response.headers.get("set-cookie") || "";
    expect(cookie).toContain(`${WORKSPACE_RETURN_COOKIE}=`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie.toLowerCase()).toContain("samesite=lax");
    expect(cookie).toContain("Max-Age=600");
  });

  test("preserves API authentication failures as JSON 401 responses", async () => {
    const response = middleware(new NextRequest(`${origin}/api/workspace`));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Authentication is required." });
    expect(response.headers.get("location")).toBeNull();
  });

  test("restores and consumes a validated destination before the default entry", () => {
    const returnTo = encodeWorkspaceReturnTo("/workspace/field/gps?staff=staff-1");
    const request = new NextRequest(`${origin}/`, {
      headers: {
        cookie: `uc_session=session-token; ${WORKSPACE_RETURN_COOKIE}=${returnTo}`,
      },
    });
    const response = middleware(request);
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${origin}/workspace/field/gps?staff=staff-1`);
    const cookie = response.headers.get("set-cookie") || "";
    expect(cookie).toContain(`${WORKSPACE_RETURN_COOKIE}=`);
    expect(cookie).toContain("Max-Age=0");
  });

  test("sends an authenticated root request to routed Customer Desk", () => {
    const request = new NextRequest(`${origin}/`, {
      headers: { cookie: "uc_session=session-token" },
    });
    const response = middleware(request);
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${origin}/workspace/customers`);
  });

  test("ignores an external cookie value and uses the safe default entry", () => {
    const request = new NextRequest(`${origin}/`, {
      headers: {
        cookie: `uc_session=session-token; ${WORKSPACE_RETURN_COOKIE}=${encodeURIComponent("https://example.com")}`,
      },
    });
    const response = middleware(request);
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${origin}/workspace/customers`);
    const cookie = response.headers.get("set-cookie") || "";
    expect(cookie).toContain("Max-Age=0");
  });

  test("keeps the OAuth home and legal pages public without storing a return path", () => {
    const response = middleware(new NextRequest(`${origin}/`));
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toBeNull();

    for (const path of ["/privacy", "/tos"]) {
      const legalResponse = middleware(new NextRequest(`${origin}${path}`));
      expect(legalResponse.status).toBe(200);
      expect(legalResponse.headers.get("location")).toBeNull();
    }
  });

  test("protects the embedded Work Register with the Urban Castle session", () => {
    for (const path of ["/Task", "/Task/", "/Task/index.html", "/Task/app.js"]) {
      const response = middleware(new NextRequest(`${origin}${path}`));
      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toContain("/signin");
    }
  });
});
