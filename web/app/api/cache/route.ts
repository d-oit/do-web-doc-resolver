import { NextRequest, NextResponse } from "next/server";
import { stats, clearSession } from "@/lib/cache";
import { SESSION_COOKIE, applySessionCookie, resolveSession, verifySessionToken } from "@/lib/session";

/**
 * Resolution cache entries are owned by the verified session that wrote them.
 * DELETE clears only the caller's entries, so one session cannot clear another
 * session's cached resolutions. A verified, server-signed session is required
 * (see lib/session) — not mere cookie presence.
 */
export async function GET() {
  return NextResponse.json(stats());
}

export async function DELETE(request: NextRequest) {
  const verified = verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value);
  if (!verified) {
    return NextResponse.json(
      { error: "Verified session required to clear cache" },
      { status: 401 }
    );
  }

  const session = resolveSession(request);
  clearSession(session.sessionId);
  return applySessionCookie(NextResponse.json({ ok: true }), session);
}
