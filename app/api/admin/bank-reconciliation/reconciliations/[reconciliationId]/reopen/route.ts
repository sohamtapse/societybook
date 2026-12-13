import { NextRequest } from "next/server";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireSocietyStaff } from "@/lib/auth/context";
import { reopenReconciliation } from "@/lib/services/bank/reconcile";
import { reasonBody } from "@/lib/services/bank/route-helpers";

/** Reopens the latest approved reconciliation (reason required); its rows become editable again. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ reconciliationId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "bank.reconcile_approve");
    const reconciliationId = uuid.parse((await params).reconciliationId);
    const { reason } = reasonBody.parse(await request.json());
    const out = await reopenReconciliation({ societyId: staff.societyId, userId: staff.id, reconciliationId, reason });
    return Response.json({ success: true, ...out });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/bank-reconciliation/reconciliations/[reconciliationId]/reopen");
  }
}
