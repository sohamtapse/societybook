import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { lockPeriodsThrough } from "@/lib/services/accounting/financial-years";

const schema = z.object({ financialYearId: uuid, throughPeriodNumber: z.number().int().min(1).max(12) });

/** Month-end close: locks every open period of the year up to and including the given period. */
export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.approve_entry");
    const body = schema.parse(await request.json());
    const result = await lockPeriodsThrough({ societyId: staff.societyId, userId: staff.id, ...body });
    return Response.json({ success: true, ...result });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/accounting/periods/lock-through");
  }
}
