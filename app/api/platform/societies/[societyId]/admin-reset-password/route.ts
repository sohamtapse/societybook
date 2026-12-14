import { clientIp } from "@/lib/auth/throttle";
import { NextRequest } from "next/server";
import { z } from "zod";
import { eq, and, sql } from "drizzle-orm";
import { db } from "@/db";
import { societies, users, userSocietyRoles, societyRoles } from "@/db/schema";
import { requirePlatformAdmin, AuthorizationError, AuthenticationError } from "@/lib/auth/context";
import { hashPassword } from "@/lib/auth/password";
import { generateSecureTemporaryPassword } from "@/lib/services/provisioning";
import { logPlatformAction } from "@/lib/audit";

const resetAdminPasswordSchema = z.object({
  userId: z.string().uuid().optional(),
  newPassword: z
    .string()
    .transform((v) => v.trim())
    .optional()
    .nullable()
    .refine((v) => !v || v.length >= 6, {
      message: "New password must be at least 6 characters if specified",
    }),
});

async function getSocietyAdmins(societyId: string) {
  return db
    .select({
      id: users.id,
      fullName: users.fullName,
      email: users.email,
      phone: users.phone,
      status: users.status,
      roleName: societyRoles.name,
    })
    .from(userSocietyRoles)
    .innerJoin(users, eq(users.id, userSocietyRoles.userId))
    .innerJoin(
      societyRoles,
      and(
        eq(societyRoles.id, userSocietyRoles.roleId),
        eq(societyRoles.societyId, userSocietyRoles.societyId)
      )
    )
    .where(
      and(
        eq(userSocietyRoles.societyId, societyId),
        eq(userSocietyRoles.isActive, true),
        eq(societyRoles.isSystemAdmin, true)
      )
    );
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ societyId: string }> }
) {
  try {
    await requirePlatformAdmin();
    const { societyId } = await params;

    const [soc] = await db
      .select({ id: societies.id, name: societies.name, code: societies.code })
      .from(societies)
      .where(eq(societies.id, societyId))
      .limit(1);

    if (!soc) {
      return Response.json({ error: "Society not found" }, { status: 404 });
    }

    const admins = await getSocietyAdmins(societyId);
    return Response.json({ society: soc, admins });
  } catch (error) {
    if (error instanceof AuthenticationError) {
      return Response.json({ error: error.message }, { status: 401 });
    }
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: 403 });
    }
    console.error("GET /api/platform/societies/[societyId]/admin-reset-password error:", error);
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ societyId: string }> }
) {
  const ipAddress = clientIp(request.headers);

  try {
    const platformAdmin = await requirePlatformAdmin();
    const { societyId } = await params;
    const body = await request.json().catch(() => ({}));
    const parsed = resetAdminPasswordSchema.safeParse(body);

    if (!parsed.success) {
      return Response.json(
        {
          error: parsed.error.issues[0]?.message || "Validation failed",
          details: parsed.error.format(),
        },
        { status: 400 }
      );
    }

    const [soc] = await db
      .select({ id: societies.id, name: societies.name, code: societies.code })
      .from(societies)
      .where(eq(societies.id, societyId))
      .limit(1);

    if (!soc) {
      return Response.json({ error: "Society not found" }, { status: 404 });
    }

    const admins = await getSocietyAdmins(societyId);
    if (admins.length === 0) {
      return Response.json(
        { error: "No active Society Admin account found for this society" },
        { status: 404 }
      );
    }

    const targetAdmin = parsed.data.userId
      ? admins.find((a) => a.id === parsed.data.userId)
      : admins[0];

    if (!targetAdmin) {
      return Response.json(
        { error: "Selected admin user does not belong to this society" },
        { status: 404 }
      );
    }

    const passwordToSet =
      parsed.data.newPassword && parsed.data.newPassword.length > 0
        ? parsed.data.newPassword
        : generateSecureTemporaryPassword();

    const passwordHash = await hashPassword(passwordToSet);

    const [updatedUser] = await db
      .update(users)
      .set({
        passwordHash,
        credentialVersion: sql`${users.credentialVersion} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(users.id, targetAdmin.id))
      .returning({
        id: users.id,
        email: users.email,
        fullName: users.fullName,
        credentialVersion: users.credentialVersion,
      });

    await logPlatformAction({
      platformUserId: platformAdmin.id,
      action: "society.admin_password_reset",
      entityType: "users",
      entityId: targetAdmin.id,
      metadata: {
        societyId: soc.id,
        societyCode: soc.code,
        adminEmail: targetAdmin.email,
        mode: parsed.data.newPassword ? "custom" : "auto_generated",
        newCredentialVersion: updatedUser.credentialVersion,
      },
      ipAddress,
    });

    return Response.json({
      success: true,
      society: soc,
      admin: {
        id: updatedUser.id,
        fullName: updatedUser.fullName,
        email: updatedUser.email,
      },
      temporaryPassword: passwordToSet,
      message: "Society Admin password updated and previous sessions revoked.",
    });
  } catch (error) {
    if (error instanceof AuthenticationError) {
      return Response.json({ error: error.message }, { status: 401 });
    }
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: 403 });
    }
    console.error("POST /api/platform/societies/[societyId]/admin-reset-password error:", error);
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}
