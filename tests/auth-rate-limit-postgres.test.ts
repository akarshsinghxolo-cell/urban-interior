import { readFileSync } from "node:fs";

import { PGlite } from "@electric-sql/pglite";
import { describe, expect, test } from "vitest";

const migration = readFileSync(
  "supabase/migrations/20261219110238_auth_rate_limits.sql",
  "utf8",
);

describe("shared authentication rate limit", () => {
  test("atomically blocks attempts after the configured sliding-window limit", async () => {
    const db = new PGlite();
    await db.exec("create role anon; create role authenticated; create role service_role;");
    await db.exec(migration);

    const consume = async () => {
      const result = await db.query<{ result: { ok: boolean; retryAfterSec?: number } }>(
        "select public.consume_auth_rate_limit($1, 2, 60) as result",
        ["a".repeat(64)],
      );
      return result.rows[0].result;
    };

    expect(await consume()).toEqual({ ok: true });
    expect(await consume()).toEqual({ ok: true });
    expect(await consume()).toMatchObject({ ok: false });
  }, 15_000);

  test("does not expose the privileged function to browser roles", async () => {
    const db = new PGlite();
    await db.exec("create role anon; create role authenticated; create role service_role;");
    await db.exec(migration);

    const result = await db.query<{ allowed: boolean }>(
      "select has_function_privilege('anon', 'public.consume_auth_rate_limit(text,integer,integer)', 'execute') as allowed",
    );
    expect(result.rows[0].allowed).toBe(false);
  }, 15_000);
});
