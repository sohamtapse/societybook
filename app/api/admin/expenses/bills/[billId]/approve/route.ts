import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { isoDate, uuid } from "@/lib/accounting/route-schemas";
import { approveBill } from "@/lib/services/expenses/bills";

const schema = z.object({ postingDate: isoDate.optional() });

/** Approves and posts the bill to the ledger (vendor bill -> payable; direct expense -> paid). */
export async function POST(request: NextRequest, { params }: { params: Promise<{ billId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "expenses.approve");
    const billId = uuid.parse((await params).billId);
    const data = schema.parse(await request.json().catch(() => ({})));
    const result = await approveBill({ billId, societyId: staff.societyId, userId: staff.id, postingDate: data.postingDate });
    return Response.json({ success: true, ...result });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/expenses/bills/[billId]/approve");
  }
}
