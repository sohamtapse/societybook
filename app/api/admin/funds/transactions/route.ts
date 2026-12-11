import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { listFundTransactions, recordFundTransaction } from "@/lib/services/expenses/funds";
import { fundTransactionSchema, query } from "@/lib/services/expenses/route-schemas";

export async function GET(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "funds.view");
    const q = query(request);
    const transactions = await listFundTransactions({
      societyId: staff.societyId,
      fundId: q.id("fundId"),
      transactionType: q.oneOf("type", ["contribution", "utilization", "transfer"] as const),
      status: q.oneOf("status", ["posted", "reversed"] as const),
      from: q.date("from"),
      to: q.date("to"),
      limit: q.int("limit"),
    });
    return Response.json({ transactions });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/funds/transactions");
  }
}

/** Contribution / utilization / transfer, posted to the ledger in the same transaction. */
export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "funds.manage");
    const data = fundTransactionSchema.parse(await request.json());
    const result = await recordFundTransaction({ ...data, societyId: staff.societyId, userId: staff.id });
    return Response.json({ success: true, ...result }, { status: result.replay ? 200 : 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/funds/transactions");
  }
}
