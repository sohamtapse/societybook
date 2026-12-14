import { cookies } from "next/headers";
import { ACCESS_COOKIE_NAME, REFRESH_COOKIE_NAME, clearAuthCookies } from "@/lib/auth/cookies";
import { verifyAccessToken, verifyRefreshToken } from "@/lib/auth/tokens";
import { revokeSession } from "@/lib/auth/sessions";
import { reportError } from "@/lib/observability";

/** Ends the current session on the server (the refresh token can no longer be used) and clears the cookies. */
export async function POST() {
  try {
    const store = await cookies();
    const refresh = store.get(REFRESH_COOKIE_NAME)?.value;
    const access = store.get(ACCESS_COOKIE_NAME)?.value;
    const payload = (refresh && (await verifyRefreshToken(refresh))) || (access && (await verifyAccessToken(access))) || null;
    if (payload) await revokeSession(payload, "logout");
  } catch (error) {
    await reportError(error, { source: "handled", label: "POST /api/auth/logout" });
  }
  await clearAuthCookies();
  return Response.json({ success: true, message: "Logged out successfully" });
}
