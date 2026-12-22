import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { logSocietyAction } from "@/lib/audit";
import { createUnitType, listUnitTypes } from "@/lib/services/collections/unit-types";
import { unitTypeSchema } from "@/lib/services/collections/unit-type-schemas";
import { getFlatLabels } from "@/lib/services/collections/common";
import { db } from "@/db";

/**
 * Unit types of the society (1BHK, 2BHK, Shop - Small, ...) with how many units use each, and every
 * unit with its current type (for assigning types).
 */
export async function GET() {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.view_all");
    const [types, units] = await Promise.all([listUnitTypes(staff.societyId), getFlatLabels(db, staff.societyId)]);
    return Response.json({
      unitTypes: types,
      units: units.map((u) => ({ id: u.id, label: u.label, unitTypeId: u.unitTypeId, areaSqFt: u.areaSqFt })),
    });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/maintenance/unit-types");
  }
}

export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.configure");
    const data = unitTypeSchema.parse(await request.json());
    const t = await createUnitType(staff.societyId, data);
    await logSocietyAction({ societyId: staff.societyId, actorType: "staff", actorId: staff.id, action: "maintenance.unit_type_created", entityType: "unit_type", entityId: t.id, metadata: { code: t.code, name: t.name, usage: t.usage } });
    return Response.json({ success: true, unitType: t }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/maintenance/unit-types");
  }
}
