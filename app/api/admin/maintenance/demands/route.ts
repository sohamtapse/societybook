import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { isoDate, moneyInput, uuid } from "@/lib/accounting/route-schemas";
import { logSocietyAction } from "@/lib/audit";
import { generateBills, listDemands } from "@/lib/services/collections/billing";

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

const listSchema = z.object({
  flatId: uuid.optional(),
  billingYear: z.coerce.number().int().min(2000).max(2100).optional(),
  billingMonth: z.coerce.number().int().min(1).max(12).optional(),
  runId: uuid.optional(),
  payState: z.enum(["unpaid", "partially_paid", "paid", "cancelled", "outstanding"]).optional(),
});

export async function GET(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.view_all");
    const q = listSchema.parse(Object.fromEntries(request.nextUrl.searchParams));
    return Response.json({ demands: await listDemands({ societyId: staff.societyId, ...q }) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/maintenance/demands");
  }
}

/** Generate a period's bills (a month, quarter, half-year or year, by the society's billing frequency). Requires an Idempotency-Key header (or body.idempotencyKey). */
export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.generate");
    const body = await request.json();
    const data = generateSchema.parse(body);
    const idempotencyKey = request.headers.get("idempotency-key") ?? (typeof body?.idempotencyKey === "string" ? body.idempotencyKey : "");
    const result = await generateBills({ ...data, societyId: staff.societyId, userId: staff.id, idempotencyKey });
    if (!result.replay) {
      await logSocietyAction({ societyId: staff.societyId, actorType: "staff", actorId: staff.id, action: "maintenance.bills_generated", entityType: "maintenance_billing_run", entityId: result.run.id, metadata: { billType: data.billType ?? "regular", reason: data.reason ?? null, month: data.billingMonth, year: data.billingYear, periodMonths: result.run.periodMonths, demands: result.run.demandCount, total: result.run.totalAmount, latePenalty: result.run.latePenaltyAmount, advancesApplied: result.advancesApplied } });
    }
    return Response.json({ success: true, ...result }, { status: result.replay ? 200 : 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/maintenance/demands");
  }
}
