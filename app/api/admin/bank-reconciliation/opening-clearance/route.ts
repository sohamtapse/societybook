import { NextRequest } from "next/server";
import { z } from "zod";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { requireSocietyStaff } from "@/lib/auth/context";
import { clearOpeningItems } from "@/lib/services/bank/matching";

const body = z.object({
  accountId: uuid,
  keepOpenLineIds: z.array(uuid).max(5000).optional(),
  note: z.string().trim().min(3).max(1000),
});

/**
 * Starting point: book entries dated before the first imported statement are marked as already
 * reflected in its opening balance, except those listed in keepOpenLineIds (e.g. unpresented cheques).
 */
export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "bank.reconcile");
    const data = body.parse(await request.json());
    return Response.json({ success: true, ...(await clearOpeningItems({ ...data, societyId: staff.societyId, userId: staff.id })) });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/bank-reconciliation/opening-clearance");
  }
}
