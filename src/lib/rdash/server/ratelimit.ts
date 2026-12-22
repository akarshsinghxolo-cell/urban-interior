import { createHash } from "node:crypto";

import { getSupabaseAdminClient } from "@/lib/supabase/server";

export type RateLimitResult = { ok: true } | { ok: false; retryAfterSec: number };

type Bucket = { timestamps: number[] };
const fallbackStore = new Map<string, Bucket>();

function localRateLimit(key: string, maxAttempts: number, windowSec: number): RateLimitResult {
  const now = Date.now();
  const windowStart = now - windowSec * 1000;
  const timestamps = (fallbackStore.get(key)?.timestamps || []).filter((at) => at > windowStart);
  if (timestamps.length >= maxAttempts) {
    return {
      ok: false,
      retryAfterSec: Math.max(1, Math.ceil((timestamps[0] + windowSec * 1000 - now) / 1000)),
    };
  }
  fallbackStore.set(key, { timestamps: [...timestamps, now] });
  return { ok: true };
}

function isMissingRateLimitFunction(error: { code?: string; message?: string }): boolean {
  return error.code === "PGRST202"
    || error.code === "42883"
    || /consume_auth_rate_limit.*(?:not find|not found|does not exist)/i.test(error.message || "");
}

/** Consume one attempt from a shared, atomic Postgres sliding window. */
export async function rateLimit(
  key: string,
  maxAttempts: number,
  windowSec: number,
): Promise<RateLimitResult> {
  const keyHash = createHash("sha256").update(key).digest("hex");
  const { data, error } = await getSupabaseAdminClient().rpc("consume_auth_rate_limit", {
    p_key_hash: keyHash,
    p_max_attempts: maxAttempts,
    p_window_seconds: windowSec,
  });
  if (error && isMissingRateLimitFunction(error)) return localRateLimit(keyHash, maxAttempts, windowSec);
  if (error) throw new Error(`Rate limit is unavailable: ${error.message}`);
  if (!data || typeof data.ok !== "boolean") throw new Error("Rate limit returned an invalid response.");
  if (data.ok) return { ok: true };
  return { ok: false, retryAfterSec: Math.max(1, Number(data.retryAfterSec) || 1) };
}

/** Extract the client address supplied by the trusted deployment proxy. */
export function clientIp(request: { headers: Headers }): string {
  return (
    request.headers.get("x-vercel-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip") ||
    "unknown"
  );
}
