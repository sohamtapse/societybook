import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { logSocietyAction } from "@/lib/audit";
import { waivePenalties } from "@/lib/services/collections/late-penalty";

const schema = z.strictObject({ reason: z.string().trim().min(3).max(1000), penaltyIds: z.array(uuid).min(1).max(120).optional() });

/** Removes late penalties from a bill (all of them when penaltyIds is left out), with a reason. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ demandId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.generate");
    const demandId = uuid.parse((await params).demandId);
    const data = schema.parse(await request.json());
    const result = await waivePenalties({ societyId: staff.societyId, userId: staff.id, demandId, ...data });
    await logSocietyAction({ societyId: staff.societyId, actorType: "staff", actorId: staff.id, action: "maintenance.late_penalty_removed", entityType: "maintenance_demand", entityId: demandId, metadata: { reason: data.reason, amount: result.removed, voucher: result.voucherNumber } });
    return Response.json({ success: true, ...result });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/maintenance/demands/[demandId]/penalties/remove");
  }
}
