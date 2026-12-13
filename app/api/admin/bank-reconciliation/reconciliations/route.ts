import { NextRequest } from "next/server";
import { z } from "zod";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { isoDate, uuid } from "@/lib/accounting/route-schemas";
import { requireSocietyStaff } from "@/lib/auth/context";
import { approveReconciliation, listReconciliations } from "@/lib/services/bank/reconcile";
import { BANK_VIEW, moneyString, requireAnyPermission } from "@/lib/services/bank/route-helpers";

export async function GET(request: NextRequest) {
  try {
    const staff = await requireAnyPermission(BANK_VIEW);
    const accountId = new URL(request.url).searchParams.get("accountId") || undefined;
    return Response.json({
      reconciliations: await listReconciliations(staff.societyId, accountId ? uuid.parse(accountId) : undefined),
    });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/bank-reconciliation/reconciliations");
  }
}

const body = z.object({
  accountId: uuid,
  asOf: isoDate,
  statementBalance: moneyString.nullish(),
  notes: z.string().trim().max(2000).nullish(),
});

/** Approves the reconciliation as of a date (difference must be nil); locks the reconciled rows. */
export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "bank.reconcile_approve");
    const data = body.parse(await request.json());
    const out = await approveReconciliation({ ...data, societyId: staff.societyId, userId: staff.id });
    return Response.json({ success: true, ...out }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/bank-reconciliation/reconciliations");
  }
}
