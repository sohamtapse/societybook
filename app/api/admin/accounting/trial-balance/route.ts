import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { isoDate } from "@/lib/accounting/route-schemas";
import { trialBalance } from "@/lib/services/accounting/reports";

const schema = z.object({ asOf: isoDate, from: isoDate.optional() });

export async function GET(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.view");
    const p = schema.parse(Object.fromEntries(request.nextUrl.searchParams));
    return Response.json(await trialBalance({ societyId: staff.societyId, ...p }));
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/accounting/trial-balance");
  }
}
