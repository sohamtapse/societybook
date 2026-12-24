import { clientIp } from "@/lib/auth/throttle";
import { NextRequest } from "next/server";
import { z } from "zod";
import { eq, and, sql } from "drizzle-orm";
import { db } from "@/db";
import { users, userSocietyRoles } from "@/db/schema";
import { requireSocietyStaff, AuthorizationError, AuthenticationError } from "@/lib/auth/context";
import { assertCanResetPassword } from "@/lib/auth/staff-guard";
import { hashPassword } from "@/lib/auth/password";
import { generateSecureTemporaryPassword } from "@/lib/services/provisioning";
import { logSocietyAction } from "@/lib/audit";

const resetStaffPasswordSchema = z.object({
  newPassword: z
    .string()
    .transform((v) => v.trim())
    .optional()
    .nullable()
    .refine((v) => !v || v.length >= 6, {
      message: "New password must be at least 6 characters if specified",
    }),
});

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> }
) {
  const ipAddress = clientIp(request.headers);

  try {
    const staff = await requireSocietyStaff(undefined, "staff.manage");
    const { userId } = await params;

    const body = await request.json().catch(() => ({}));
    const parsed = resetStaffPasswordSchema.safeParse(body);

    if (!parsed.success) {
      return Response.json(
        {
          error: parsed.error.issues[0]?.message || "Validation failed",
          details: parsed.error.format(),
        },
        { status: 400 }
      );
    }

    // Verify target user belongs to this society's staff
    const [membership] = await db
      .select({
        userId: users.id,
        email: users.email,
        fullName: users.fullName,
      })
      .from(userSocietyRoles)
      .innerJoin(users, eq(users.id, userSocietyRoles.userId))
      .where(
        and(
          eq(userSocietyRoles.userId, userId),
          eq(userSocietyRoles.societyId, staff.societyId)
        )
      )
      .limit(1);

    if (!membership) {
      return Response.json(
        { error: "Staff user not found in your society" },
        { status: 404 }
      );
    }

    await assertCanResetPassword(staff, membership.userId);

    const passwordToSet =
      parsed.data.newPassword && parsed.data.newPassword.length > 0
        ? parsed.data.newPassword
        : generateSecureTemporaryPassword(12);

    const passwordHash = await hashPassword(passwordToSet);

    const [updatedUser] = await db
      .update(users)
      .set({
        passwordHash,
        credentialVersion: sql`${users.credentialVersion} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(users.id, membership.userId))
      .returning({
        id: users.id,
        email: users.email,
        fullName: users.fullName,
        credentialVersion: users.credentialVersion,
      });

    await logSocietyAction({
      societyId: staff.societyId,
      actorType: "staff",
      actorId: staff.id,
      action: "staff.reset_password",
      entityType: "users",
      entityId: updatedUser.id,
      metadata: {
        staffEmail: updatedUser.email,
        mode: parsed.data.newPassword ? "custom" : "auto_generated",
        newCredentialVersion: updatedUser.credentialVersion,
      },
      ipAddress,
    });

    return Response.json({
      success: true,
      user: {
        id: updatedUser.id,
        fullName: updatedUser.fullName,
        email: updatedUser.email,
      },
      temporaryPassword: passwordToSet,
      message: "Staff password reset successful. Previous sessions have been revoked.",
    });
  } catch (error) {
    if (error instanceof AuthenticationError) {
      return Response.json({ error: error.message }, { status: 401 });
    }
    if (error instanceof AuthorizationError) {
      return Response.json({ error: error.message }, { status: 403 });
    }
    console.error("POST /api/admin/staff/[userId]/reset-password error:", error);
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}
