import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { logSocietyAction } from "@/lib/audit";
import { assignUnitType } from "@/lib/services/collections/unit-types";
import { assignSchema } from "@/lib/services/collections/unit-type-schemas";

/** Sets (or clears, with unitTypeId null) the unit type of the chosen units. */
export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.configure");
    const data = assignSchema.parse(await request.json());
    const updated = await assignUnitType(staff.societyId, data.flatIds, data.unitTypeId);
    await logSocietyAction({ societyId: staff.societyId, actorType: "staff", actorId: staff.id, action: "maintenance.unit_type_assigned", entityType: "unit_type", entityId: data.unitTypeId ?? undefined, metadata: { unitTypeId: data.unitTypeId, units: updated, flatIds: data.flatIds.slice(0, 50) } });
    return Response.json({ success: true, updated });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/maintenance/unit-types/assign");
  }
}
