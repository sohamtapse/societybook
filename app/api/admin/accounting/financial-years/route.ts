import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { createFinancialYear, listFinancialYears } from "@/lib/services/accounting/financial-years";

const createSchema = z.object({
  startYear: z.number().int().min(1990).max(2200),
  makeCurrent: z.boolean().optional(),
});

export async function GET() {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.view");
    return Response.json({ financialYears: await listFinancialYears(staff.societyId) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/accounting/financial-years");
  }
}

export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.manage_setup");
    const data = createSchema.parse(await request.json());
    const fy = await createFinancialYear({ ...data, societyId: staff.societyId, userId: staff.id });
    return Response.json({ success: true, financialYear: fy }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/accounting/financial-years");
  }
}
