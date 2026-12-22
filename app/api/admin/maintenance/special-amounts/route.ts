import { NextRequest } from "next/server";
import { asc, eq } from "drizzle-orm";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { logSocietyAction } from "@/lib/audit";
import { listOverrides, setOverride } from "@/lib/services/collections/unit-overrides";
import { overrideSchema } from "@/lib/services/collections/unit-override-schemas";
import { getFlatLabels } from "@/lib/services/collections/common";
import { db } from "@/db";
import { maintenanceHeads } from "@/db/schema";

/**
 * Special amounts (one unit pays a different amount on one charge head), with the units and heads
 * to choose from.
 */
export async function GET() {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.view_all");
    const [overrides, units, heads] = await Promise.all([
      listOverrides(staff.societyId),
      getFlatLabels(db, staff.societyId),
      db
        .select({ id: maintenanceHeads.id, name: maintenanceHeads.name, isActive: maintenanceHeads.isActive })
        .from(maintenanceHeads)
        .where(eq(maintenanceHeads.societyId, staff.societyId))
        .orderBy(asc(maintenanceHeads.displayOrder), asc(maintenanceHeads.code)),
    ]);
    return Response.json({
      overrides,
      units: units.map((u) => ({ id: u.id, label: u.label, unitTypeName: u.unitTypeName })),
      heads,
    });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/maintenance/special-amounts");
  }
}

/** Sets (creates or replaces) the special amount of one unit on one head. */
export async function PUT(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "maintenance.configure");
    const data = overrideSchema.parse(await request.json());
    const r = await setOverride(staff.societyId, data, staff.id);
    await logSocietyAction({
      societyId: staff.societyId,
      actorType: "staff",
      actorId: staff.id,
      action: r.created ? "maintenance.special_amount_set" : "maintenance.special_amount_changed",
      entityType: "maintenance_unit_override",
      entityId: r.override.id,
      metadata: { flat: r.flatLabel, headId: data.headId, amount: r.override.amount, reason: r.override.reason },
    });
    return Response.json({ success: true, override: r.override }, { status: r.created ? 201 : 200 });
  } catch (error) {
    return accountingErrorResponse(error, "PUT /api/admin/maintenance/special-amounts");
  }
}
