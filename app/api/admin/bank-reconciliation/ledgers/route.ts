import { accountingErrorResponse } from "@/lib/accounting/errors";
import { bankLedgersOverview } from "@/lib/services/bank/reconcile";
import { BANK_VIEW, requireAnyPermission } from "@/lib/services/bank/route-helpers";

/** Bank ledgers with book balance, statement coverage and reconciliation progress. */
export async function GET() {
  try {
    const staff = await requireAnyPermission(BANK_VIEW);
    return Response.json({ ledgers: await bankLedgersOverview(staff.societyId) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/bank-reconciliation/ledgers");
  }
}
