import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { createBill, listBills } from "@/lib/services/expenses/bills";
import { createBillSchema, query } from "@/lib/services/expenses/route-schemas";

const STATUSES = ["draft", "pending_approval", "approved", "partially_paid", "paid", "rejected", "cancelled"] as const;

export async function GET(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "expenses.view");
    const q = query(request);
    const bills = await listBills({
      societyId: staff.societyId,
      status: q.oneOf("status", STATUSES),
      billType: q.oneOf("billType", ["vendor_bill", "direct_expense"] as const),
      vendorId: q.id("vendorId"),
      from: q.date("from"),
      to: q.date("to"),
      openOnly: q.get("open") === "1",
      limit: q.int("limit"),
    });
    return Response.json({ bills });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/expenses/bills");
  }
}

/** Enters a bill as draft (or straight to approval with submit: true). Posting happens on approval. */
export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "expenses.create");
    const data = createBillSchema.parse(await request.json());
    const { bill, replay } = await createBill({ ...data, societyId: staff.societyId, userId: staff.id });
    return Response.json({ success: true, bill, replay }, { status: replay ? 200 : 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/expenses/bills");
  }
}
