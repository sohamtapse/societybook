import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireAnyPermission } from "@/lib/services/bank/route-helpers";
import { openingBalancesFor } from "@/lib/services/closing/year-closing";
import { CLOSING_VIEW } from "@/lib/services/closing/permissions";

/** The year's opening balances, verified against what closing the previous year carried forward. */
export async function GET(_request: Request, { params }: { params: Promise<{ financialYearId: string }> }) {
  try {
    const staff = await requireAnyPermission(CLOSING_VIEW);
    const { financialYearId } = await params;
    uuid.parse(financialYearId);
    return Response.json(await openingBalancesFor(staff.societyId, financialYearId));
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/year-closing/[id]/opening-balances");
  }
}
