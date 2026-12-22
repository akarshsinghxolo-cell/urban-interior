import { beforeEach, describe, expect, test, vi } from "vitest";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));

vi.mock("@/lib/supabase/server", () => ({
  getSupabaseAdminClient: () => ({ rpc }),
}));

import { rateLimit } from "@/lib/rdash/server/ratelimit";

describe("authentication rate-limit fallback", () => {
  beforeEach(() => rpc.mockReset());

  test("keeps sign-in available when the optional database function is absent", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "Could not find the function consume_auth_rate_limit" } });
    const key = `missing-function-${crypto.randomUUID()}`;

    expect(await rateLimit(key, 2, 60)).toEqual({ ok: true });
    expect(await rateLimit(key, 2, 60)).toEqual({ ok: true });
    expect(await rateLimit(key, 2, 60)).toMatchObject({ ok: false });
  });

  test("does not hide unrelated database failures", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "08006", message: "connection failure" } });
    await expect(rateLimit(`database-error-${crypto.randomUUID()}`, 2, 60)).rejects.toThrow("Rate limit is unavailable");
  });
});
