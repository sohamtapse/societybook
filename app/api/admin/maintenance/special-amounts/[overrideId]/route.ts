import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { logSocietyAction } from "@/lib/audit";
import { deleteOverride } from "@/lib/services/collections/unit-overrides";

/** Removes a special amount: the unit pays the head's normal amount from the next bill on. */
export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ overrideId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.configure");
    const id = uuid.parse((await params).overrideId);
    const row = await deleteOverride(staff.societyId, id);
    await logSocietyAction({
      societyId: staff.societyId,
      actorType: "staff",
      actorId: staff.id,
      action: "maintenance.special_amount_removed",
      entityType: "maintenance_unit_override",
      entityId: id,
      metadata: { headId: row.headId, flatId: row.flatId, amount: row.amount },
    });
    return Response.json({ success: true });
  } catch (error) {
    return accountingErrorResponse(error, "DELETE /api/admin/maintenance/special-amounts/[overrideId]");
  }
}
