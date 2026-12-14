import { NextRequest } from "next/server";
import { z } from "zod";
import { eq, and } from "drizzle-orm";
import { db } from "@/db";
import { platformUsers, users, userSocietyRoles, societyRoles, societies } from "@/db/schema";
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
import { logPlatformAction, logSocietyAction } from "@/lib/audit";
import { reportError } from "@/lib/observability";

const loginSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(1).max(255),
  accountType: z.enum(["platform", "staff"]).default("staff"),
  societyId: z.string().uuid().optional(), // Needed if staff belongs to multiple societies
});

const INVALID = () => Response.json({ error: "Invalid email or password" }, { status: 401 });

export async function POST(request: NextRequest) {
  const ip = clientIp(request.headers);
  const userAgent = request.headers.get("user-agent");
  try {
    const body = await request.json();
    const parsed = loginSchema.safeParse(body);

    if (!parsed.success) {
      return Response.json(
        { error: "Invalid input", details: parsed.error.format() },
        { status: 400 }
      );
    }

    const { password, accountType, societyId } = parsed.data;
    const email = parsed.data.email.toLowerCase().trim();

    // Brute-force protection: checked before the password, so guesses while blocked gain nothing.
    const throttle = await checkLoginThrottle(accountType, email, ip);
    if (throttle.blocked) {
      await recordLoginAttempt({ accountType, identifier: email, ip, succeeded: false, failureReason: "throttled" });
      return throttledResponse(throttle);
    }
    const fail = async (reason: string) => {
      await recordLoginAttempt({ accountType, identifier: email, ip, succeeded: false, failureReason: reason });
    };

    if (accountType === "platform") {
      const [user] = await db
        .select()
        .from(platformUsers)
        .where(eq(platformUsers.email, email))
        .limit(1);

      if (!user) {
        await burnPasswordCheck(password);
        await fail("account_not_found");
        return INVALID();
      }

      const isValid = await verifyPassword(user.passwordHash, password);
      if (!isValid) {
        await fail("invalid_password");
        return INVALID();
      }
      // Status is checked only after the password, so it cannot be probed without the password.
      if (user.status !== "active") {
        await fail("account_inactive");
        return Response.json({ error: "Platform account is inactive" }, { status: 403 });
      }

      // Update lastLoginAt
      await db
        .update(platformUsers)
        .set({ lastLoginAt: new Date() })
        .where(eq(platformUsers.id, user.id));

      const { accessToken, refreshToken } = await startSession(
        {
          sub: user.id,
          accountType: "platform",
          email: user.email,
          credentialVersion: user.credentialVersion,
        },
        { ipAddress: ip, userAgent }
      );
      await setAuthCookies(accessToken, refreshToken);
      await recordLoginAttempt({ accountType, identifier: email, ip, succeeded: true });
      await logPlatformAction({
        platformUserId: user.id,
        action: "platform.login",
        entityType: "platform_users",
        entityId: user.id,
        ipAddress: ip,
      });

      return Response.json({
        success: true,
        user: {
          id: user.id,
          email: user.email,
          fullName: user.fullName,
          accountType: "platform",
        },
      });
    }

    // Staff Login
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    if (!user) {
      await burnPasswordCheck(password);
      await fail("account_not_found");
      return INVALID();
    }

    const isValid = await verifyPassword(user.passwordHash, password);
    if (!isValid) {
      await fail("invalid_password");
      return INVALID();
    }

    if (user.status !== "active") {
      await fail("account_inactive");
      return Response.json({ error: "User account is suspended or disabled" }, { status: 403 });
    }

    // Find user's societies and verify society status
    const userSocieties = await db
      .select({
        societyId: userSocietyRoles.societyId,
        societyName: societies.name,
        societyStatus: societies.status,
        roleId: userSocietyRoles.roleId,
        roleName: societyRoles.name,
      })
      .from(userSocietyRoles)
      .innerJoin(societyRoles, eq(societyRoles.id, userSocietyRoles.roleId))
      .innerJoin(societies, eq(societies.id, userSocietyRoles.societyId))
      .where(and(eq(userSocietyRoles.userId, user.id), eq(userSocietyRoles.isActive, true)));

    if (userSocieties.length === 0) {
      await fail("no_membership");
      return Response.json(
        { error: "No active society membership found for this user" },
        { status: 403 }
      );
    }

    const activeSociety = societyId
      ? userSocieties.find((s) => s.societyId === societyId)
      : userSocieties[0];

    if (!activeSociety) {
      await fail("not_a_member");
      return Response.json(
        {
          error: "User is not a member of the specified society",
          availableSocieties: userSocieties.map((s) => s.societyId),
        },
        { status: 403 }
      );
    }

    // Check if society is active
    if (activeSociety.societyStatus !== "active") {
      await fail("society_inactive");
      return Response.json(
        { error: `This society is currently ${activeSociety.societyStatus}. Access is disabled.` },
        { status: 403 }
      );
    }

    await db
      .update(users)
      .set({ lastLoginAt: new Date() })
      .where(eq(users.id, user.id));

    const { accessToken, refreshToken } = await startSession(
      {
        sub: user.id,
        accountType: "staff",
        email: user.email,
        societyId: activeSociety.societyId,
        credentialVersion: user.credentialVersion,
      },
      { ipAddress: ip, userAgent }
    );

    await setAuthCookies(accessToken, refreshToken);
    await recordLoginAttempt({ accountType, identifier: email, ip, succeeded: true });
    await logSocietyAction({
      societyId: activeSociety.societyId,
      actorType: "staff",
      actorId: user.id,
      action: "staff.login",
      entityType: "users",
      entityId: user.id,
      ipAddress: ip,
    });

    return Response.json({
      success: true,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        societyId: activeSociety.societyId,
        accountType: "staff",
      },
    });
  } catch (error) {
    if (error instanceof SyntaxError) return Response.json({ error: "Invalid JSON body" }, { status: 400 });
    await reportError(error, { source: "handled", label: "POST /api/auth/login" });
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}
