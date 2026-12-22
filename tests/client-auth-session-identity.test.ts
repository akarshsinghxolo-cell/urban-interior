import { describe, expect, test } from "vitest";

import { decodeSessionIdentity } from "@/lib/rdash/client-auth";

function token(payload: Record<string, unknown>) {
  return `${Buffer.from(JSON.stringify(payload)).toString("base64url")}.not-a-payload`;
}

describe("client session cache identity", () => {
  test("derives identity from the signed payload rather than the signature", () => {
    const first = decodeSessionIdentity(token({ email: "first@example.com" }));
    const second = decodeSessionIdentity(token({ email: "second@example.com" }));

    expect(first).toMatch(/^user:/);
    expect(second).toMatch(/^user:/);
    expect(first).not.toBe(second);
  });

  test("keeps refreshed tokens for the same account in the same cache scope", () => {
    expect(decodeSessionIdentity(token({ email: "Owner@Example.com", exp: 1 })))
      .toBe(decodeSessionIdentity(token({ email: "owner@example.com", exp: 2 })));
  });
});
