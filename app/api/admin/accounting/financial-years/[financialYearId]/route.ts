import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { setCurrentFinancialYear } from "@/lib/services/accounting/financial-years";

const patchSchema = z.object({ isCurrent: z.literal(true) });

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ financialYearId: string }> }
) {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.manage_setup");
    const { financialYearId } = await params;
    uuid.parse(financialYearId);
    patchSchema.parse(await request.json());
    await setCurrentFinancialYear({ societyId: staff.societyId, financialYearId, userId: staff.id });
    return Response.json({ success: true });
  } catch (error) {
    return accountingErrorResponse(error, "PATCH /api/admin/accounting/financial-years/[id]");
  }
}
