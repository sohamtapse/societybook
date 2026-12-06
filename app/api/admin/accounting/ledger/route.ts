import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { isoDate, uuid } from "@/lib/accounting/route-schemas";
import { ledgerStatement } from "@/lib/services/accounting/reports";

const schema = z.object({
  accountId: uuid.optional(),
  flatId: uuid.optional(),
  vendorId: uuid.optional(),
  fundId: uuid.optional(),
  from: isoDate.optional(),
  to: isoDate,
  limit: z.coerce.number().int().min(1).max(5000).optional(),
});

/**
 * One endpoint for the general ledger (accountId), flat ledger (flatId),
 * vendor ledger (vendorId) and fund ledger (fundId). Filters can be combined.
 */
export async function GET(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.view");
    const p = schema.parse(Object.fromEntries(request.nextUrl.searchParams));
    return Response.json(await ledgerStatement({ societyId: staff.societyId, ...p }));
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/accounting/ledger");
  }
}
