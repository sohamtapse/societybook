import { NextRequest } from "next/server";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { todayIst } from "@/lib/services/collections/common";
import { fundStatement } from "@/lib/services/expenses/funds";
import { query } from "@/lib/services/expenses/route-schemas";

/** Opening balance, every inflow/outflow with running balance, closing balance. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ fundId: string }> }) {
  try {
    const staff = await requireSocietyStaff(undefined, "funds.view");
    const fundId = uuid.parse((await params).fundId);
    const q = query(request);
    return Response.json(
      await fundStatement({ societyId: staff.societyId, fundId, from: q.date("from"), to: q.date("to") ?? todayIst() })
    );
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/funds/[fundId]/statement");
  }
}
