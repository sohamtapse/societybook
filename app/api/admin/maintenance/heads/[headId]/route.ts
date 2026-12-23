import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { moneyInput, uuid } from "@/lib/accounting/route-schemas";
import { typeRatesSchema } from "@/lib/services/collections/unit-type-schemas";
import { logSocietyAction } from "@/lib/audit";
import { updateHead } from "@/lib/services/collections/billing";

const schema = z
  .object({
    code: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/),
    name: z.string().trim().min(1).max(128),
    calculationMethod: z.enum(["fixed_per_flat", "per_sqft", "per_unit_type"]),
    defaultRate: moneyInput,
    accountId: uuid.nullable(),
    fundId: uuid.nullable(),
    displayOrder: z.number().int().min(0).max(1000),
    isActive: z.boolean(),
    payAhead: z.boolean(),
    yearDiscount: z.boolean(),
    typeRates: typeRatesSchema,
  })
  .partial();

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ headId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.configure");
    const headId = uuid.parse((await params).headId);
    const data = schema.parse(await request.json());
    const head = await updateHead(staff.societyId, headId, data);
    await logSocietyAction({ societyId: staff.societyId, actorType: "staff", actorId: staff.id, action: "maintenance.head_updated", entityType: "maintenance_head", entityId: headId, metadata: data });
    return Response.json({ success: true, head });
  } catch (error) {
    return accountingErrorResponse(error, "PATCH /api/admin/maintenance/heads/[headId]");
  }
}
