import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { isoDate, uuid } from "@/lib/accounting/route-schemas";
import { logSocietyAction } from "@/lib/audit";
import { cancelDemand } from "@/lib/services/collections/billing";

const schema = z.object({ reason: z.string().trim().min(3).max(1000), cancelDate: isoDate.optional() });

export async function POST(request: NextRequest, { params }: { params: Promise<{ demandId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.generate");
    const demandId = uuid.parse((await params).demandId);
    const data = schema.parse(await request.json());
    const result = await cancelDemand({ societyId: staff.societyId, userId: staff.id, demandId, ...data });
    await logSocietyAction({ societyId: staff.societyId, actorType: "staff", actorId: staff.id, action: "maintenance.demand_cancelled", entityType: "maintenance_demand", entityId: demandId, metadata: { reason: data.reason, voucher: result.voucherNumber } });
    return Response.json({ success: true, ...result });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/maintenance/demands/[demandId]/cancel");
  }
}
