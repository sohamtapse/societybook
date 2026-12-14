import { cookies } from "next/headers";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { platformUsers, users, flatPortalAccounts } from "@/db/schema";
import { verifyRefreshToken } from "@/lib/auth/tokens";
import { setAuthCookies, clearAuthCookies, REFRESH_COOKIE_NAME } from "@/lib/auth/cookies";
import { revokeSession, rotateSession } from "@/lib/auth/sessions";
import { reportError } from "@/lib/observability";

/**
 * Rotates the refresh token of the current session. The old token stops working (replaying it
 * revokes the session), a revoked / expired session or a changed password ends the session.
 */
export async function POST() {
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get(REFRESH_COOKIE_NAME)?.value;

    if (!token) {
      return Response.json({ error: "Missing refresh token" }, { status: 401 });
    }

    const payload = await verifyRefreshToken(token);
    if (!payload) {
      await clearAuthCookies();
      return Response.json({ error: "Invalid or expired refresh token" }, { status: 401 });
    }

    // The account itself must still be active; its credential version is the live one.
    let account: { status: string; credentialVersion: number } | undefined;
    if (payload.accountType === "platform") {
      [account] = await db
        .select({ status: platformUsers.status, credentialVersion: platformUsers.credentialVersion })
        .from(platformUsers)
        .where(eq(platformUsers.id, payload.sub))
        .limit(1);
    } else if (payload.accountType === "staff") {
      [account] = await db
        .select({ status: users.status, credentialVersion: users.credentialVersion })
        .from(users)
        .where(eq(users.id, payload.sub))
        .limit(1);
    } else if (payload.accountType === "resident") {
      [account] = await db
        .select({ status: flatPortalAccounts.status, credentialVersion: flatPortalAccounts.credentialVersion })
        .from(flatPortalAccounts)
        .where(eq(flatPortalAccounts.id, payload.sub))
        .limit(1);
    }

    if (!account || account.status !== "active" || account.credentialVersion !== payload.credentialVersion) {
      await revokeSession(payload, account && account.status === "active" ? "credentials_changed" : "account_inactive");
      await clearAuthCookies();
      return Response.json({ error: "Session revoked or account inactive" }, { status: 403 });
    }

    // Tokens issued before sessions were tracked carry no session id: sign in again.
    const result = await rotateSession(payload, token, account.credentialVersion);
    if (!result.ok) {
      await clearAuthCookies();
      return Response.json(
        {
          error:
            result.reason === "token_reuse"
              ? "This sign-in was ended for your security. Please sign in again."
              : "Your session has ended. Please sign in again.",
          code: result.reason === "token_reuse" ? "SESSION_REUSE" : "SESSION_ENDED",
        },
        { status: 401 }
      );
    }

    await setAuthCookies(result.accessToken, result.refreshToken);
    return Response.json({ success: true });
  } catch (error) {
    await reportError(error, { source: "handled", label: "POST /api/auth/refresh" });
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}
