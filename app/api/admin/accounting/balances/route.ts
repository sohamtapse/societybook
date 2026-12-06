import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { isoDate, uuid } from "@/lib/accounting/route-schemas";
import { dimensionBalances } from "@/lib/services/accounting/reports";

const schema = z.object({
  dimension: z.enum(["flat", "vendor", "fund"]),
  asOf: isoDate,
  accountId: uuid.optional(),
  includeZero: z.enum(["true", "false"]).optional(),
});

/** Flat-wise outstanding, vendor-wise payables, fund-wise balances (derived from journal lines). */
export async function GET(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.view");
    const p = schema.parse(Object.fromEntries(request.nextUrl.searchParams));
    return Response.json(
      await dimensionBalances({
        societyId: staff.societyId,
        dimension: p.dimension,
        asOf: p.asOf,
        accountId: p.accountId,
        includeZero: p.includeZero === "true",
      })
    );
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/accounting/balances");
  }
}
