import { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { flatPortalAccounts, flats, societies } from "@/db/schema";
import { verifyPassword } from "@/lib/auth/password";
import { setAuthCookies } from "@/lib/auth/cookies";
import { startSession } from "@/lib/auth/sessions";
import {
  burnPasswordCheck,
  checkLoginThrottle,
  clientIp,
  recordLoginAttempt,
  throttledResponse,
} from "@/lib/auth/throttle";
import { reportError } from "@/lib/observability";

const residentLoginSchema = z.object({
  username: z.string().min(3).max(128),
  password: z.string().min(1).max(255),
});

export async function POST(request: NextRequest) {
  const ipAddress = clientIp(request.headers);
  const userAgent = request.headers.get("user-agent");

  try {
    const body = await request.json();
    const parsed = residentLoginSchema.safeParse(body);

    if (!parsed.success) {
      return Response.json(
        { error: "Validation failed", details: parsed.error.format() },
        { status: 400 }
      );
    }

    const { username, password } = parsed.data;
    const normalizedUsername = username.trim().toUpperCase();
    const fail = (failureReason: string) =>
      recordLoginAttempt({ accountType: "resident", identifier: normalizedUsername, ip: ipAddress, succeeded: false, failureReason });

    // Brute-force protection: checked before the password.
    const throttle = await checkLoginThrottle("resident", normalizedUsername, ipAddress);
    if (throttle.blocked) {
      await fail("throttled");
      return throttledResponse(throttle);
    }

    // 1. Query flat portal account joined with flat and society
    const [record] = await db
      .select({
        accountId: flatPortalAccounts.id,
        societyId: flatPortalAccounts.societyId,
        flatId: flatPortalAccounts.flatId,
        username: flatPortalAccounts.username,
        passwordHash: flatPortalAccounts.passwordHash,
        status: flatPortalAccounts.status,
        credentialVersion: flatPortalAccounts.credentialVersion,
        flatNumber: flats.flatNumber,
        societyName: societies.name,
        societyCode: societies.code,
        societyStatus: societies.status,
      })
      .from(flatPortalAccounts)
      .innerJoin(flats, eq(flats.id, flatPortalAccounts.flatId))
      .innerJoin(societies, eq(societies.id, flatPortalAccounts.societyId))
      .where(eq(flatPortalAccounts.username, normalizedUsername))
      .limit(1);

    if (!record) {
      await burnPasswordCheck(password);
      await fail("account_not_found");
      return Response.json({ error: "Invalid username or password" }, { status: 401 });
    }

    // 2. Verify password with Argon2id (before revealing anything about the account)
    const passwordValid = await verifyPassword(record.passwordHash, password);
    if (!passwordValid) {
      await fail("invalid_password");
      return Response.json({ error: "Invalid username or password" }, { status: 401 });
    }

    // 3. Check society status
    if (record.societyStatus !== "active") {
      await fail("society_inactive");
      return Response.json(
        { error: `Society is currently ${record.societyStatus}. Access disabled.` },
        { status: 403 }
      );
    }

    // 4. Check portal account status
    if (record.status !== "active") {
      await fail("account_disabled");
      return Response.json(
        { error: "Resident portal account has been disabled by society admin" },
        { status: 403 }
      );
    }

    // 5. Session (stored as a hash of the refresh token) and tokens carrying its id
    const { accessToken, refreshToken } = await startSession(
      {
        sub: record.accountId,
        accountType: "resident",
        societyId: record.societyId,
        flatId: record.flatId,
        credentialVersion: record.credentialVersion,
      },
      { ipAddress, userAgent }
    );

    await db
      .update(flatPortalAccounts)
      .set({ lastLoginAt: new Date() })
      .where(eq(flatPortalAccounts.id, record.accountId));

    // 6. Log successful attempt
    await recordLoginAttempt({ accountType: "resident", identifier: normalizedUsername, ip: ipAddress, succeeded: true });

    // 7. Set HttpOnly secure cookies
    await setAuthCookies(accessToken, refreshToken);

    return Response.json({
      success: true,
      resident: {
        username: record.username,
        flatNumber: record.flatNumber,
        societyName: record.societyName,
        societyCode: record.societyCode,
      },
    });
  } catch (error) {
    if (error instanceof SyntaxError) return Response.json({ error: "Invalid JSON body" }, { status: 400 });
    await reportError(error, { source: "handled", label: "POST /api/auth/resident-login" });
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}
