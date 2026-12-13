import { NextRequest } from "next/server";
import { z } from "zod";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireSocietyStaff } from "@/lib/auth/context";
import { confirmSuggestions } from "@/lib/services/bank/matching";

const body = z.object({ accountId: uuid, statementTransactionIds: z.array(uuid).max(5000).optional() });

/** Accepts single (unambiguous) suggestions — an explicit reviewer action. */
export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "bank.reconcile");
    const data = body.parse(await request.json());
    return Response.json({ success: true, ...(await confirmSuggestions({ ...data, societyId: staff.societyId, userId: staff.id })) });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/bank-reconciliation/confirm-suggestions");
  }
}
