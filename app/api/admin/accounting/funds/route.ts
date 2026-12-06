import { NextRequest } from "next/server";
import { z } from "zod";
import { requireSocietyStaff } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { uuid } from "@/lib/accounting/route-schemas";
import { createFund, listFunds } from "@/lib/services/accounting/masters";

const schema = z.object({
  code: z.string().regex(/^[A-Za-z0-9_-]{1,32}$/),
  name: z.string().min(1).max(255),
  fundType: z.enum(["sinking", "repairs", "reserve", "other"]),
  controlAccountId: uuid,
});

export async function GET() {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.view");
    return Response.json({ funds: await listFunds(staff.societyId) });
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/admin/accounting/funds");
  }
}

export async function POST(request: NextRequest) {
  try {
    const staff = await requireSocietyStaff(undefined, "accounting.manage_setup");
    const data = schema.parse(await request.json());
    const fund = await createFund({ ...data, societyId: staff.societyId, userId: staff.id });
    return Response.json({ success: true, fund }, { status: 201 });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/admin/accounting/funds");
  }
}
