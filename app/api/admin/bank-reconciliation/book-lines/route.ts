import { NextRequest } from "next/server";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { query } from "@/lib/services/expenses/route-schemas";
import { listOpenBookLines } from "@/lib/services/bank/matching";
import { BANK_VIEW, requireAnyPermission } from "@/lib/services/bank/route-helpers";

/** Uncleared book entries on a bank ledger (for manual matching). */
export async function GET(request: NextRequest) {
  try {
    const staff = await requireAnyPermission(BANK_VIEW);
    const q = query(request);
    const lines = await listOpenBookLines({
      societyId: staff.societyId,
      accountId: uuid.parse(q.get("accountId")),
      from: q.date("from"),
      to: q.date("to"),
    });
    return Response.json({ lines });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/bank-reconciliation/book-lines");
  }
}
