import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { logSocietyAction } from "@/lib/audit";
import { deleteUnitType, updateUnitType } from "@/lib/services/collections/unit-types";
import { unitTypePatchSchema } from "@/lib/services/collections/unit-type-schemas";

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ typeId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.configure");
    const typeId = uuid.parse((await params).typeId);
    const data = unitTypePatchSchema.parse(await request.json());
    const t = await updateUnitType(staff.societyId, typeId, data);
    await logSocietyAction({ societyId: staff.societyId, actorType: "staff", actorId: staff.id, action: "maintenance.unit_type_updated", entityType: "unit_type", entityId: typeId, metadata: data });
    return Response.json({ success: true, unitType: t });
  } catch (error) {
    return accountingErrorResponse(error, "PATCH /api/admin/maintenance/unit-types/[typeId]");
  }
}

/** Deletes an unused unit type (refused with 409 while any unit has it). */
export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ typeId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.configure");
    const typeId = uuid.parse((await params).typeId);
    const t = await deleteUnitType(staff.societyId, typeId);
    await logSocietyAction({ societyId: staff.societyId, actorType: "staff", actorId: staff.id, action: "maintenance.unit_type_deleted", entityType: "unit_type", entityId: typeId, metadata: { name: t.name } });
    return Response.json({ success: true });
  } catch (error) {
    return accountingErrorResponse(error, "DELETE /api/admin/maintenance/unit-types/[typeId]");
  }
}
