import { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { societySettings } from "@/db/schema";
import { requireSocietyStaff, AuthorizationError, AuthenticationError } from "@/lib/auth/context";
import { logSocietyAction } from "@/lib/audit";
import { AccountingError } from "@/lib/accounting/errors";
import { getPenaltyTerms, nextPenaltyTerms } from "@/lib/services/collections/late-penalty";
import { assertCycleChangeAllowed, getBillingCycle, lockBillingRuns } from "@/lib/services/collections/billing-frequency";

const updateSettingsSchema = z.object({
  financialYearStartMonth: z.number().int().min(1).max(12).default(4), // April
  financialYearStartDay: z.number().int().min(1).max(31).default(1),
  overdueInterestRateAnnual: z.string().regex(/^\d+(\.\d{1,2})?$/).default("0.00"),
  receiptPrefix: z.string().min(1).max(16).default("REC"),
  voucherPrefix: z.string().min(1).max(16).default("JV"),
  residentComplaintsVisible: z.boolean().default(true),
  // Optional so older clients that omit it leave the current value unchanged.
  expenseMakerChecker: z.boolean().optional(),
  // Months each regular bill covers. Optional for the same reason.
  billingFrequencyMonths: z.union([z.literal(1), z.literal(3), z.literal(6), z.literal(12)]).optional(),
  // Late penalty per unpaid month. Optional for the same reason; the start date is set here, not sent.
  latePenalty: z
    .object({
      type: z.enum(["none", "fixed", "percent"]),
      value: z.string().regex(/^\d{1,8}(\.\d{1,2})?$/).optional(),
      max: z.string().regex(/^\d{1,8}(\.\d{1,2})?$/).nullish(),
    })
    .optional(),
});

export async function GET(_request: NextRequest) {
  try {
    const staff = await requireSocietyStaff();

    let [settings] = await db
      .select()
      .from(societySettings)
      .where(eq(societySettings.societyId, staff.societyId))
      .limit(1);

    // If settings don't exist yet, lazily create defaults (April 1)
    if (!settings) {
      [settings] = await db
        .insert(societySettings)
        .values({
          societyId: staff.societyId,
          financialYearStartMonth: 4,
          financialYearStartDay: 1,
          currencyCode: "INR",
          overdueInterestRateAnnual: "0.00",
          receiptPrefix: "REC",
          voucherPrefix: "JV",
          residentComplaintsVisible: true,
        })
        .returning();
    }

    return Response.json({ settings });
  } catch (error) {
    if (error instanceof AuthenticationError) return Response.json({ error: error.message }, { status: 401 });
    if (error instanceof AuthorizationError) return Response.json({ error: error.message }, { status: 403 });
    console.error("GET /api/admin/settings error:", error);
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "society.manage_settings");
    const body = await request.json();
    const parsed = updateSettingsSchema.safeParse(body);

    if (!parsed.success) {
      return Response.json(
        { error: "Validation failed", details: parsed.error.format() },
        { status: 400 }
      );
    }

    const { latePenalty, ...data } = parsed.data;

    const updated = await db.transaction(async (tx) => {
      // Takes turns with bill generation, so a run never sees the frequency change half-way.
      await lockBillingRuns(tx, staff.societyId);
      const before = await getBillingCycle(tx, staff.societyId);
      const next = {
        frequency: data.billingFrequencyMonths ?? before.frequency,
        fyStartMonth: data.financialYearStartMonth,
      };
      if (next.frequency !== before.frequency || next.fyStartMonth !== before.fyStartMonth) {
        await assertCycleChangeAllowed(tx, staff.societyId, next);
      }
      const terms = latePenalty && nextPenaltyTerms(await getPenaltyTerms(tx, staff.societyId), latePenalty);
      const values = {
        ...data,
        ...(terms && { latePenaltyType: terms.type, latePenaltyValue: terms.value, latePenaltyMax: terms.max, latePenaltyFrom: terms.from }),
      };
      const [row] = await tx
        .insert(societySettings)
        .values({ societyId: staff.societyId, ...values, currencyCode: "INR", updatedAt: new Date() })
        .onConflictDoUpdate({ target: societySettings.societyId, set: { ...values, updatedAt: new Date() } })
        .returning();
      return row;
    });

    await logSocietyAction({
      societyId: staff.societyId,
      actorType: "staff",
      actorId: staff.id,
      action: "settings.update",
      entityType: "society_settings",
      entityId: updated.id,
      metadata: parsed.data,
    });

    return Response.json({ success: true, settings: updated });
  } catch (error) {
    if (error instanceof AuthenticationError) return Response.json({ error: error.message }, { status: 401 });
    if (error instanceof AccountingError) return Response.json({ error: error.message, code: error.code }, { status: error.status });
    if (error instanceof AuthorizationError) return Response.json({ error: error.message }, { status: 403 });
    console.error("PUT /api/admin/settings error:", error);
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}
