import { NextRequest, NextResponse } from "next/server";
import {
  AuthAccessError,
  authenticateCredentialsWithSession,
  refreshTokenCookie,
  sessionCookie,
  signSession,
} from "@/lib/rdash/server/auth";
import { clientIp, rateLimit } from "@/lib/rdash/server/ratelimit";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json() as { email?: string; password?: string };
    const email = (body.email || "").trim().toLowerCase();

    // Rate limit: 5 login attempts per email per 15 minutes.
    if (email) {
      const [accountLimit, addressLimit] = await Promise.all([
        rateLimit(`login:account:${email}`, 5, 15 * 60),
        rateLimit(`login:address:${clientIp(request)}`, 30, 15 * 60),
      ]);
      const blocked = !accountLimit.ok ? accountLimit : !addressLimit.ok ? addressLimit : null;
      if (blocked) {
        return NextResponse.json(
          { error: "Too many sign-in attempts. Please try again later." },
          { status: 429, headers: { "Retry-After": String(blocked.retryAfterSec) } },
        );
      }
    }

    const renewable = await authenticateCredentialsWithSession(email, body.password || "");
    if (!renewable) return NextResponse.json({ error: "Invalid email or password." }, { status: 401 });

    const token = signSession(renewable.user);
    const response = NextResponse.json({
      user: {
        name: renewable.user.name,
        email: renewable.user.email,
        role: renewable.user.role,
        staffId: renewable.user.staffId,
      },
      token,
    }, { headers: { "Cache-Control": "no-store" } });
    response.cookies.set(sessionCookie(token));
    // The static Owner login has no Supabase session, so it intentionally has
    // no rotating refresh cookie. The refresh route handles only that explicit
    // Owner case; canonical Staff users renew through Supabase Auth.
    if (renewable.refreshToken) {
      response.cookies.set(refreshTokenCookie(renewable.refreshToken));
    }
    return response;
  } catch (error) {
    if (error instanceof AuthAccessError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    return NextResponse.json({ error: error instanceof Error ? error.message : "Sign-in failed." }, { status: 500 });
  }
}
