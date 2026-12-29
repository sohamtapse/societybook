import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { isoDate, moneyInput, uuid } from "@/lib/accounting/route-schemas";
import { db } from "@/db";
import { planBilling } from "@/lib/services/collections/billing";

const generateSchema = z.object({
  billingYear: z.number().int().min(2000).max(2100),
  billingMonth: z.number().int().min(1).max(12),
  // The period length shown to the user; refused if the society's frequency has changed since.
  periodMonths: z.number().int().min(1).max(12).optional(),
  billDate: isoDate,
  dueDate: isoDate,
  flatIds: z.array(uuid).max(5000).optional(),
  headIds: z.array(uuid).max(100).optional(),
  chargeInterest: z.boolean().optional(),
  interestRateAnnual: moneyInput.optional(),
  // Adds the society's late penalty to earlier unpaid bills; penaltyKey = the terms the user was shown.
  chargePenalty: z.boolean().optional(),
  penaltyKey: z.string().max(100).optional(),
  applyAdvances: z.boolean().optional(),
  notes: z.string().max(1000).optional(),
  // "supplementary" = an extra bill for a month already billed (needs headIds and a reason, no interest).
  billType: z.enum(["regular", "supplementary"]).optional(),
  reason: z.string().max(500).optional(),
});

/** Dry run: shows exactly what "Generate" would bill, without writing anything. */
export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.generate");
    const data = generateSchema.parse(await request.json());
    return Response.json({ plan: await planBilling(db, { ...data, societyId: staff.societyId }) });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/maintenance/demands/preview");
  }
}
