import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { createFund } from "@/lib/services/accounting/masters";
import { listFundsWithBalances } from "@/lib/services/expenses/funds";
import { query } from "@/lib/services/expenses/route-schemas";

const schema = z.object({
  code: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/),
  name: z.string().trim().min(1).max(255),
  fundType: z.enum(["sinking", "repairs", "reserve", "other"]),
  controlAccountId: uuid,
});

/** Funds with balances derived from the ledger (optionally as of a date). */
export async function GET(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "funds.view");
    return Response.json({ funds: await listFundsWithBalances(staff.societyId, query(request).date("asOf")) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/funds");
  }
}

export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "funds.manage");
    const data = schema.parse(await request.json());
    const fund = await createFund({ ...data, societyId: staff.societyId, userId: staff.id });
    return Response.json({ success: true, fund }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/funds");
  }
}
