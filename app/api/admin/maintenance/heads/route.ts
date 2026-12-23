import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { moneyInput, uuid } from "@/lib/accounting/route-schemas";
import { typeRatesSchema } from "@/lib/services/collections/unit-type-schemas";
import { logSocietyAction } from "@/lib/audit";
import { createHead, listHeads } from "@/lib/services/collections/billing";

const schema = z.object({
  code: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/, "Code: letters, digits, - or _ (max 32)"),
  name: z.string().trim().min(1).max(128),
  calculationMethod: z.enum(["fixed_per_flat", "per_sqft", "per_unit_type"]),
  defaultRate: moneyInput,
  accountId: uuid.nullish(),
  fundId: uuid.nullish(),
  displayOrder: z.number().int().min(0).max(1000).optional(),
  payAhead: z.boolean().optional(),
  yearDiscount: z.boolean().optional(),
  /** Per-unit-type rates; rate null = not charged for that type. */
  typeRates: typeRatesSchema.optional(),
});

export async function GET() {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.view_all");
    return Response.json({ heads: await listHeads(staff.societyId) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/maintenance/heads");
  }
}

export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.configure");
    const data = schema.parse(await request.json());
    const head = await createHead(staff.societyId, data);
    await logSocietyAction({ societyId: staff.societyId, actorType: "staff", actorId: staff.id, action: "maintenance.head_created", entityType: "maintenance_head", entityId: head.id, metadata: { code: head.code, rate: head.defaultRate, method: head.calculationMethod } });
    return Response.json({ success: true, head }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/maintenance/heads");
  }
}
