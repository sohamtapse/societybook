import { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import {
  societies,
  plans,
  societyLimits,
  subscriptions,
  users,
  userSocietyRoles,
  societyRoles,
} from "@/db/schema";
import { requirePlatformAdmin, AuthorizationError, AuthenticationError } from "@/lib/auth/context";
import { hashPassword } from "@/lib/auth/password";
import { generateSecureTemporaryPassword } from "@/lib/services/provisioning";
import { logPlatformAction } from "@/lib/audit";

const createSocietySchema = z.object({
  code: z
    .string()
    .min(3)
    .max(32)
    .regex(/^[A-Z0-9_-]+$/, "Code must contain only uppercase alphanumeric, dashes, or underscores"),
  name: z.string().min(2).max(255),
  registrationNumber: z.string().optional(),
  addressLine1: z.string().optional(),
  addressLine2: z.string().optional(),
  city: z.string().optional(),
  state: z.string().default("Maharashtra"),
  pincode: z.string().max(16).optional(),
  contactEmail: z.string().email().optional(),
  contactPhone: z.string().optional(),
  planId: z.string().uuid(),
  customMaxFlats: z.number().int().positive().optional(),
  customMaxUsers: z.number().int().positive().optional(),
  // Initial Society Admin Profile (Optional)
  adminFullName: z
    .string()
    .transform((v) => v.trim())
    .optional()
    .refine((v) => !v || v.length >= 2, {
      message: "Admin full name must be at least 2 characters",
    }),
  adminEmail: z
    .string()
    .transform((v) => v.toLowerCase().trim())
    .optional()
    .refine((v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), {
      message: "Invalid admin email address",
    }),
  adminPhone: z
    .string()
    .transform((v) => v.trim())
    .optional()
    .nullable(),
  adminPassword: z
    .string()
    .transform((v) => v.trim())
    .optional()
    .nullable()
    .refine((v) => !v || v.length >= 6, {
      message: "Admin password must be at least 6 characters if specified",
    }),
});

export async function GET() {
  try {
    await requirePlatformAdmin();

    const list = await db
      .select({
        id: societies.id,
        code: societies.code,
        name: societies.name,
        registrationNumber: societies.registrationNumber,
        city: societies.city,
        state: societies.state,
        status: societies.status,
        createdAt: societies.createdAt,
        maxFlats: societyLimits.maxFlats,
        maxUsers: societyLimits.maxUsers,
      })
      .from(societies)
      .leftJoin(societyLimits, eq(societyLimits.societyId, societies.id));

    return Response.json({ societies: list });
  } catch (error) {
    if (error instanceof AuthenticationError) return Response.json({ error: error.message }, { status: 401 });
    if (error instanceof AuthorizationError) return Response.json({ error: error.message }, { status: 403 });
    console.error("GET /api/platform/societies error:", error);
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const admin = await requirePlatformAdmin();
    const body = await request.json();
    const parsed = createSocietySchema.safeParse(body);

    if (!parsed.success) {
      return Response.json(
        { error: "Validation failed", details: parsed.error.format() },
        { status: 400 }
      );
    }

    const data = parsed.data;

    // Check unique society code
    const [existing] = await db
      .select({ id: societies.id })
      .from(societies)
      .where(eq(societies.code, data.code))
      .limit(1);

    if (existing) {
      return Response.json({ error: `Society code "${data.code}" already exists` }, { status: 409 });
    }

    // Check initial admin validation
    if ((data.adminEmail && !data.adminFullName) || (data.adminFullName && !data.adminEmail)) {
      return Response.json(
        { error: "Both Admin Full Name and Admin Email are required to configure the initial society administrator" },
        { status: 400 }
      );
    }

    // Verify chosen plan
    const [plan] = await db
      .select()
      .from(plans)
      .where(eq(plans.id, data.planId))
      .limit(1);

    if (!plan) {
      return Response.json({ error: "Selected plan does not exist" }, { status: 400 });
    }

    const maxFlats = data.customMaxFlats ?? plan.maxFlatsDefault;
    const maxUsers = data.customMaxUsers ?? plan.maxUsersDefault;

    // Create Society, Limits, Subscription, Roles, and optional Initial Admin atomically
    const result = await db.transaction(async (tx) => {
      const [newSociety] = await tx
        .insert(societies)
        .values({
          code: data.code,
          name: data.name,
          registrationNumber: data.registrationNumber,
          addressLine1: data.addressLine1,
          addressLine2: data.addressLine2,
          city: data.city,
          state: data.state,
          pincode: data.pincode,
          contactEmail: data.contactEmail,
          contactPhone: data.contactPhone,
        })
        .returning();

      await tx.insert(societyLimits).values({
        societyId: newSociety.id,
        maxFlats,
        maxUsers,
        updatedByPlatformUserId: admin.id,
      });

      const startsAt = new Date();
      const expiresAt = new Date();
      expiresAt.setMonth(expiresAt.getMonth() + (plan.billingCycle === "annual" ? 12 : 1));

      await tx.insert(subscriptions).values({
        societyId: newSociety.id,
        planId: plan.id,
        status: "active",
        startsAt,
        expiresAt,
      });

      // Seed standard Maharashtra society roles
      const standardRoles = [
        { name: "Society Admin", description: "Full society administrative privileges", isSystemAdmin: true },
        { name: "Chairman", description: "Managing committee chairman with approval authorities", isSystemAdmin: false },
        { name: "Secretary", description: "Society secretary managing operations and communications", isSystemAdmin: false },
        { name: "Treasurer", description: "Managing financial records and accounting approvals", isSystemAdmin: false },
        { name: "Accountant", description: "Day-to-day bookkeeper and invoice clerk", isSystemAdmin: false },
        { name: "Committee Member", description: "Managing committee member with review rights", isSystemAdmin: false },
      ];

      const insertedRoles = await tx
        .insert(societyRoles)
        .values(standardRoles.map((r) => ({ ...r, societyId: newSociety.id })))
        .returning();

      const adminRole = insertedRoles.find((r) => r.name === "Society Admin") || insertedRoles[0];

      // Optionally provision Initial Society Admin
      let adminUserRecord: typeof users.$inferSelect | null = null;
      let initialPassword: string | null = null;

      if (data.adminEmail && data.adminFullName) {
        const [existingUser] = await tx
          .select()
          .from(users)
          .where(eq(users.email, data.adminEmail))
          .limit(1);

        if (!existingUser) {
          const rawPassword = data.adminPassword?.trim();
          initialPassword = rawPassword && rawPassword.length >= 6
            ? rawPassword
            : generateSecureTemporaryPassword(12);

          const passwordHash = await hashPassword(initialPassword);

          const [createdUser] = await tx
            .insert(users)
            .values({
              email: data.adminEmail,
              fullName: data.adminFullName.trim(),
              phone: data.adminPhone?.trim() || null,
              passwordHash,
              status: "active",
            })
            .returning();

          adminUserRecord = createdUser;
        } else {
          adminUserRecord = existingUser;
          if (data.adminPassword?.trim() && data.adminPassword.trim().length >= 6) {
            const rawPassword = data.adminPassword.trim();
            const passwordHash = await hashPassword(rawPassword);
            const [updated] = await tx
              .update(users)
              .set({
                passwordHash,
                fullName: data.adminFullName.trim() || existingUser.fullName,
                phone: data.adminPhone?.trim() || existingUser.phone,
              })
              .where(eq(users.id, existingUser.id))
              .returning();
            adminUserRecord = updated;
            initialPassword = rawPassword;
          }
        }

        // Link admin user to new society with Society Admin role
        await tx.insert(userSocietyRoles).values({
          userId: adminUserRecord.id,
          societyId: newSociety.id,
          roleId: adminRole.id,
          isActive: true,
        });
      }

      return {
        society: newSociety,
        admin: adminUserRecord
          ? {
              id: adminUserRecord.id,
              email: adminUserRecord.email,
              fullName: adminUserRecord.fullName,
              phone: adminUserRecord.phone,
              role: adminRole.name,
            }
          : null,
        initialPassword,
      };
    });

    await logPlatformAction({
      platformUserId: admin.id,
      societyId: result.society.id,
      action: "society.create",
      entityType: "societies",
      entityId: result.society.id,
      metadata: {
        code: result.society.code,
        maxFlats,
        maxUsers,
        planId: plan.id,
        adminEmail: result.admin?.email,
      },
    });

    return Response.json(
      {
        success: true,
        society: result.society,
        admin: result.admin,
        initialPassword: result.initialPassword,
      },
      { status: 201 }
    );
  } catch (error) {
    if (error instanceof AuthenticationError) return Response.json({ error: error.message }, { status: 401 });
    if (error instanceof AuthorizationError) return Response.json({ error: error.message }, { status: 403 });
    console.error("POST /api/platform/societies error:", error);
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}
